// What MarginLoop asks Drilldown to explain, and the checks on what comes back.
//
// Everything here is worked out from the settled orders: Drilldown gets totals per group, never an order or a name.
// It writes a few sentences about them, and the seller may only see those sentences if every figure in them
// is one MarginLoop gets too, sits next to the right name, and points the right way.

import { createHash } from "node:crypto";
import { COMPONENTS, DIMENSIONS, type ComponentKey, type DimensionKey, type OrderLine } from "@marginloop/core";
import { z } from "zod";
import type { Engine } from "../engine";
import type { Checked } from "./dispute";

export type QuestionId = "profit" | ComponentKey;
export interface Question {
  id: QuestionId;
  text: string;
}

export interface ExplainRequest {
  kind: "explain_change";
  request_id: string;
  question: string;
  currency: "INR";
  metric: string;
  before: { label: string; value: number };
  after: { label: string; value: number };
  parts?: { name: string; more: "raises" | "lowers"; before: number; after: number }[];
  splits: { by: string; groups: { name: string; orders_before: number; orders_after: number; total_before: number; total_after: number }[] }[];
}

const COST: Partial<Record<ComponentKey, string>> = {
  discount: "discounts",
  commission: "commission",
  fixedFee: "fixed fees",
  shipping: "shipping cost",
  packaging: "packaging cost",
  returns: "returns cost",
};

export const SPLIT_NAMES: Record<Exclude<DimensionKey, "box">, string> = { zone: "Delivery zone", status: "Order outcome", qty: "Units per order" };
const NUMBER_WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** Names without digits, because every digit in the answer has to be a checked figure. */
function groupName(dim: keyof typeof SPLIT_NAMES, segment: string): string | null {
  if (dim === "zone") return `${segment} orders`;
  if (dim === "status") return segment === "delivered" ? "delivered orders" : segment === "returned (damaged)" ? "damaged returns" : segment === "returned (restockable)" ? "restockable returns" : null;
  const word = NUMBER_WORDS[Number.parseInt(segment, 10)];
  return word ? `${word}-unit orders` : null;
}

/** Profit first, then the costs that pulled it down most. */
export function questions({ analysis: a }: Engine): Question[] {
  const way = (up: boolean) => (up ? "go up" : "go down");
  const costs = a.drivers.filter((d) => d.delta < -0.005 && COST[d.key]).slice(0, 3);
  return [
    { id: "profit", text: `Why did profit per order ${way(a.current.profitPerOrder > a.baseline.profitPerOrder)}?` },
    ...costs.map((d): Question => ({ id: d.key, text: `Why did ${COST[d.key]} per order go up?` })),
  ];
}

export function explainRequest(engine: Engine, question: Question): ExplainRequest {
  const { base, cur } = engine;
  const value = (l: OrderLine) => (question.id === "profit" ? l.profit : l.amounts[question.id]);
  const exact = (n: number) => Math.round(n * 1e6) / 1e6; // enough that nothing is lost to rounding
  const total = (lines: OrderLine[]) => exact(lines.reduce((sum, l) => sum + value(l), 0));

  const splits = (Object.keys(SPLIT_NAMES) as (keyof typeof SPLIT_NAMES)[]).flatMap((dim) => {
    const inGroup = (lines: OrderLine[], segment: string) => lines.filter((l) => DIMENSIONS[dim](l) === segment);
    const segments = [...new Set([...base.lines, ...cur.lines].map(DIMENSIONS[dim]))].sort();
    const groups = segments.map((s) => {
      const [before, after] = [inGroup(base.lines, s), inGroup(cur.lines, s)];
      return { name: groupName(dim, s), orders_before: before.length, orders_after: after.length, total_before: total(before), total_after: total(after) };
    });
    // One group explains nothing, and a group without a plain name can't be written about.
    if (groups.length < 2 || groups.some((g) => g.name === null)) return [];
    return [{ by: SPLIT_NAMES[dim], groups: groups as ExplainRequest["splits"][number]["groups"] }];
  });

  const request = {
    kind: "explain_change" as const,
    question: question.text,
    currency: "INR" as const,
    metric: question.id === "profit" ? "Profit per order" : `${COST[question.id]![0]!.toUpperCase()}${COST[question.id]!.slice(1)} per order`,
    before: { label: base.label, value: exact(total(base.lines) / base.settledOrders) },
    after: { label: cur.label, value: exact(total(cur.lines) / cur.settledOrders) },
    ...(question.id === "profit" && {
      parts: COMPONENTS.map((c) => ({ name: c.label, more: c.sign === 1 ? ("raises" as const) : ("lowers" as const), before: exact(base.perOrder[c.key]), after: exact(cur.perOrder[c.key]) })),
    }),
    splits,
  };
  // Names these exact figures: an answer about other figures can't be mistaken for this one.
  return { ...request, request_id: `fig-${createHash("sha256").update(JSON.stringify(request)).digest("hex").slice(0, 32)}` };
}

// ---------------------------------------------------------------- the check

interface Figure {
  value: number;
  unit: "₹" | "%";
  /** The figure may only stand in a sentence that says whose it is. Unset for the total. */
  of?: string;
}

/** Every figure a text about this request may use, worked out here and not taken from the answer. */
function figures(r: ExplainRequest): Figure[] {
  const out: Figure[] = [];
  const add = (unit: Figure["unit"], values: number[], of?: string) => out.push(...values.map((v) => ({ value: Math.abs(v), unit, of })));
  add("₹", [r.before.value, r.after.value, r.after.value - r.before.value]);
  if (r.before.value > 0) add("%", [(100 * (r.after.value - r.before.value)) / r.before.value]);
  for (const p of r.parts ?? []) add("₹", [p.before, p.after, p.after - p.before], p.name);
  for (const s of r.splits) {
    const orders = (when: "orders_before" | "orders_after") => s.groups.reduce((sum, g) => sum + g[when], 0);
    for (const g of s.groups) {
      add("%", [(100 * g.orders_before) / orders("orders_before"), (100 * g.orders_after) / orders("orders_after")], g.name);
      if (g.orders_before) add("₹", [g.total_before / g.orders_before], g.name);
      if (g.orders_after) add("₹", [g.total_after / g.orders_after], g.name);
    }
  }
  return out;
}

const UP = /\b(rose|rise|rising|risen|up|higher|grew|grow|growing|increased?|increasing|climbed|jumped|more)\b/i;
const DOWN = /\b(fell|fall|falling|fallen|down|lower|dropped|drop|dropping|decreased?|decreasing|declined|shrank|less)\b/i;
const HURT = /\b(lower(ed|ing|s)|reduc(ed|ing|es)|cut|cuts|cutting|hurt|dragged|pulled|down|decreased)\b/i;
const HELPED = /\b(rais(ed|ing|es)|lift(ed|ing|s)|boost(ed|ing|s)|improv(ed|ing|es)|help(ed|ing|s)|add(ed|ing|s)|up|increased)\b/i;
const only = (text: string, up: RegExp, down: RegExp) => (up.test(text) === down.test(text) ? null : up.test(text) ? 1 : -1);
const says = (text: string, name: string) => new RegExp(`(?<!\\p{L})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\p{L})`, "iu").test(text);

/** Why this text may not be shown, or null. */
export function wrongIn(text: string, r: ExplainRequest): string | null {
  if (/https?:|www\.|[<>`]/i.test(text)) return "it contains a link or code";
  const known = figures(r);
  const plain = [r.before.label, r.after.label].reduce((t, label) => t.replaceAll(label, " "), text);
  const sentences = plain.split(/(?<=[.!?])\s+/);
  for (const sentence of sentences) {
    for (const [token] of sentence.matchAll(/[^\s(]*\p{N}[^\s)]*/gu)) {
      const m = /^[+−-]?(₹?)(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?(%?)[.,;:!?]*$/.exec(token);
      const unit = m?.[1] && !m[4] ? "₹" : m?.[4] && !m[1] ? "%" : null;
      if (!m || !unit) return `"${token}" isn't a figure MarginLoop sent`;
      const value = Number(m[2]!.replaceAll(",", "") + (m[3] ?? ""));
      const rounding = 0.5 * 10 ** -((m[3]?.length ?? 1) - 1) + 1e-6;
      const same = known.filter((f) => f.unit === unit && Math.abs(f.value - value) <= rounding);
      if (!same.length) return `"${token}" isn't a figure MarginLoop calculated`;
      if (!same.some((f) => !f.of || says(sentence, f.of))) return `"${token}" is used for the wrong thing`;
    }
  }

  const subject = r.metric.replace(/ per order$/, "");
  const change = Math.sign(Math.round((r.after.value - r.before.value) * 100));
  const movedWrongWay = (what: string) => `it says ${what.toLowerCase()} moved the wrong way`;
  for (const [n, clause] of plain.split(/[,;:.!?]\s|\s(?:and|but|while|as|because|so)\s/i).entries()) {
    const parts = (r.parts ?? []).filter((p) => says(clause, p.name));
    const groups = r.splits.some((s) => s.groups.some((g) => says(clause, g.name)));
    if (!parts.length) {
      // About the figure itself: it is named, or this is how the text opens.
      const said = !groups && (n === 0 || says(clause, subject)) ? only(clause, UP, DOWN) : null;
      if (said && change && said !== change) return movedWrongWay(r.metric);
      continue;
    }
    const p = parts[0]!;
    if (parts.length > 1 || Math.abs(p.after - p.before) < 0.005) continue; // two names: no telling which one the words are about
    const went = Math.sign(p.after - p.before);
    // "Higher discounts lowered profit" is about the profit. "Discounts rose" is about the discounts.
    const onMetric = says(clause, subject);
    const said = onMetric ? only(clause, HELPED, HURT) : only(clause, UP, DOWN);
    if (said && said !== (onMetric && p.more === "lowers" ? -went : went)) return movedWrongWay(p.name);
  }
  return null;
}

const Answer = z.object({
  kind: z.literal("explanation"),
  request_id: z.string(),
  answer: z.string().min(20).max(1200),
  written_by: z.enum(["gemini", "rules"]),
  model: z.string().max(60).nullable(),
  plain_answer: z.string().min(20).max(1200),
  best_split: z.string().max(60).nullable(),
});

export interface CheckedAnswer {
  answer: string;
  writtenBy: "gemini" | "rules";
  model: string | null;
  /** The split to look at next, if Drilldown named one that MarginLoop has. */
  lookAt: DimensionKey | null;
  /** Why Gemini's wording was put aside for the plain one. */
  putAside?: string;
}

export function checkAnswer(data: unknown[], request: ExplainRequest): Checked<CheckedAnswer> {
  const found = data.map((d) => Answer.safeParse(d)).find((a) => a.success)?.data;
  if (!found) return { ok: false, why: "its answer is missing something MarginLoop needs" };
  if (found.request_id !== request.request_id) return { ok: false, why: "its answer is about other figures" };
  const lookAt = (Object.keys(SPLIT_NAMES) as (keyof typeof SPLIT_NAMES)[]).find((d) => SPLIT_NAMES[d] === found.best_split) ?? null;
  const wrong = wrongIn(found.answer, request);
  if (!wrong) return { ok: true, value: { answer: found.answer, writtenBy: found.written_by, model: found.written_by === "gemini" ? found.model : null, lookAt } };
  if (wrongIn(found.plain_answer, request)) return { ok: false, why: wrong };
  return { ok: true, value: { answer: found.plain_answer, writtenBy: "rules", model: null, lookAt, putAside: wrong } };
}
