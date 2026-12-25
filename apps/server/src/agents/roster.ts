// What the Agents screen shows: who works with MarginLoop, whether they answer, and what they last did.
// Nothing here is assumed. A card is shown only after it was read, and "connected" only after the key worked.

import { AgentError, type A2AAgent, type AgentErrorKind, type CardSummary } from "./a2a-client";
import type { Dispute, DisputeState } from "./disputes";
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
export interface ConnectedAgent {
  id: "triageagent";
  status: "not_set_up" | "unchecked" | "connected" | AgentErrorKind;
  /** Why it isn't connected, in our own words. */
  why?: string;
  host?: string;
  card?: CardSummary;
  checkedAt?: string;
  last: LastJob | null;
}

/** Under the browser's own limit for one request, and longer than TriageAgent usually needs to wake up. */
const CHECK_MS = 45_000;

const DISPUTE_TEXT: Record<DisputeState, (d: Dispute) => string> = {
  asking: () => "Preparing a shipping dispute now",
  awaiting_approval: () => "Prepared a shipping dispute. It's waiting for your decision",
  filing: () => "Filing the dispute you approved",
  filed: (d) => `Filed dispute ${d.ticket?.number ?? ""} in its practice system`,
  rejected: () => "Prepared a shipping dispute. You rejected it, so nothing was filed",
  failed: () => "Couldn't finish a shipping dispute. Nothing is on file",
  unconfirmed: () => "Didn't confirm whether the dispute you approved was filed",
};

export class Roster {
  private writer: LastJob | null = null;
  private checker: LastJob | null = null;
  private columns: LastJob | null = null;
  private seen: Pick<ConnectedAgent, "status" | "why" | "card" | "checkedAt"> = { status: "unchecked" };
  private checking?: Promise<void>;

  constructor(
    private readonly triage: A2AAgent | undefined,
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

  agent(dispute: Dispute | null): ConnectedAgent {
    const last = dispute && { at: dispute.updatedAt, text: DISPUTE_TEXT[dispute.state](dispute).trim() };
    if (!this.triage) return { id: "triageagent", status: "not_set_up", last };
    return { id: "triageagent", host: new URL(this.triage.origin).host, ...this.seen, last };
  }

  /** Asks TriageAgent for its card and tries the key. Several visitors at once share one check. */
  async check(): Promise<void> {
    const { triage } = this;
    if (!triage) return;
    this.checking ??= triage
      .check(CHECK_MS)
      .then(
        (card) => void (this.seen = { status: "connected", card, checkedAt: this.now().toISOString() }),
        (err: unknown) => {
          const known = err instanceof AgentError;
          this.seen = { status: known ? err.kind : "answer", why: known ? err.message : "TriageAgent answered in a way MarginLoop doesn't understand.", checkedAt: this.now().toISOString() };
        },
      )
      .finally(() => (this.checking = undefined));
    await this.checking;
  }
}

function wordingText(w: WordingCheck): string {
  if (w.state !== "checked") return "Couldn't be reached, so it checked nothing";
  const flagged = w.findings.filter((f) => f.verdict !== "ok").length;
  return flagged ? `Read a draft and flagged ${flagged} of ${w.findings.length} points` : `Read a draft and found nothing wrong in ${w.findings.length} checks`;
}
