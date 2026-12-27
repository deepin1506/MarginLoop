import { inr } from "../format";
import type { Drafter, DraftResult, EvidencePack, TicketDraft } from "./types";

/** The names sellers use, where the calculation's own label is harder. */
const PLAIN: Record<string, string> = { "Forward shipping": "delivery cost", Packaging: "packing cost", "Cost of goods": "product cost", "List price value": "listed price" };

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
    const top = e.drivers.slice(0, 2).map((d) => PLAIN[d.label] ?? d.label.toLowerCase());
    const change = ppoCur.value < ppoBase.value ? "fell" : "went";
    const moreOrders = e.periods.current.settledOrders > e.periods.baseline.settledOrders;
    // The drivers are what pulled profit down, so they explain nothing when it went up.
    const drags = change === "fell" && top.length ? ` The biggest reason${top.length > 1 ? "s were" : " was"} ${top.join(" and ")}.` : "";

    const draft: TicketDraft = {
      title: `Try the smaller ${e.forecast.toBox} box for single orders of ${e.sku.title}`,
      problem: `Profit per order ${change} from ${inr(ppoBase.value)} in ${e.periods.baseline.label} to ${inr(ppoCur.value)} in ${e.periods.current.label}${change === "fell" && moreOrders ? ", even though orders went up" : ""}.${drags} Your present box (${e.forecast.fromBox}) can also make a parcel count as heavier, so its delivery costs more.`,
      proposal: `For two weeks, send every second single-unit order (one piece in the parcel) in the smaller box (${e.forecast.toBox}), with padding inside to protect the item. Send all other orders in your present box (${e.forecast.fromBox}). Then compare the two groups over the same dates. The forecast is based on ${eligible.value} orders you already sent.`,
      expected_impact: `The forecast shows about ${inr(save.value)} saved on each order, and ${inr(ship.value)} of that is delivery. The test is a success if it saves ${inr(target.value)} or more on each order you've been paid for.`,
      risks: [
        "The marketplace may weigh the parcel again and charge more for delivery.",
        "The padding must protect the item on long routes, or more items could come back damaged.",
      ],
      cited_order_ids: [...new Set(e.sourceOrders.map((o) => o.orderId))].slice(0, 5),
      figures_used: [ppoBase, ppoCur, save, ship, target, eligible].map((f) => ({ key: f.key, value: f.value })),
    };
    const raw = this.mutate ? this.mutate(structuredClone(draft), this.calls) : draft;
    return { raw, drafter: { kind: this.kind, model: this.model } };
  }
}
