import type { ActivityEntry } from "../activity";
import type { Dispute } from "../agents/disputes";
import type { Explanation } from "../agents/explanations";
import type { ChatMemory } from "../helper/memory";
import type { WordingCheck } from "../critic/critic";
import type { EvidencePack, TicketDraft } from "../drafter/types";
import type { BoxForecast, TrialVerification } from "@marginloop/core";

export type ProposalStatus = "awaiting_approval" | "needs_revision" | "approved" | "rejected";

export interface Proposal {
  proposalId: string;
  trialKey: string;
  createdAt: string;
  status: ProposalStatus;
  draft: TicketDraft | null;
  draftHash: string | null; // what the seller previewed; approval must echo it
  issues: string[]; // guardrail issues when needs_revision
  wordingCheck?: WordingCheck; // the second AI check, for drafts Gemini wrote
  attempts: number;
  drafter: { kind: "gemini" | "fake"; model: string };
  notice?: string; // why the offline template answered instead of Gemini
  evidence: EvidencePack;
  forecastSummary: ForecastSummary;
  target: BoxForecast["target"];
  ticketId?: string;
  rejectedReason?: string;
}

export type ForecastSummary = Pick<
  BoxForecast,
  "periodId" | "eligibleOrders" | "before" | "after" | "savingsPerOrder" | "periodSavings" | "assumptions" | "calibration"
> & { fromBox: string; toBox: string };

export type TicketStatus = "open" | "trial_met" | "trial_not_met" | "awaiting_settlements";

export interface VerificationSummary {
  verifiedAt: string;
  verdict: TrialVerification["verdict"];
  verdictReason: string;
  settledOrders: number;
  pendingOrderIds: string[];
  observedSavings: TrialVerification["observedSavings"];
  projectedSavings: TrialVerification["projectedSavings"];
  savingsExcludingReturns: number;
}

export interface Ticket {
  ticketId: string;
  trialKey: string;
  proposalId: string;
  draftHash: string;
  createdAt: string;
  approvedBy: string;
  status: TicketStatus;
  title: string;
  draft: TicketDraft;
  drafter: Proposal["drafter"];
  evidenceOrderIds: string[];
  forecastSummary: ForecastSummary;
  target: BoxForecast["target"];
  verification?: VerificationSummary;
}

export interface Store {
  readonly kind: string;
  putProposal(p: Proposal): Promise<void>;
  getProposal(id: string): Promise<Proposal | null>;
  /** Atomically create the ticket unless one with this ID exists; either way return the stored one. */
  createTicketOnce(t: Ticket): Promise<{ ticket: Ticket; created: boolean }>;
  getTicket(id: string): Promise<Ticket | null>;
  putTicket(t: Ticket): Promise<void>;
  listTickets(): Promise<Ticket[]>;
  getDispute(id: string): Promise<Dispute | null>;
  putDispute(d: Dispute): Promise<void>;
  getExplanation(id: string): Promise<Explanation | null>;
  putExplanation(x: Explanation): Promise<void>;
  getMemory(): Promise<ChatMemory | null>;
  putMemory(m: ChatMemory): Promise<void>;
  putActivity(e: ActivityEntry): Promise<void>;
  /** The newest entries, oldest first. */
  listActivity(limit: number): Promise<ActivityEntry[]>;
}
