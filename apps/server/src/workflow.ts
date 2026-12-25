// Proposal → approval → ticket → verification. Modeled on TriageAgent's service/nodes split
// (that repo was not reachable when this was built): nodes draft and check, the service owns state.

import { createHash, randomUUID } from "node:crypto";
import type { Critic, WordingCheck } from "./critic/critic";
import { FakeDrafter } from "./drafter/fake";
import type { Drafter } from "./drafter/types";
import type { Engine } from "./engine";
import { buildEvidence } from "./evidence";
import { checkDraft } from "./guardrails";
import { HttpError } from "./http-error";
import { LlmError } from "./llm/errors";
import { TICKET_TOTAL_MS } from "./llm/retry";
import type { ForecastSummary, Proposal, Store, Ticket, TicketStatus } from "./store/types";

export const MAX_DRAFT_ATTEMPTS = 2;

export function ticketIdFor(trialKey: string): string {
  return "ML-" + createHash("sha256").update(trialKey).digest("hex").slice(0, 8).toUpperCase();
}

function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

export class Workflow {
  private readonly offline = new FakeDrafter();

  constructor(
    private engine: Engine,
    private store: Store,
    private drafter: Drafter,
    private now: () => Date = () => new Date(),
    private critic?: Critic,
  ) {}

  get drafterInfo() {
    return { kind: this.drafter.kind, model: this.drafter.model };
  }

  private forecastSummary(): ForecastSummary {
    const f = this.engine.forecast;
    return {
      periodId: f.periodId,
      fromBox: f.fromBox.boxCode,
      toBox: f.toBox.boxCode,
      eligibleOrders: f.eligibleOrders,
      before: f.before,
      after: f.after,
      savingsPerOrder: f.savingsPerOrder,
      periodSavings: f.periodSavings,
      assumptions: f.assumptions,
      calibration: f.calibration,
    };
  }

  /**
   * Draft node + guardrail node, with one retry that feeds guardrail issues back to the model.
   * A draft Gemini wrote also gets the second AI check on its wording, after the numbers pass. That check can
   * only send a draft back. If it can't answer, the draft is still shown, and says the check didn't run.
   * `offline` skips Gemini, so the seller has a draft at once while a second request waits for Gemini's.
   * Each is its own proposal with its own hash, so approving one never approves the other.
   */
  async createProposal(opts: { offline?: boolean } = {}): Promise<Proposal> {
    const writer = opts.offline ? this.offline : this.drafter;
    if (this.engine.forecast.target.minSavingsPerOrder < 1) {
      throw new HttpError(409, "The smaller box wouldn't save enough on these orders, so there's no trial to draft.");
    }
    const evidence = buildEvidence(this.engine);
    if (evidence.sourceOrders.length < 3) throw new HttpError(409, "There are too few orders that fit the smaller box to draft a trial.");
    let feedback: string[] | undefined;
    let issues: string[] = [];
    let attempts = 0;
    let draft: Proposal["draft"] = null;
    let drafter: Proposal["drafter"] = { kind: writer.kind, model: writer.model };
    let notice: string | undefined;
    let wordingCheck: WordingCheck | undefined;
    const deadline = Date.now() + TICKET_TOTAL_MS; // covers both drafts

    while (attempts < MAX_DRAFT_ATTEMPTS) {
      attempts++;
      wordingCheck = undefined;
      try {
        const res = await writer.draft(evidence, feedback, { deadline });
        drafter = res.drafter;
        notice = res.notice;
        const check = checkDraft(res.raw, evidence);
        if (check.ok) {
          if (drafter.kind === "gemini") wordingCheck = await this.critic?.check(check.draft!, evidence);
          const stops = wordingCheck?.state === "checked" ? wordingCheck.findings.filter((f) => f.verdict === "stop") : [];
          if (!stops.length) {
            draft = check.draft!;
            issues = [];
            break;
          }
          check.issues = stops.map((f) => `wording: ${f.text}`);
        }
        issues = check.issues;
        feedback = check.issues;
      } catch (err) {
        // A wrong key, model or request needs a person to fix it. No draft, just what to do.
        if (err instanceof LlmError) throw new HttpError(err.temporary ? 503 : 502, err.message, { kind: err.kind });
        issues = [`drafter error: ${(err as Error).message}`];
        break; // network/auth errors won't fix themselves on an immediate retry
      }
    }

    const forecastSummary = this.forecastSummary();
    const target = this.engine.forecast.target;
    const proposal: Proposal = {
      proposalId: "prop_" + randomUUID().slice(0, 8),
      trialKey: this.engine.trialKey,
      createdAt: this.now().toISOString(),
      status: draft ? "awaiting_approval" : "needs_revision",
      draft,
      draftHash: draft ? hashOf({ draft, target, savings: forecastSummary.savingsPerOrder }) : null,
      issues,
      wordingCheck,
      attempts,
      drafter,
      notice,
      evidence,
      forecastSummary,
      target,
    };
    await this.store.putProposal(proposal);
    return proposal;
  }

  async getProposal(id: string): Promise<Proposal> {
    const p = await this.store.getProposal(id);
    if (!p) throw new HttpError(404, `Proposal ${id} not found`);
    return p;
  }

  /**
   * Seller approval. Idempotent: the ticket ID is derived from the trial key and created with an
   * atomic create-if-absent, so retries, double clicks and concurrent requests all get one ticket.
   */
  async approve(id: string, input: { draftHash?: string; approvedBy?: string }) {
    const p = await this.getProposal(id);
    if (p.status === "rejected") throw new HttpError(409, "Proposal was rejected");
    if (p.status === "needs_revision" || !p.draft || !p.draftHash) {
      throw new HttpError(409, "Draft failed validation. Regenerate it before approving.", { issues: p.issues });
    }
    if (input.draftHash !== p.draftHash) {
      throw new HttpError(409, "The draft you approved is not the current draft. Reload the preview.", {
        expected: p.draftHash,
        received: input.draftHash ?? null,
      });
    }

    const ticket: Ticket = {
      ticketId: ticketIdFor(p.trialKey),
      trialKey: p.trialKey,
      proposalId: p.proposalId,
      draftHash: p.draftHash,
      createdAt: this.now().toISOString(),
      approvedBy: (input.approvedBy ?? "seller").slice(0, 80),
      status: "open",
      title: p.draft.title,
      draft: p.draft,
      drafter: p.drafter,
      evidenceOrderIds: p.draft.cited_order_ids,
      forecastSummary: p.forecastSummary,
      target: p.target,
    };
    const { ticket: stored, created } = await this.store.createTicketOnce(ticket);

    if (p.status !== "approved") {
      p.status = "approved";
      p.ticketId = stored.ticketId;
      await this.store.putProposal(p);
    }
    const note = created
      ? "Ticket created."
      : stored.proposalId === p.proposalId
        ? "Already approved. Returning the existing ticket."
        : `A ticket already exists for this trial (from ${stored.proposalId}). Returning it.`;
    return { ticket: stored, created, note };
  }

  async reject(id: string, reason?: string): Promise<Proposal> {
    const p = await this.getProposal(id);
    if (p.status === "approved") throw new HttpError(409, "Proposal is already approved");
    p.status = "rejected";
    p.rejectedReason = (reason ?? "").slice(0, 300);
    await this.store.putProposal(p);
    return p;
  }

  listTickets(): Promise<Ticket[]> {
    return this.store.listTickets();
  }

  async getTicket(id: string): Promise<Ticket> {
    const t = await this.store.getTicket(id);
    if (!t) throw new HttpError(404, `Ticket ${id} not found`);
    return t;
  }

  async verifyTicket(id: string) {
    const t = await this.getTicket(id);
    const v = this.engine.verify();
    const status: TicketStatus =
      v.verdict === "met" ? "trial_met" : v.verdict === "not_met" ? "trial_not_met" : "awaiting_settlements";
    t.status = status;
    t.verification = {
      verifiedAt: this.now().toISOString(),
      verdict: v.verdict,
      verdictReason: v.verdictReason,
      settledOrders: v.settledOrders,
      pendingOrderIds: v.pending.map((x) => x.orderId),
      observedSavings: v.observedSavings,
      projectedSavings: v.projectedSavings,
      savingsExcludingReturns: v.savingsExcludingReturns,
    };
    await this.store.putTicket(t);
    return { ticket: t, verification: v, comparison: this.engine.compare() };
  }
}
