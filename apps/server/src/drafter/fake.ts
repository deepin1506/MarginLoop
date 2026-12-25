import { inr } from "../format";
import type { Drafter, DraftResult, EvidencePack, TicketDraft } from "./types";

/**
 * Deterministic stand-in for Gemini. Used by automated checks and as the offline drafter when
 * no GEMINI_API_KEY is set. `mutate` lets tests inject bad drafts to exercise the guardrails.
 */
export class FakeDrafter implements Drafter {
  readonly kind = "fake" as const;
  readonly model = "offline-template";
  calls = 0;

  constructor(private mutate?: (d: TicketDraft, call: number) => unknown) {}

  async draft(e: EvidencePack, _feedback?: string[]): Promise<DraftResult> {
    this.calls++;
    const fig = (key: string) => {
      const f = e.allowedFigures.find((x) => x.key === key);
      if (!f) throw new Error(`fake drafter: missing figure ${key}`);
      return f;
    };
    const ppoBase = fig("profit_per_order_baseline");
    const ppoCur = fig("profit_per_order_current");
    const save = fig("projected_savings_per_order");
    const ship = fig("projected_shipping_savings_per_order");
    const target = fig("target_min_savings_per_order");
    const eligible = fig("eligible_orders");
    const top = e.drivers.slice(0, 2).map((d) => d.label.toLowerCase());
    const change = ppoCur.value < ppoBase.value ? "fell" : "went";
    const moreOrders = e.periods.current.settledOrders > e.periods.baseline.settledOrders;
    const drags = top.length ? ` The biggest drag${top.length > 1 ? "s were" : " was"} ${top.join(" and ")}.` : "";

    const draft: TicketDraft = {
      title: `Trial ${e.forecast.toBox} box for single-unit ${e.sku.sku} orders`,
      problem: `Profit per order ${change} from ${inr(ppoBase.value)} in ${e.periods.baseline.label} to ${inr(ppoCur.value)} in ${e.periods.current.label}${change === "fell" && moreOrders ? ", even though orders went up" : ""}.${drags} The ${e.forecast.fromBox} box can push a parcel into a higher shipping slab.`,
      proposal: `For two weeks, ship every second single-unit order in the ${e.forecast.toBox} box with a molded pulp insert. Keep the others, and all multi-unit orders, in ${e.forecast.fromBox}. Then compare the two groups over the same dates. The forecast replays ${eligible.value} eligible orders.`,
      expected_impact: `The forecast projects ${inr(save.value)} saved per order, of which ${inr(ship.value)} is shipping. The trial succeeds at ${inr(target.value)} or more per settled order.`,
      risks: [
        "The marketplace may re-weigh parcels and bill a higher slab.",
        "The insert must hold up on long-haul routes, or damage returns could rise.",
      ],
      cited_order_ids: e.sourceOrders.slice(0, 5).map((o) => o.orderId),
      figures_used: [ppoBase, ppoCur, save, ship, target, eligible].map((f) => ({ key: f.key, value: f.value })),
    };
    const raw = this.mutate ? this.mutate(structuredClone(draft), this.calls) : draft;
    return { raw, drafter: { kind: this.kind, model: this.model } };
  }
}
