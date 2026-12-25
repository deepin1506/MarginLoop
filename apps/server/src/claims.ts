// Numbers with receipts.
//
// Every figure MarginLoop hands to another agent is a Claim: what it is, its value, how it was
// computed, which orders are behind it, and a receipt. Before another agent repeats the number, it
// can send the claim back to `check`, which looks the figure up in results computed here from the seller's files.
//
// The receipt is a fingerprint, not a signature: anyone can hash things. Trust comes from
// looking the figure up here. The receipt adds one thing on top: it shows that a claim was
// issued from the same data we hold now, and not from an older settlement file.

import { createHash } from "node:crypto";
import { COMPONENTS, round2, type OrderLine } from "@marginloop/core";
import type { AllowedFigure } from "./drafter/types";
import type { Engine } from "./engine";

export interface Figure extends AllowedFigure {
  /** How the number was computed, in one line. */
  basis: string;
  sourceOrderIds: string[];
}

export interface Claim {
  figure: string;
  label: string;
  value: number;
  unit: AllowedFigure["unit"];
  basis: string;
  sourceOrderCount: number;
  sampleOrderIds: string[];
  receipt: string;
}

export interface ClaimInput {
  figure: string;
  value: number;
  unit?: AllowedFigure["unit"];
  receipt?: string;
  orderIds?: string[];
}

export const CLAIM_STATUSES = [
  "verified",
  "unknown_figure",
  "value_mismatch",
  "unit_mismatch",
  "unsupported_orders",
  "receipt_mismatch",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export interface ClaimCheck {
  figure: string;
  status: ClaimStatus;
  verified: boolean;
  claimedValue: number;
  /** The value MarginLoop computes now. Null when the figure doesn't exist. */
  computedValue: number | null;
  receiptChecked: boolean;
  reason: string;
}

const SAMPLE_ORDERS = 3;
const ids = (lines: OrderLine[]) => lines.map((l) => l.order.orderId);

/** Figures from the two analysed periods and the forecast. Also the source for the drafter's evidence. */
export function coreFigures(engine: Engine): Figure[] {
  const { analysis: a, forecast: f, base, cur } = engine;
  const b = a.baseline;
  const c = a.current;
  const baseIds = ids(base.lines);
  const curIds = ids(cur.lines);
  const bothIds = [...baseIds, ...curIds];
  const excludedIds = f.excluded.map((x) => x.orderId);
  const national = (lines: OrderLine[]) => lines.filter((l) => l.order.zone === "national");
  const nationalShare = (lines: OrderLine[]) => round2((100 * national(lines).length) / Math.max(lines.length, 1));

  const perOrder = "Total ÷ settled orders in the period";
  const replay = "Each eligible order re-priced in the new box with the sample rate table, then averaged over eligible orders";
  const target = "Set by application code from the projected savings";

  return [
    { key: "profit_per_order_baseline", label: `Profit per order, ${b.label}`, value: round2(b.profitPerOrder), unit: "inr", basis: perOrder, sourceOrderIds: baseIds },
    { key: "profit_per_order_current", label: `Profit per order, ${c.label}`, value: round2(c.profitPerOrder), unit: "inr", basis: perOrder, sourceOrderIds: curIds },
    { key: "profit_per_order_change", label: "Change in profit per order", value: round2(c.profitPerOrder - b.profitPerOrder), unit: "inr", basis: `${c.label} minus ${b.label}`, sourceOrderIds: bothIds },
    { key: "orders_baseline", label: `Settled orders, ${b.label}`, value: b.settledOrders, unit: "count", basis: "Orders with a settlement line", sourceOrderIds: baseIds },
    { key: "orders_current", label: `Settled orders, ${c.label}`, value: c.settledOrders, unit: "count", basis: "Orders with a settlement line", sourceOrderIds: curIds },
    { key: "units_baseline", label: `Units, ${b.label}`, value: b.units, unit: "count", basis: "Units on settled orders", sourceOrderIds: baseIds },
    { key: "units_current", label: `Units, ${c.label}`, value: c.units, unit: "count", basis: "Units on settled orders", sourceOrderIds: curIds },
    { key: "national_share_baseline", label: `National-zone share of orders, ${b.label}`, value: nationalShare(base.lines), unit: "percent", basis: "National-zone orders ÷ settled orders", sourceOrderIds: baseIds },
    { key: "national_share_current", label: `National-zone share of orders, ${c.label}`, value: nationalShare(cur.lines), unit: "percent", basis: "National-zone orders ÷ settled orders", sourceOrderIds: curIds },
    ...a.drivers.map((d) => ({
      key: `driver_${d.key}`,
      label: `${d.label}: change in profit per order`,
      value: round2(d.delta),
      unit: "inr" as const,
      basis: "Effect on profit per order between the periods. Negative means it lowered profit",
      sourceOrderIds: bothIds,
    })),
    ...COMPONENTS.flatMap((k) => [
      { key: `component_${k.key}_per_order_baseline`, label: `${k.label} per order, ${b.label}`, value: round2(b.perOrder[k.key]), unit: "inr" as const, basis: perOrder, sourceOrderIds: baseIds },
      { key: `component_${k.key}_per_order_current`, label: `${k.label} per order, ${c.label}`, value: round2(c.perOrder[k.key]), unit: "inr" as const, basis: perOrder, sourceOrderIds: curIds },
    ]),
    { key: "projected_savings_per_order", label: "Projected savings per eligible order", value: round2(f.savingsPerOrder.total), unit: "inr", basis: replay, sourceOrderIds: f.eligibleOrderIds },
    { key: "projected_shipping_savings_per_order", label: "Projected forward shipping savings per order", value: round2(f.savingsPerOrder.shipping), unit: "inr", basis: replay, sourceOrderIds: f.eligibleOrderIds },
    { key: "projected_packaging_savings_per_order", label: "Projected packaging savings per order", value: round2(f.savingsPerOrder.packaging), unit: "inr", basis: replay, sourceOrderIds: f.eligibleOrderIds },
    { key: "projected_returns_savings_per_order", label: "Projected reverse-shipping savings per order", value: round2(f.savingsPerOrder.returns), unit: "inr", basis: replay, sourceOrderIds: f.eligibleOrderIds },
    { key: "projected_period_savings", label: `Projected savings on ${c.label} eligible orders`, value: round2(f.periodSavings), unit: "inr", basis: "Savings per eligible order × eligible orders", sourceOrderIds: f.eligibleOrderIds },
    { key: "eligible_orders", label: "Eligible single-unit orders replayed", value: f.eligibleOrders, unit: "count", basis: "Orders in the old box that fit the new one", sourceOrderIds: f.eligibleOrderIds },
    { key: "excluded_orders", label: "Orders excluded from the replay", value: f.excluded.length, unit: "count", basis: "Orders that don't fit the new box", sourceOrderIds: excludedIds },
    { key: "box_cost_from", label: `${f.fromBox.boxCode} packaging cost`, value: f.fromBox.costInr, unit: "inr", basis: "Box table, not computed from orders", sourceOrderIds: [] },
    { key: "box_cost_to", label: `${f.toBox.boxCode} packaging cost`, value: f.toBox.costInr, unit: "inr", basis: "Box table, not computed from orders", sourceOrderIds: [] },
    { key: "target_min_savings_per_order", label: "Success target: minimum savings per settled order", value: f.target.minSavingsPerOrder, unit: "inr", basis: target, sourceOrderIds: f.eligibleOrderIds },
    { key: "target_min_settled_orders", label: "Success target: minimum settled trial orders", value: f.target.minSettledOrders, unit: "count", basis: "Fixed minimum in application code", sourceOrderIds: [] },
    { key: "target_share_percent", label: "Target as a share of projected savings", value: Math.round(f.target.shareOfProjected * 100), unit: "percent", basis: "Fixed share in application code", sourceOrderIds: [] },
  ];
}

/** Figures from the later trial settlement. Pending orders only ever appear in the pending and total counts. */
function trialFigures(engine: Engine): Figure[] {
  const v = engine.verify();
  const settled = v.rows.map((r) => r.orderId);
  const pending = v.pending.map((p) => p.orderId);
  const s = v.observedSavings;
  const sameOrders = "Same settled trial orders priced in the old box, minus what they actually cost";
  return [
    { key: "trial_orders", label: "Orders shipped in the new box", value: v.trialOrders, unit: "count", basis: "Settled plus pending trial orders", sourceOrderIds: [...settled, ...pending] },
    { key: "trial_settled_orders", label: "Settled trial orders", value: v.settledOrders, unit: "count", basis: "Trial orders with a settlement line", sourceOrderIds: settled },
    { key: "trial_pending_orders", label: "Trial orders still pending settlement", value: v.pending.length, unit: "count", basis: "Trial orders without a settlement line", sourceOrderIds: pending },
    { key: "observed_savings_per_order", label: "Observed savings per settled trial order", value: round2(s.total), unit: "inr", basis: "Shipping, packaging and returns savings added up", sourceOrderIds: settled },
    { key: "observed_shipping_savings_per_order", label: "Observed shipping savings per order", value: round2(s.shipping), unit: "inr", basis: sameOrders, sourceOrderIds: settled },
    { key: "observed_packaging_savings_per_order", label: "Observed packaging savings per order", value: round2(s.packaging), unit: "inr", basis: sameOrders, sourceOrderIds: settled },
    { key: "observed_returns_savings_per_order", label: "Observed returns savings per order", value: round2(s.returns), unit: "inr", basis: "Pre-trial returns cost per order minus the trial's", sourceOrderIds: settled },
    { key: "observed_savings_excluding_returns_per_order", label: "Observed savings per order, without returns", value: round2(v.savingsExcludingReturns), unit: "inr", basis: sameOrders, sourceOrderIds: settled },
    { key: "realization_rate_percent", label: "Observed savings as a share of projected", value: round2(v.realizationRate * 100), unit: "percent", basis: "Observed ÷ projected savings per order", sourceOrderIds: settled },
  ];
}

interface Issued {
  figure: Figure;
  receipt: string;
}

const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

export class ClaimBook {
  private readonly core: Map<string, Issued>;
  private trial?: Map<string, Issued>;

  constructor(private readonly engine: Engine) {
    this.core = this.issue(coreFigures(engine), sha(engine.ds));
  }

  private issue(figures: Figure[], dataHash: string): Map<string, Issued> {
    const { seller, sku } = this.engine.ds;
    return new Map(
      figures.map((figure) => {
        const { key, value, unit, sourceOrderIds } = figure;
        const receipt = `mlr1-${sha([seller.sellerId, sku.sku, key, value, unit, sourceOrderIds, dataHash]).slice(0, 24)}`;
        return [key, { figure, receipt }];
      }),
    );
  }

  /** The trial settlement is loaded only when someone asks about it. */
  private find(key: string): Issued | undefined {
    const hit = this.core.get(key);
    if (hit) return hit;
    this.trial ??= this.issue(trialFigures(this.engine), sha(this.engine.trialData()));
    return this.trial.get(key);
  }

  claims(keys: string[]): Claim[] {
    return keys.map((key) => {
      const hit = this.find(key);
      if (!hit) throw new Error(`No figure named ${key}`);
      const { figure: f, receipt } = hit;
      return {
        figure: f.key,
        label: f.label,
        value: f.value,
        unit: f.unit,
        basis: f.basis,
        sourceOrderCount: f.sourceOrderIds.length,
        sampleOrderIds: f.sourceOrderIds.slice(0, SAMPLE_ORDERS),
        receipt,
      };
    });
  }

  check(input: ClaimInput): ClaimCheck {
    const hit = this.find(input.figure);
    const result = (status: ClaimStatus, reason: string): ClaimCheck => ({
      figure: input.figure,
      status,
      verified: status === "verified",
      claimedValue: input.value,
      computedValue: hit?.figure.value ?? null,
      receiptChecked: hit !== undefined && input.receipt !== undefined,
      reason,
    });
    if (!hit) return result("unknown_figure", "MarginLoop doesn't compute a figure with this name. Don't repeat the number.");

    const { figure: f, receipt } = hit;
    if (input.unit && input.unit !== f.unit) return result("unit_mismatch", `This figure is in ${f.unit}, not ${input.unit}.`);
    if (Math.abs(input.value - f.value) >= 0.005) {
      const flipped = Math.abs(input.value + f.value) < 0.005;
      return result("value_mismatch", flipped ? `Right size, wrong sign: the computed value is ${f.value}.` : `The computed value is ${f.value}.`);
    }
    const known = new Set(f.sourceOrderIds);
    const unsupported = (input.orderIds ?? []).filter((id) => !known.has(id));
    if (unsupported.length) return result("unsupported_orders", `Not among the ${known.size} orders behind this figure: ${unsupported.slice(0, 5).join(", ")}.`);
    if (input.receipt !== undefined && input.receipt !== receipt) {
      return result("receipt_mismatch", "The value matches, but the receipt was altered or issued from different data. Ask for a fresh claim.");
    }
    return result("verified", `Matches the computed value${input.receipt ? " and its receipt" : ""}.`);
  }
}
