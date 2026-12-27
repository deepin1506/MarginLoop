// What the Agents screen shows: who works with MarginLoop, whether they answer, and what they last did.
// Nothing here is assumed. A card is shown only after it was read, and "connected" only after the key worked.

import { AgentError, type A2AAgent, type AgentErrorKind, type CardSummary } from "./a2a-client";
import type { Dispute, DisputeState } from "./disputes";
import type { Explanation } from "./explanations";
import type { Critic, WordingCheck } from "../critic/critic";
import type { Proposal } from "../store/types";

export interface LastJob {
  at: string;
  text: string;
}
export interface Helper {
  id: "writer" | "checker" | "columns";
  model: string | null; // null when it works without AI
  on: boolean;
  last: LastJob | null; // null when nothing happened since the server started
}
export type AgentId = "triageagent" | "drilldown";
export interface ConnectedAgent {
  id: AgentId;
  status: "not_set_up" | "saved" | "unchecked" | "connected" | AgentErrorKind;
  /** Why it isn't connected, in our own words. */
  why?: string;
  host?: string;
  card?: CardSummary;
  checkedAt?: string;
  last: LastJob | null;
}

/** Under the browser's own limit for one request. An agent that needs longer to wake up is asked again by the page. */
const CHECK_MS = 45_000;

/** Their free hosts put them to sleep after 15 minutes without a visitor. */
const AWAKE_MS = 14 * 60_000;
/** Where each agent shows what MarginLoop asked it. */
const OWN_PAGE: Record<AgentId, string> = { triageagent: "/#disputes", drilldown: "/questions" };

const DISPUTE_TEXT: Record<DisputeState, (d: Dispute) => string> = {
  asking: () => "Preparing a shipping dispute now",
  awaiting_approval: () => "Prepared a shipping dispute. It's waiting for your decision",
  filing: () => "Filing the dispute you approved",
  filed: (d) => `Filed dispute ${d.ticket?.number ?? ""} in its practice system`,
  rejected: () => "Prepared a shipping dispute. You rejected it, so nothing was filed",
  failed: () => "Couldn't finish a shipping dispute. Nothing is on file",
  unconfirmed: () => "Didn't confirm whether the dispute you approved was filed",
};

const EXPLAIN_TEXT: Record<Explanation["state"], string> = { asking: "Working on", done: "Answered", failed: "Couldn't answer" };

type Seen = Pick<ConnectedAgent, "status" | "why" | "card" | "checkedAt">;

export class Roster {
  private writer: LastJob | null = null;
  private checker: LastJob | null = null;
  private columns: LastJob | null = null;
  private readonly seen: Record<AgentId, Seen> = { triageagent: { status: "unchecked" }, drilldown: { status: "unchecked" } };
  private readonly checking = new Map<AgentId, Promise<void>>();

  constructor(
    private readonly others: Record<AgentId, A2AAgent | undefined>,
    private readonly critic: Critic | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  drafted(p: Proposal) {
    const ok = p.status === "awaiting_approval";
    if (p.drafter.kind === "gemini") this.writer = { at: p.createdAt, text: ok ? "Wrote a ticket draft that passed the checks" : "Wrote a ticket draft that the checks stopped" };
    else this.writer = { at: p.createdAt, text: "Filled in the offline template" };
    if (p.wordingCheck) this.checker = { at: p.createdAt, text: wordingText(p.wordingCheck) };
  }

  readColumns(byGemini: boolean) {
    this.columns = { at: this.now().toISOString(), text: byGemini ? "Suggested the columns of an uploaded sheet" : "Matched an uploaded sheet's columns by name" };
  }

  helpers(writerModel: string | null, columnsModel: string | null): Helper[] {
    return [
      { id: "writer", model: writerModel, on: true, last: this.writer },
      { id: "checker", model: this.critic?.model ?? null, on: this.critic !== undefined, last: this.checker },
      { id: "columns", model: columnsModel, on: true, last: this.columns },
    ];
  }

  triageAgent(dispute: Dispute | null): ConnectedAgent {
    return this.agent("triageagent", dispute && { at: dispute.updatedAt, text: DISPUTE_TEXT[dispute.state](dispute).trim() });
  }

  drilldown(latest: { question: string; explanation: Explanation } | null): ConnectedAgent {
    return this.agent("drilldown", latest && { at: latest.explanation.updatedAt, text: `${EXPLAIN_TEXT[latest.explanation.state]} “${latest.question}”` });
  }

  private agent(id: AgentId, last: LastJob | null): ConnectedAgent {
    const other = this.others[id];
    if (!other) return { id, status: "not_set_up", last };
    if (other.saved) return { id, status: "saved", last };
    return { id, host: new URL(other.origin).host, ...this.seen[id], last };
  }

  /** The row on top of the Activity screen. This never contacts an agent. */
  team(): { id: AgentId; state: "awake" | "resting" | "saved" | "off"; url?: string }[] {
    return (Object.keys(this.others) as AgentId[]).map((id) => {
      const other = this.others[id];
      if (!other) return { id, state: "off" };
      if (other.saved) return { id, state: "saved" };
      const awake = other.answeredAt !== undefined && Date.now() - other.answeredAt < AWAKE_MS;
      return { id, state: awake ? "awake" : "resting", url: `${other.origin}${OWN_PAGE[id]}` };
    });
  }

  /** Asks each agent for its card and tries the key. Several visitors at once share one check. */
  async check(): Promise<void> {
    await Promise.all((Object.keys(this.others) as AgentId[]).map((id) => this.checkOne(id)));
  }

  private checkOne(id: AgentId): Promise<void> | undefined {
    const other = this.others[id];
    if (!other || other.saved || this.checking.has(id)) return this.checking.get(id);
    const check = other
      .check(CHECK_MS)
      .then(
        (card) => void (this.seen[id] = { status: "connected", card, checkedAt: this.now().toISOString() }),
        (err: unknown) => {
          const known = err instanceof AgentError;
          this.seen[id] = { status: known ? err.kind : "answer", why: known ? err.message : `${other.name} answered in a way MarginLoop doesn't understand.`, checkedAt: this.now().toISOString() };
        },
      )
      .finally(() => this.checking.delete(id));
    this.checking.set(id, check);
    return check;
  }
}

function wordingText(w: WordingCheck): string {
  if (w.state !== "checked") return "Couldn't be reached, so it checked nothing";
  const flagged = w.findings.filter((f) => f.verdict !== "ok").length;
  return flagged ? `Read a draft and flagged ${flagged} of ${w.findings.length} points` : `Read a draft and found nothing wrong in ${w.findings.length} checks`;
}
