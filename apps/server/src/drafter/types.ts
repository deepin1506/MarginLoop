import { z } from "zod";

/** The only figures a draft may quote. Computed by application code, never by the model. */
export interface AllowedFigure {
  key: string;
  label: string;
  value: number; // INR unless unit says otherwise
  unit: "inr" | "count" | "percent";
}

/** Everything the drafter is allowed to know. Built from computed analysis + forecast. */
export interface EvidencePack {
  seller: { name: string; city: string };
  sku: { sku: string; title: string };
  periods: {
    baseline: { label: string; settledOrders: number; units: number; profitPerOrder: number };
    current: { label: string; settledOrders: number; units: number; profitPerOrder: number };
  };
  drivers: { label: string; deltaPerOrder: number }[];
  forecast: {
    fromBox: string;
    toBox: string;
    eligibleOrders: number;
    excludedOrders: number;
    savingsPerOrder: { shipping: number; packaging: number; returns: number; total: number };
    periodSavings: number;
    assumptions: string[];
  };
  /** How the trial is run, so the result can be compared fairly. */
  trialDesign: string;
  target: { minSavingsPerOrder: number; minSettledOrders: number; description: string };
  sourceOrders: { orderId: string; why: string }[];
  allowedFigures: AllowedFigure[];
}

export const TicketDraftSchema = z.object({
  title: z.string().min(10).max(100),
  problem: z.string().min(20).max(600),
  proposal: z.string().min(20).max(600),
  expected_impact: z.string().min(10).max(400),
  risks: z.array(z.string().min(5).max(200)).min(1).max(3),
  cited_order_ids: z.array(z.string()).min(3).max(10),
  figures_used: z
    .array(z.object({ key: z.string(), value: z.number() }))
    .min(2)
    .max(12),
});
export type TicketDraft = z.infer<typeof TicketDraftSchema>;

/**
 * Hand-written JSON Schema in the subset Gemini's responseJsonSchema accepts.
 * List lengths are in the descriptions: requests with minItems/maxItems were the slowest in live tests.
 * TicketDraftSchema above still enforces them.
 */
export const TICKET_DRAFT_JSON_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Short ticket title, under 100 characters." },
    problem: { type: "string", description: "What happened to profit per order and why, using only allowed figures." },
    proposal: { type: "string", description: "The smaller-box trial: which orders, which box, for how long." },
    expected_impact: { type: "string", description: "Projected savings per order and the success target." },
    risks: { type: "array", items: { type: "string" }, description: "1 to 3 short risks." },
    cited_order_ids: {
      type: "array",
      items: { type: "string" },
      description: "3 to 10 order IDs from source_orders that support the proposal.",
    },
    figures_used: {
      type: "array",
      description: "The 2 to 12 figures quoted in the text, by key from allowed_figures, with their exact values. Never more than 12.",
      items: {
        type: "object",
        properties: { key: { type: "string" }, value: { type: "number" } },
        required: ["key", "value"],
      },
    },
  },
  required: ["title", "problem", "proposal", "expected_impact", "risks", "cited_order_ids", "figures_used"],
  propertyOrdering: ["title", "problem", "proposal", "expected_impact", "risks", "cited_order_ids", "figures_used"],
} as const;

export interface DraftResult {
  raw: unknown; // what the drafter returned, before validation
  drafter: { kind: "gemini" | "fake"; model: string };
  /** Why someone other than the configured drafter answered. Shown to the seller. */
  notice?: string;
}

export interface DraftOptions {
  /** When the answer is needed, as a Date.now() value. */
  deadline?: number;
}

export interface Drafter {
  readonly kind: "gemini" | "fake";
  readonly model: string;
  draft(evidence: EvidencePack, feedback?: string[], opts?: DraftOptions): Promise<DraftResult>;
}
