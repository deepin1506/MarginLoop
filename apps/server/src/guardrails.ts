// Validates a model-written draft against the computed evidence before a seller ever sees it.
// Modeled on the TriageAgent guardrails idea (that repo was not reachable when this was built):
// the model may phrase things, but every number and order ID must trace back to application code.

import { TicketDraftSchema, type EvidencePack, type TicketDraft } from "./drafter/types";

export interface GuardrailResult {
  ok: boolean;
  draft?: TicketDraft;
  issues: string[];
}

const BANNED = [/guarantee/i, /definitely/i, /\bwill save\b/i, /risk[- ]free/i, /\bcertainly\b/i];
const INR_RE = /(?:₹|\bRs\.?\s?|\bINR\s?)\s?(-?[\d,]+(?:\.\d+)?)/g;
const PCT_RE = /(-?\d+(?:\.\d+)?)\s?%/g;

function matchesAllowed(x: number, allowed: number[]): boolean {
  return allowed.some((v) => {
    const a = Math.abs(v);
    return Math.abs(x - a) <= 0.01 || Math.abs(x - Math.round(a)) <= 0.001 || Math.abs(x - Math.round(a * 10) / 10) <= 0.001;
  });
}

export function checkDraft(raw: unknown, e: EvidencePack): GuardrailResult {
  const parsed = TicketDraftSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => `schema: ${i.path.join(".") || "(root)"} ${i.message}`),
    };
  }
  const d = parsed.data;
  const issues: string[] = [];

  // 1. Order IDs must come from the evidence.
  const allowedIds = new Set(e.sourceOrders.map((o) => o.orderId));
  for (const id of d.cited_order_ids) {
    if (!allowedIds.has(id)) issues.push(`cited order ${id} is not in source_orders`);
  }
  if (new Set(d.cited_order_ids).size !== d.cited_order_ids.length) issues.push("cited_order_ids contains duplicates");

  // 2. Declared figures must exist and carry the computed value.
  const byKey = new Map(e.allowedFigures.map((f) => [f.key, f]));
  for (const f of d.figures_used) {
    const a = byKey.get(f.key);
    if (!a) issues.push(`figures_used key "${f.key}" is not an allowed figure`);
    else if (Math.abs(a.value - f.value) > 0.01 && Math.abs(Math.round(a.value) - f.value) > 0.001) {
      issues.push(`figures_used ${f.key}=${f.value} does not match computed ${a.value}`);
    }
  }

  // 3. Every ₹ amount and % in the prose must be an allowed figure.
  const text = [d.title, d.problem, d.proposal, d.expected_impact, ...d.risks].join("\n");
  const inrAllowed = e.allowedFigures.filter((f) => f.unit === "inr").map((f) => f.value);
  const pctAllowed = e.allowedFigures.filter((f) => f.unit === "percent").map((f) => f.value);
  for (const m of text.matchAll(INR_RE)) {
    const x = Number(m[1]!.replace(/,/g, ""));
    if (!matchesAllowed(x, inrAllowed)) issues.push(`amount "${m[0].trim()}" does not match any computed figure`);
  }
  for (const m of text.matchAll(PCT_RE)) {
    const x = Number(m[1]);
    if (!matchesAllowed(x, pctAllowed)) issues.push(`percentage "${m[0].trim()}" does not match any computed figure`);
  }

  // 4. No promises.
  for (const re of BANNED) if (re.test(text)) issues.push(`avoid promissory wording matching ${re}`);

  return issues.length ? { ok: false, issues } : { ok: true, draft: d, issues: [] };
}
