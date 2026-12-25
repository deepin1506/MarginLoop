// What MarginLoop asks TriageAgent to do, and the checks on what comes back.
//
// The amounts are worked out here, from the settlement and the rate table. TriageAgent writes a ticket around
// them, and the seller may only see that ticket if every figure in it is one MarginLoop sent.

import { round2, type TrialVerification } from "@marginloop/core";
import { z } from "zod";

export interface DisputedOrder {
  order_id: string;
  order_date: string;
  zone: string;
  billed: number;
  expected: number;
  overcharged: number;
}
export interface DisputeRequest {
  kind: "shipping_overcharge";
  currency: "INR";
  orders: DisputedOrder[];
  total_overcharged: number;
}

/** The settled trial orders billed above the rate table, or null when there are none. */
export function disputeRequest(v: TrialVerification): DisputeRequest | null {
  const orders = v.rows
    .filter((r) => r.billedAboveProjection)
    .map((r) => ({
      order_id: r.orderId,
      order_date: r.orderDate,
      zone: r.zone,
      billed: round2(r.observed.shipping),
      expected: round2(r.projectedShipping),
      overcharged: round2(r.observed.shipping - r.projectedShipping),
    }));
  if (!orders.length) return null;
  return { kind: "shipping_overcharge", currency: "INR", orders, total_overcharged: round2(orders.reduce((a, o) => a + o.overcharged, 0)) };
}

const Order = z.strictObject({
  order_id: z.string(),
  order_date: z.string(),
  zone: z.string(),
  billed: z.number(),
  expected: z.number(),
  overcharged: z.number(),
});
const Proposal = z.object({
  kind: z.literal("proposal"),
  practice: z.literal(true),
  proposal_hash: z.string().regex(/^[0-9a-f]{64}$/),
  view_url: z.string().max(300).optional(), // where the seller can see it in the other agent
  team: z.string().min(2).max(80),
  why_this_team: z.string().min(1).max(400),
  ticket: z.object({ short_description: z.string().min(5).max(160), description: z.string().min(20).max(4000) }),
  orders: z.array(Order),
  total_overcharged: z.number(),
  citations: z.array(z.object({ id: z.string().max(80), title: z.string().max(160), section: z.string().max(80) })).max(8),
});
export type DisputeProposal = z.infer<typeof Proposal>;

const Filed = z.object({
  kind: z.literal("filed_ticket"),
  practice: z.literal(true),
  proposal_hash: z.string(),
  number: z.string().regex(/^[A-Za-z0-9-]{3,30}$/),
  team: z.string().max(80),
  assigned: z.boolean(),
});
export type FiledTicket = Pick<z.infer<typeof Filed>, "number" | "team" | "assigned">;

const money = (n: number) => `₹${n.toFixed(2)}`;

/**
 * Takes out every figure MarginLoop sent, each in the exact form it may appear in. Any digit still there is one
 * the other agent added: a changed amount, another order, a made-up deadline.
 */
function strayFigures(text: string, req: DisputeRequest): string[] {
  const allowed = req.orders.flatMap((o) => [o.order_id, o.order_date, money(o.billed), money(o.expected), money(o.overcharged)]);
  allowed.push(money(req.total_overcharged), `${req.orders.length} order${req.orders.length === 1 ? "" : "s"}`);
  // Longest first, and never inside a longer number: ₹36.00 must not hide in ₹36.005.
  const escaped = [...new Set(allowed)].sort((a, b) => b.length - a.length).map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const left = text.replace(new RegExp(`(?<![\\p{L}\\p{N}.,-])(?:${escaped.join("|")})(?![\\p{L}\\p{N}]|[.,-]\\p{N})`, "gu"), " ");
  return left.match(/\S*\p{N}\S*/gu) ?? [];
}

export type Checked<T> = { ok: true; value: T } | { ok: false; why: string };

/** The proposal, only if it is about exactly the orders and amounts that were sent. */
export function checkProposal(data: unknown[], req: DisputeRequest): Checked<DisputeProposal> {
  const found = data.map((d) => Proposal.safeParse(d)).find((r) => r.success);
  if (!found?.success) return { ok: false, why: "its proposal is missing something MarginLoop needs" };
  const p = found.data;
  const same = (a: DisputedOrder, b: DisputedOrder) => (Object.keys(a) as (keyof DisputedOrder)[]).every((k) => a[k] === b[k]);
  if (p.total_overcharged !== req.total_overcharged || p.orders.length !== req.orders.length || !p.orders.every((o, i) => same(req.orders[i]!, o))) {
    return { ok: false, why: "its orders or amounts differ from the ones MarginLoop sent" };
  }
  const text = `${p.ticket.short_description}\n${p.ticket.description}`;
  const missing = [...req.orders.flatMap((o) => [o.order_id, money(o.overcharged)]), money(req.total_overcharged)].filter((f) => !text.includes(f));
  if (missing.length) return { ok: false, why: "its ticket leaves out some of the orders or amounts" };
  if (strayFigures(`${text}\n${p.team}\n${p.why_this_team}`, req).length) return { ok: false, why: "its ticket contains a figure MarginLoop didn't send" };
  return { ok: true, value: p };
}

/** The filed ticket, only if it is the proposal the seller approved. */
export function checkFiled(data: unknown[], approvedHash: string): Checked<FiledTicket> {
  const found = data.map((d) => Filed.safeParse(d)).find((r) => r.success);
  if (!found?.success || found.data.proposal_hash !== approvedHash) return { ok: false, why: "it didn't confirm the ticket you approved" };
  const { number, team, assigned } = found.data;
  return { ok: true, value: { number, team, assigned } };
}
