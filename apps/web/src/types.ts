// Shapes returned by the API. Core result types are shared with the backend; workflow types are mirrored.
export type {
  BoxForecast,
  ComponentKey,
  DimensionBreakdown,
  DimensionKey,
  GroupComparison,
  MarginAnalysis,
  SourceOrderRow,
  TrialVerification,
  Waterfall,
} from "@marginloop/core";

export interface AllowedFigure {
  key: string;
  label: string;
  value: number;
  unit: "inr" | "count" | "percent";
}

export interface TicketDraft {
  title: string;
  problem: string;
  proposal: string;
  expected_impact: string;
  risks: string[];
  cited_order_ids: string[];
  figures_used: { key: string; value: number }[];
}

export interface Proposal {
  proposalId: string;
  status: "awaiting_approval" | "needs_revision" | "approved" | "rejected";
  createdAt: string;
  draft: TicketDraft | null;
  draftHash: string | null;
  issues: string[];
  wordingCheck?:
    | { state: "checked"; model: string; findings: { key: string; verdict: "ok" | "look" | "stop"; text: string; probability: number }[] }
    | { state: "unavailable"; why: string };
  attempts: number;
  drafter: { kind: "gemini" | "fake"; model: string };
  notice?: string;
  evidence: {
    sourceOrders: { orderId: string; why: string }[];
    allowedFigures: AllowedFigure[];
    forecast: { assumptions: string[] };
    trialDesign?: string; // older drafts don't have it
  };
  forecastSummary: {
    fromBox: string;
    toBox: string;
    eligibleOrders: number;
    savingsPerOrder: { shipping: number; packaging: number; returns: number; total: number };
  };
  target: { minSavingsPerOrder: number; minSettledOrders: number; description: string };
  ticketId?: string;
}

export interface Ticket {
  ticketId: string;
  proposalId: string;
  createdAt: string;
  approvedBy: string;
  status: "open" | "trial_met" | "trial_not_met" | "awaiting_settlements";
  title: string;
  draft: TicketDraft;
  evidenceOrderIds: string[];
  target: Proposal["target"];
  verification?: { verifiedAt: string; verdictReason: string };
}

export interface ApproveResult {
  ticket: Ticket;
  created: boolean;
  note: string;
}

export interface DatasetInfo {
  kind: "demo" | "upload";
  told: { label: string; value: string }[];
  notes: string[];
  files: string[];
}

export interface Health {
  ok: boolean;
  store: string;
  drafter: { kind: "gemini" | "fake"; model: string };
  seller: string;
}
