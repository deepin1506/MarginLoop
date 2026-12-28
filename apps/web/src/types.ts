// Shapes returned by the API. Core result types are shared with the backend; workflow types are mirrored.
import type { ComponentKey, DimensionKey } from "@marginloop/core";

export type {
  AreaCheck,
  BoxForecast,
  CheckLimits,
  ComponentKey,
  DimensionBreakdown,
  DimensionKey,
  GroupComparison,
  MarginAnalysis,
  OrderChecks,
  PayoutCode,
  PayoutFlag,
  ReturnJump,
  SourceOrderRow,
  TrialVerification,
  Waterfall,
  Zone,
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
  drafter: { kind: "gemini" | "fake"; model: string };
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
  /** Whether this copy can turn speech into text. */
  voice?: boolean;
  /** Whether it reads aloud with a natural voice, or the device's own. */
  naturalVoice?: boolean;
  /** Only in the demo without internet: when each AI helper's saved answers are from. */
  saved?: { plan: string; triageagent: string; drilldown: string };
}

export interface DisputeRequest {
  orders: { order_id: string; order_date: string; zone: string; billed: number; expected: number; overcharged: number }[];
  total_overcharged: number;
}
export interface Dispute {
  disputeId: string;
  createdAt: string;
  updatedAt: string;
  state: "asking" | "awaiting_approval" | "filing" | "filed" | "rejected" | "failed" | "unconfirmed";
  request: DisputeRequest;
  proposal?: {
    proposal_hash: string;
    team: string;
    why_this_team: string;
    ticket: { short_description: string; description: string };
    citations: { id: string; title: string; section: string }[];
  };
  approvedBy?: string;
  ticket?: { number: string; team: string; assigned: boolean };
  error?: string;
  link?: string; // this dispute on TriageAgent's own site
  history?: { at: string; state: string; text: string }[];
}
export interface DisputeView {
  request: DisputeRequest | null;
  connected: boolean;
  dispute: Dispute | null;
}

export interface Explanation {
  explanationId: string;
  question: "profit" | ComponentKey;
  state: "asking" | "done" | "failed";
  startedAt: string;
  updatedAt: string;
  steps: { at: string; text: string }[];
  result?: { answer: string; writtenBy: "gemini" | "rules"; model: string | null; lookAt: DimensionKey | null; putAside?: string };
  error?: string;
}
export interface ExplanationsView {
  connected: boolean;
  questions: { id: Explanation["question"]; text: string; explanation: Explanation | null }[];
}

/** One line of what happened (apps/server/src/activity.ts). */
export interface ActivityEntry {
  id: string;
  at: string;
  who: "seller" | "marginloop" | "gemini" | "triageagent" | "drilldown";
  tone: "done" | "note" | "problem";
  text: string;
  page?: "analyze" | "plan" | "verify" | "agents";
}

/** Something a helper is doing right now. */
export interface JobStep {
  who: ActivityEntry["who"];
  text: string;
  state: "done" | "now" | "next" | "problem";
  at?: string;
  note?: string;
}
/** One card on the Activity screen (server: jobs.ts). */
export interface Job {
  id: string;
  kind: "question" | "complaint" | "plan";
  title: string;
  state: "running" | "waiting" | "done" | "stopped" | "problem";
  startedAt: string;
  updatedAt: string;
  steps: JobStep[];
  result?: string;
  answer?: { of: string; text: string };
  page: "analyze" | "plan" | "verify";
  link?: { agent: "TriageAgent" | "Drilldown"; url: string };
}
export interface Board {
  name: string;
  jobs: Job[];
  team: { id: "triageagent" | "drilldown"; state: "awake" | "resting" | "saved" | "off"; url?: string }[];
}
export interface Working {
  id: string;
  who: ActivityEntry["who"];
  text: string;
  elapsedMs: number;
  page?: ActivityEntry["page"];
  steps?: string[];
}

export interface LastJob {
  at: string;
  text: string;
}
export interface AgentsInfo {
  helpers: { id: "writer" | "checker" | "columns"; model: string | null; on: boolean; last: LastJob | null }[];
  agents: {
    id: "triageagent" | "drilldown";
    status: "not_set_up" | "saved" | "unchecked" | "connected" | "unreachable" | "key" | "card" | "lost" | "answer";
    why?: string;
    host?: string;
    card?: { name: string; description: string; version: string; protocolVersion: string; skills: { id: string; name: string; description: string }[] };
    checkedAt?: string;
    last: LastJob | null;
  }[];
}

/** What the helper looked up in the orders (apps/server/src/helper/lookup.ts). */
export interface OrderFact {
  id: string;
  date: string;
  zone: string;
  qty: number;
  state: "delivered" | "restockable" | "damaged" | "waiting";
  profit: number | null;
  usual: number;
  costs: { key: ComponentKey; amount: number }[];
}
export type Lookup =
  | { kind: "split"; by: "area" | "size"; of: "profit" | ComponentKey; month: string; groups: { name: string; orders: number; average: number }[] }
  | { kind: "total"; of: "profit" | "orders" | ComponentKey; months: { label: string; orders: number; pieces: number; amount: number }[] }
  | { kind: "returned"; months: { label: string; orders: number; returned: number; damaged: number; cost: number }[] }
  | { kind: "worst"; month: string; orders: number; losing: number; lost: number; worst: OrderFact[] }
  | { kind: "order"; order: OrderFact | null; matches: string[]; months: string[] };

/** One of the sample shops to choose from. `change` is in profit per order. */
export interface SampleShop {
  id: string;
  name: string;
  city: string;
  product: string;
  change: number;
}
