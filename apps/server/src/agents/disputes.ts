// The dispute, from asking TriageAgent to the filed ticket. One dispute per trial, kept in the store.
//
// TriageAgent can take a minute (it may be asleep, then it writes), so the work runs in the background and the
// browser asks for the state, like a Gemini draft (see draft-jobs.ts). After a restart the work picks up from
// the stored task, so an approval is never sent twice.

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { MAX_WAIT_MS } from "../draft-jobs";
import type { Engine } from "../engine";
import { HttpError } from "../http-error";
import type { Store } from "../store/types";
import { AgentError, type A2AAgent, type AgentReply, stepsTold } from "./a2a-client";
import { checkFiled, checkProposal, disputeRequest, type DisputeProposal, type DisputeRequest, type FiledTicket } from "./dispute";

export type DisputeState =
  | "asking" // TriageAgent is writing the proposal
  | "awaiting_approval"
  | "filing" // approved, waiting for the ticket number
  | "filed"
  | "rejected"
  | "failed" // nothing was filed. Asking again is safe
  | "unconfirmed"; // approved, but the answer never came

export interface Dispute {
  disputeId: string;
  createdAt: string;
  updatedAt: string;
  state: DisputeState;
  request: DisputeRequest;
  task?: { taskId: string; contextId: string };
  proposal?: DisputeProposal;
  approvedBy?: string;
  /** The approval has been handed to the network. From here on, only TriageAgent knows if it was filed. */
  sent?: boolean;
  ticket?: FiledTicket;
  error?: string;
  /** Where the seller can see this dispute in TriageAgent. */
  link?: string;
  /** Rejected here, but TriageAgent hasn't heard it yet. */
  untold?: boolean;
  /** What happened, oldest first. Earlier tries stay in it. */
  history?: DisputeEvent[];
  /** What TriageAgent says it's doing, as it happens. */
  progress?: { at: string; step: DisputeStep }[];
}

export const DISPUTE_STEPS = ["searching", "writing", "building", "filing"] as const;
export type DisputeStep = (typeof DISPUTE_STEPS)[number];

export interface DisputeEvent {
  at: string;
  state: DisputeState;
  text: string;
}

export interface DisputeView {
  /** What could be disputed. Null when no settled order was billed above the rate table. */
  request: DisputeRequest | null;
  connected: boolean;
  dispute: Dispute | null;
}

const MAX_HISTORY = 30;
const TELL_MS = 4_000;
const EVENT: Record<DisputeState, (d: Dispute) => string> = {
  asking: () => "You asked TriageAgent for a dispute.",
  awaiting_approval: () => "TriageAgent wrote the ticket, and MarginLoop checked every amount in it.",
  filing: (d) => `${d.approvedBy ?? "You"} approved it.`,
  filed: (d) => `TriageAgent filed it as ${d.ticket?.number}.`,
  rejected: () => "You rejected it. Nothing was filed.",
  failed: (d) => d.error ?? "It didn't work. Nothing was filed.",
  unconfirmed: (d) => d.error ?? "TriageAgent didn't confirm the ticket.",
};

const BUSY: DisputeState[] = ["asking", "filing"];
const AGAIN: DisputeState[] = ["rejected", "failed"];

export interface DisputeOptions {
  now?: () => Date;
  pollMs?: number;
  giveUpMs?: number;
  onError?: (err: unknown) => void;
  /** Told once about each new line of the history. */
  onEvent?: (e: DisputeEvent) => void;
}

export class Disputes {
  private job?: Promise<void>;
  private telling = false;
  /** The newest version, so the Activity screen doesn't read the store every few seconds. There is only ever one server. */
  private known?: Promise<Dispute | null>;
  /** What the running job is about. */
  private doing?: Dispute;
  private readonly now: () => Date;
  private readonly pollMs: number;
  private readonly giveUpMs: number;
  private readonly onError: (err: unknown) => void;
  private readonly onEvent?: (e: DisputeEvent) => void;

  constructor(
    private readonly engine: Engine,
    private readonly store: Store,
    private readonly agent: A2AAgent | undefined,
    opts: DisputeOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.pollMs = opts.pollMs ?? 1_500;
    this.giveUpMs = opts.giveUpMs ?? 180_000;
    this.onError = opts.onError ?? (() => {});
    this.onEvent = opts.onEvent;
  }

  private get id(): string {
    return "DS-" + createHash("sha256").update(this.engine.trialKey).digest("hex").slice(0, 8).toUpperCase();
  }

  current(): Promise<Dispute | null> {
    return this.store.getDispute(this.id);
  }

  /** As `current`, but read from the store only once. */
  async latest(): Promise<Dispute | null> {
    this.known ??= this.current().catch((err: unknown) => {
      this.known = undefined;
      throw err;
    });
    const d = await this.known;
    if (d && BUSY.includes(d.state)) this.resume(); // stopped halfway, by a restart
    return d;
  }

  /** What TriageAgent is doing right now, without a look in the store. */
  working(): { state: DisputeState; since: string } | null {
    return this.job && this.doing && BUSY.includes(this.doing.state) ? { state: this.doing.state, since: this.doing.updatedAt } : null;
  }

  async view(waitMs = 0): Promise<DisputeView> {
    let d = await this.current();
    if (d && BUSY.includes(d.state)) {
      this.resume();
      if (waitMs > 0 && this.job) {
        const stop = new AbortController();
        await Promise.race([this.job, sleep(Math.min(waitMs, MAX_WAIT_MS), undefined, { signal: stop.signal }).catch(() => {})]);
        stop.abort();
        d = await this.current();
      }
    } else if (d?.state === "rejected" && d.untold) void this.tellNo(d);
    return { request: disputeRequest(this.engine.verify()), connected: this.agent !== undefined, dispute: d };
  }

  /** Asks TriageAgent for a proposal. Nothing is filed by this. */
  async ask(): Promise<DisputeView> {
    if (!this.agent) throw new HttpError(409, "TriageAgent isn't connected to MarginLoop yet.");
    const request = disputeRequest(this.engine.verify());
    if (!request) throw new HttpError(409, "No settled order was billed above the rate table, so there is nothing to dispute.");
    const before = await this.current();
    if (!this.job && (!before || AGAIN.includes(before.state))) {
      const at = this.now().toISOString();
      await this.begin({ disputeId: this.id, createdAt: at, updatedAt: at, state: "asking", request, history: before?.history }, (d) => this.prepare(d, before));
    } else if (!this.job && before?.state === "unconfirmed") {
      // Never a second dispute here: only another look at the one that may have been filed.
      await this.begin({ ...before, state: "filing", error: undefined }, (d) => this.pickUp(d));
    }
    return this.view(); // a second click gets the dispute that's already there
  }

  /** The seller's answer. Only the exact proposal they saw can be approved, and only once. */
  async decide(input: { approved?: unknown; proposalHash?: unknown; approvedBy?: unknown }): Promise<DisputeView> {
    if (typeof input.approved !== "boolean") throw new HttpError(400, "Say whether the dispute is approved");
    const d = await this.current();
    // No await between this check and begin(), so two clicks can't both get through.
    if (this.job || !d || d.state !== "awaiting_approval" || !d.proposal || !d.task) throw new HttpError(409, "This dispute isn't waiting for your decision any more. Reload to see where it is.");
    if (input.proposalHash !== d.proposal.proposal_hash) throw new HttpError(409, "The dispute you decided on is not the current one. Reload the preview.");
    const name = typeof input.approvedBy === "string" ? input.approvedBy.trim().slice(0, 80) : "";
    if (input.approved && !name) throw new HttpError(400, "Say who is approving");
    if (input.approved) await this.begin({ ...d, state: "filing", approvedBy: name }, (x) => this.file(x));
    else {
      const no: Dispute = { ...d, state: "rejected", untold: true };
      await this.begin(no, async () => {}); // the seller's no stands, whether or not TriageAgent hears it
      // Awake, it hears this at once. Asleep, it hears it the next time the seller opens this screen.
      await Promise.race([this.tellNo(no), sleep(TELL_MS, undefined, { ref: false })]);
    }
    return this.view(MAX_WAIT_MS);
  }

  // ---------------------------------------------------------------- background work

  /** Takes the one job slot before anything is awaited, saves the new state, then works on. Resolves once saved. */
  private begin(d: Dispute, work: (d: Dispute) => Promise<void>): Promise<void> {
    const saved = this.save(d);
    this.occupy(saved.then(() => this.attempt(d, work)));
    return saved;
  }

  private occupy(work: Promise<void>) {
    const job: Promise<void> = work.catch(this.onError).finally(() => {
      if (this.job === job) this.job = undefined;
    });
    this.job = job;
  }

  /** So TriageAgent doesn't show a dispute as waiting for a seller who already said no. */
  private async tellNo(d: Dispute) {
    if (this.telling || !this.agent) return;
    this.telling = true;
    try {
      await this.agent.wake();
      const waiting = await this.agent.task(d.task!.taskId).catch((err) => {
        if (err instanceof AgentError && err.kind === "lost") return null; // it forgot the dispute, so there's nobody to tell
        throw err;
      });
      if (waiting?.state === "input") await this.agent.send(this.decision(d, false), d.task);
      const latest = await this.current();
      if (latest?.state === "rejected" && latest.createdAt === d.createdAt) await this.store.putDispute({ ...latest, untold: undefined });
    } catch (err) {
      if (!(err instanceof AgentError)) this.onError(err);
    } finally {
      this.telling = false;
    }
  }

  private async attempt(d: Dispute, work: (d: Dispute) => Promise<void>) {
    try {
      await work(d);
    } catch (err) {
      if (!(err instanceof AgentError)) this.onError(err);
      const why = err instanceof AgentError ? err.message : "Something went wrong while talking to TriageAgent.";
      if (d.sent && err instanceof AgentError && err.kind === "lost") {
        d.state = "failed";
        d.error = `${why} That clears its practice tickets too, so it's safe to ask again.`;
      } else if (d.sent) {
        d.state = "unconfirmed";
        d.error = `${why} MarginLoop doesn't know whether the ticket was filed.`;
      } else {
        d.state = "failed";
        d.error = `${why} Nothing was filed.`;
      }
      await this.save(d);
    }
  }

  /** After a restart: carries on with whatever was running. */
  private resume() {
    if (this.job) return;
    this.occupy(
      (async () => {
        // Read again now that the slot is ours. What the caller read may be older than the last job's result.
        const d = await this.current();
        this.doing = d ?? undefined;
        this.known = Promise.resolve(d);
        if (d && BUSY.includes(d.state)) await this.attempt(d, (x) => this.pickUp(x));
      })(),
    );
  }

  private async pickUp(d: Dispute) {
    if (!this.agent) throw new AgentError("unreachable", "TriageAgent isn't connected to MarginLoop any more.");
    if (d.state === "filing" && !d.sent) return this.file(d);
    if (!d.task) return this.prepare(d); // stopped before TriageAgent was asked
    await this.agent.wake();
    let reply: AgentReply;
    try {
      reply = await this.agent.task(d.task.taskId);
    } catch (err) {
      // Nothing can be filed before approval, so a proposal that got lost is simply asked for again.
      if (d.state === "asking" && err instanceof AgentError && err.kind === "lost") return this.prepare(d);
      throw err;
    }
    if (d.state === "asking") return this.propose(d, await this.follow(d, reply));
    // Still waiting for an answer: ours may never have arrived. The same approval twice files one ticket.
    if (reply.state === "input" && this.matches(d, reply)) return this.approve(d);
    return this.finish(d, await this.follow(d, reply, true));
  }

  private async prepare(d: Dispute, before?: Dispute | null) {
    await this.agent!.wake();
    if (before?.untold) await this.agent!.send(this.decision(before, false), before.task).catch(() => {});
    const first = await this.agent!.send(d.request);
    d.task = { taskId: first.taskId, contextId: first.contextId };
    d.progress = undefined;
    await this.save(d);
    await this.propose(d, await this.follow(d, first));
  }

  private async propose(d: Dispute, reply: AgentReply) {
    if (reply.state !== "input") throw new AgentError("answer", "TriageAgent couldn't prepare the dispute.");
    const checked = checkProposal(reply.data, d.request);
    if (!checked.ok) {
      const hash = reply.data.map((x) => (x as { proposal_hash?: unknown } | null)?.proposal_hash).find((h) => typeof h === "string");
      if (hash) await this.agent!.send({ kind: "decision", approved: false, proposal_hash: hash, reviewer: "seller" }, d.task).catch(() => {});
      throw new AgentError("answer", `TriageAgent's proposal was stopped: ${checked.why}.`);
    }
    const { view_url, ...proposal } = checked.value;
    d.proposal = proposal;
    d.link = this.agent!.ownLink(view_url);
    d.state = "awaiting_approval";
    await this.save(d);
  }

  private decision(d: Dispute, approved: boolean) {
    return { kind: "decision", approved, proposal_hash: d.proposal!.proposal_hash, reviewer: "seller" }; // no name leaves MarginLoop
  }

  private matches(d: Dispute, reply: AgentReply): boolean {
    const shown = checkProposal(reply.data, d.request);
    return shown.ok && shown.value.proposal_hash === d.proposal!.proposal_hash;
  }

  private async file(d: Dispute) {
    if (!this.agent) throw new AgentError("unreachable", "TriageAgent isn't connected to MarginLoop any more.");
    // The seller may have taken an hour to decide, so TriageAgent can be asleep again.
    await this.agent.wake();
    // Make sure it still has this exact proposal: if it doesn't, nothing was filed and we can say so.
    const waiting = await this.agent.task(d.task!.taskId);
    if (waiting.state !== "input" || !this.matches(d, waiting)) {
      throw new AgentError("lost", "TriageAgent no longer has the proposal you approved.");
    }
    await this.approve(d);
  }

  private async approve(d: Dispute) {
    d.sent = true;
    await this.save(d);
    await this.finish(d, await this.follow(d, await this.agent!.send(this.decision(d, true), d.task), true));
  }

  private async finish(d: Dispute, reply: AgentReply) {
    if (reply.state !== "completed") throw new AgentError("answer", "TriageAgent didn't confirm the ticket.");
    const filed = checkFiled(reply.data, d.proposal!.proposal_hash);
    if (!filed.ok) throw new AgentError("answer", `TriageAgent's answer can't be trusted: ${filed.why}.`);
    d.ticket = filed.value;
    d.state = "filed";
    await this.save(d);
  }

  /** `decided`: still waiting for input means it hasn't read our answer yet. */
  private follow(d: Dispute, reply: AgentReply, decided = false): Promise<AgentReply> {
    return this.agent!.follow(reply, { pollMs: this.pollMs, giveUpMs: this.giveUpMs, still: (r) => r.state === "working" || (decided && r.state === "input"), onReply: (r) => this.heard(d, r) });
  }

  /** Only the steps we know. They're saved with the next change of state. */
  private heard(d: Dispute, reply: AgentReply) {
    const told = stepsTold(reply.data, DISPUTE_STEPS, d.createdAt, this.now().toISOString());
    if (told?.length) d.progress = told;
    if (told?.length || reply.state !== "working") return;
    const step = reply.data.map((x) => (x as { step?: unknown } | null)?.step).find((s): s is DisputeStep => DISPUTE_STEPS.includes(s as DisputeStep));
    const link = this.agent!.ownLink(reply.data.map((x) => (x as { view_url?: unknown } | null)?.view_url).find((u) => typeof u === "string"));
    d.link ??= link;
    if (step && d.progress?.at(-1)?.step !== step) d.progress = [...(d.progress ?? []), { at: this.now().toISOString(), step }].slice(-MAX_HISTORY);
  }

  private async save(d: Dispute) {
    d.updatedAt = this.now().toISOString();
    this.doing = d;
    this.known = Promise.resolve(d);
    const text = EVENT[d.state](d);
    const last = d.history?.at(-1);
    const isNew = last?.state !== d.state || last.text !== text;
    const event = { at: d.updatedAt, state: d.state, text };
    if (isNew) d.history = [...(d.history ?? []), event].slice(-MAX_HISTORY);
    await this.store.putDispute(d);
    if (isNew) this.onEvent?.(event);
  }
}
