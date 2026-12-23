import { round2 } from "./dataset";
import {
  averageTrial,
  isEligible,
  sumTrial,
  TRIAL_COMPONENTS,
  type BoxForecast,
  type TrialAmounts,
  type TrialComponent,
} from "./forecast";
import { buildOrderLine, type OrderLine } from "./profit";
import { shippingCost } from "./shipping";
import type { Dataset, PeriodInput } from "./types";

export type Verdict = "met" | "not_met" | "insufficient_data";

export interface VerifyRow {
  orderId: string;
  orderDate: string;
  zone: string;
  status: string;
  observed: TrialAmounts;
  counterfactual: { shipping: number; packaging: number }; // same order in the old box, via rate table
  projectedShipping: number; // rate-table shipping in the new box
  billedAboveProjection: boolean;
}

export interface TrialVerification {
  periodId: string;
  label: string;
  settlementAsOf: string;
  trialOrders: number;
  settledOrders: number; // shared denominator for every observed component
  pending: { orderId: string; orderDate: string; zone: string; daysSinceOrder: number }[];
  notInTrial: { orderId: string; reason: string }[];
  baselinePerOrder: TrialAmounts; // P2 eligible orders, observed (the forecast's "before")
  projectedPerOrder: TrialAmounts; // forecast "after"
  observedPerOrder: TrialAmounts; // settled trial orders only
  counterfactualPerOrder: { shipping: number; packaging: number };
  projectedSavings: TrialAmounts & { total: number };
  /** Shipping & packaging vs the same orders in the old box (mix-adjusted); returns vs baseline rate. */
  observedSavings: TrialAmounts & { total: number };
  /** Plain baseline − observed for every component, without zone-mix adjustment. */
  unadjustedSavings: TrialAmounts & { total: number };
  realizationRate: number; // observed total ÷ projected total
  /** Shipping + packaging only: the part the forecast actually modelled from a rate table. */
  savingsExcludingReturns: number;
  metExcludingReturns: boolean;
  returnedSettledOrders: number;
  cautions: string[];
  target: BoxForecast["target"];
  verdict: Verdict;
  verdictReason: string;
  exceptions: { orderId: string; note: string }[];
  rows: VerifyRow[];
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

export function verifyTrial(ds: Dataset, trial: PeriodInput, forecast: BoxForecast): TrialVerification {
  const { fromBox, toBox } = forecast;
  const settleBy = new Map(trial.settlements.map((s) => [s.orderId, s]));

  const notInTrial: TrialVerification["notInTrial"] = [];
  const pending: TrialVerification["pending"] = [];
  const settled: OrderLine[] = [];
  let trialOrders = 0;

  for (const o of trial.orders) {
    // A trial order is one that would have been eligible AND actually shipped in the new box.
    if (o.boxCode !== toBox.boxCode) {
      const reason = isEligible({ order: { ...o, boxCode: fromBox.boxCode } }, fromBox, toBox) ?? `shipped in ${o.boxCode}`;
      notInTrial.push({ orderId: o.orderId, reason });
      continue;
    }
    trialOrders++;
    const s = settleBy.get(o.orderId);
    if (!s) {
      pending.push({
        orderId: o.orderId,
        orderDate: o.orderDate,
        zone: o.zone,
        daysSinceOrder: daysBetween(o.orderDate, ds.trialConfig.settlementAsOf),
      });
      continue;
    }
    settled.push(buildOrderLine(o, s, ds.sku, toBox));
  }

  const rows: VerifyRow[] = settled.map((l) => {
    const deadOld = round2(l.order.deadWeightKg - toBox.tareKg + fromBox.tareKg);
    const cf = shippingCost(ds.rates, l.order.zone, deadOld, fromBox, ds.volumetricDivisor);
    const proj = shippingCost(ds.rates, l.order.zone, l.order.deadWeightKg, toBox, ds.volumetricDivisor);
    return {
      orderId: l.order.orderId,
      orderDate: l.order.orderDate,
      zone: l.order.zone,
      status: l.settlement.status === "returned" ? `returned (${l.settlement.returnCondition})` : "delivered",
      observed: { shipping: l.settlement.shippingFee, packaging: toBox.costInr, returns: l.amounts.returns },
      counterfactual: { shipping: cf.rate, packaging: fromBox.costInr },
      projectedShipping: proj.rate,
      billedAboveProjection: l.settlement.shippingFee > proj.rate,
    };
  });

  const n = rows.length;
  const observedPerOrder = averageTrial(rows.map((r) => r.observed));
  const counterfactualPerOrder = {
    shipping: n ? rows.reduce((a, r) => a + r.counterfactual.shipping, 0) / n : 0,
    packaging: n ? rows.reduce((a, r) => a + r.counterfactual.packaging, 0) / n : 0,
  };
  const baseline = forecast.before;

  const withTotal = (a: TrialAmounts) => ({ ...a, total: sumTrial(a) });
  const observedSavings = withTotal({
    shipping: counterfactualPerOrder.shipping - observedPerOrder.shipping,
    packaging: counterfactualPerOrder.packaging - observedPerOrder.packaging,
    returns: baseline.returns - observedPerOrder.returns,
  });
  const unadjusted = {} as TrialAmounts;
  for (const k of TRIAL_COMPONENTS) unadjusted[k as TrialComponent] = baseline[k] - observedPerOrder[k];
  const projected = forecast.savingsPerOrder;

  let verdict: Verdict;
  let verdictReason: string;
  if (n < forecast.target.minSettledOrders) {
    verdict = "insufficient_data";
    verdictReason = `Only ${n} settled trial orders; the target needs ${forecast.target.minSettledOrders}. ${pending.length} orders are still pending settlement.`;
  } else if (observedSavings.total >= forecast.target.minSavingsPerOrder) {
    verdict = "met";
    verdictReason = `Saved ₹${observedSavings.total.toFixed(2)} per settled order against a target of ₹${forecast.target.minSavingsPerOrder} (${n} settled orders).`;
  } else {
    verdict = "not_met";
    verdictReason = `Saved ₹${observedSavings.total.toFixed(2)} per settled order, below the ₹${forecast.target.minSavingsPerOrder} target (${n} settled orders).`;
  }

  const returnedSettledOrders = settled.filter((l) => l.settlement.status === "returned").length;
  const savingsExcludingReturns = observedSavings.shipping + observedSavings.packaging;
  const cautions: string[] = [];
  if (observedSavings.returns > projected.returns + 1) {
    cautions.push(
      `Returns saved ₹${observedSavings.returns.toFixed(2)} per order against ₹${projected.returns.toFixed(2)} projected. That rests on ${returnedSettledOrders} returned orders, and the forecast assumed no change in damage. Treat it as an early signal.`,
    );
  }
  if (pending.length) {
    cautions.push(`${pending.length} trial orders are still awaiting settlement and are excluded from every per-order figure above.`);
  }
  if (Math.abs(counterfactualPerOrder.shipping - baseline.shipping) > 1) {
    cautions.push(
      `Trial zone mix differs from ${forecast.periodId}: the same orders in the old box would cost ₹${counterfactualPerOrder.shipping.toFixed(2)} to ship vs ₹${baseline.shipping.toFixed(2)} baseline. Shipping savings are measured against the same orders to remove that mix effect.`,
    );
  }

  return {
    periodId: trial.id,
    label: trial.label,
    settlementAsOf: ds.trialConfig.settlementAsOf,
    trialOrders,
    settledOrders: n,
    pending,
    notInTrial,
    baselinePerOrder: baseline,
    projectedPerOrder: forecast.after,
    observedPerOrder,
    counterfactualPerOrder,
    projectedSavings: projected,
    observedSavings,
    unadjustedSavings: withTotal(unadjusted),
    realizationRate: projected.total ? observedSavings.total / projected.total : 0,
    savingsExcludingReturns,
    metExcludingReturns: n >= forecast.target.minSettledOrders && savingsExcludingReturns >= forecast.target.minSavingsPerOrder,
    returnedSettledOrders,
    cautions,
    target: forecast.target,
    verdict,
    verdictReason,
    exceptions: rows
      .filter((r) => r.billedAboveProjection)
      .map((r) => ({
        orderId: r.orderId,
        note: `Billed ₹${r.observed.shipping} for shipping vs ₹${r.projectedShipping} projected. Likely a marketplace weight dispute worth raising.`,
      })),
    rows,
  };
}
