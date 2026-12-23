import { round2 } from "./dataset";
import type { OrderLine, PeriodSummary } from "./profit";
import { shippingCost, volumetricWeightKg } from "./shipping";
import type { Box, Dataset } from "./types";

export const TRIAL_COMPONENTS = ["shipping", "packaging", "returns"] as const;
export type TrialComponent = (typeof TRIAL_COMPONENTS)[number];
export type TrialAmounts = Record<TrialComponent, number>;

export interface ForecastRow {
  orderId: string;
  zone: string;
  status: string;
  deadWeightBeforeKg: number;
  deadWeightAfterKg: number;
  billedBeforeKg: number;
  billedAfterKg: number;
  before: TrialAmounts; // observed on the settlement (packaging from the box table)
  after: TrialAmounts; // recalculated with the sample rate table and the smaller box
  replayMatchesObserved: boolean;
  saving: number;
}

export interface SuccessTarget {
  metric: string;
  minSavingsPerOrder: number;
  minSettledOrders: number;
  projectedSavingsPerOrder: number;
  shareOfProjected: number;
  description: string;
}

export interface BoxForecast {
  periodId: string;
  fromBox: Box;
  toBox: Box;
  eligibleOrders: number;
  eligibleOrderIds: string[];
  excluded: { orderId: string; reason: string }[];
  before: TrialAmounts; // per eligible order
  after: TrialAmounts;
  savingsPerOrder: TrialAmounts & { total: number };
  periodSavings: number; // savings per order × eligible orders in the replayed period
  calibration: { matched: number; checked: number; note: string };
  assumptions: string[];
  target: SuccessTarget;
  rows: ForecastRow[];
}

export const TARGET_SHARE_OF_PROJECTED = 0.8;
export const MIN_SETTLED_TRIAL_ORDERS = 30;

export function isEligible(line: { order: { boxCode: string; qty: number } }, fromBox: Box, toBox: Box): string | null {
  if (line.order.boxCode !== fromBox.boxCode) return `shipped in ${line.order.boxCode}, not ${fromBox.boxCode}`;
  if (line.order.qty > toBox.maxUnits) return `${line.order.qty} units do not fit ${toBox.boxCode} (max ${toBox.maxUnits})`;
  return null;
}

/** Recalculate one settled order as if it had shipped in `toBox`. */
export function replayOrder(l: OrderLine, ds: Pick<Dataset, "rates" | "volumetricDivisor">, fromBox: Box, toBox: Box): ForecastRow {
  const deadBefore = l.order.deadWeightKg;
  const deadAfter = round2(deadBefore - fromBox.tareKg + toBox.tareKg);
  const replayOld = shippingCost(ds.rates, l.order.zone, deadBefore, fromBox, ds.volumetricDivisor);
  const projected = shippingCost(ds.rates, l.order.zone, deadAfter, toBox, ds.volumetricDivisor);
  const returned = l.settlement.status === "returned";
  const before: TrialAmounts = {
    shipping: l.settlement.shippingFee,
    packaging: fromBox.costInr,
    returns: l.amounts.returns,
  };
  const newReverse = returned ? projected.rate : 0;
  const after: TrialAmounts = {
    shipping: projected.rate,
    packaging: toBox.costInr,
    returns: before.returns - l.settlement.reverseShippingFee + newReverse,
  };
  const replayMatchesObserved =
    replayOld.rate === l.settlement.shippingFee && (!returned || replayOld.rate === l.settlement.reverseShippingFee);
  return {
    orderId: l.order.orderId,
    zone: l.order.zone,
    status: returned ? `returned (${l.settlement.returnCondition})` : "delivered",
    deadWeightBeforeKg: deadBefore,
    deadWeightAfterKg: deadAfter,
    billedBeforeKg: replayOld.billedKg,
    billedAfterKg: projected.billedKg,
    before,
    after,
    replayMatchesObserved,
    saving: sumTrial(before) - sumTrial(after),
  };
}

export function sumTrial(a: TrialAmounts): number {
  return a.shipping + a.packaging + a.returns;
}

export function averageTrial(rows: TrialAmounts[]): TrialAmounts {
  const n = rows.length;
  const out: TrialAmounts = { shipping: 0, packaging: 0, returns: 0 };
  if (!n) return out;
  for (const r of rows) for (const k of TRIAL_COMPONENTS) out[k] += r[k];
  for (const k of TRIAL_COMPONENTS) out[k] /= n; // one denominator for every component
  return out;
}

export function forecastBoxChange(ds: Dataset, period: PeriodSummary): BoxForecast {
  const fromBox = ds.boxes.find((b) => b.boxCode === ds.trialConfig.fromBox)!;
  const toBox = ds.boxes.find((b) => b.boxCode === ds.trialConfig.toBox)!;

  const excluded: { orderId: string; reason: string }[] = [];
  const eligible: OrderLine[] = [];
  for (const l of period.lines) {
    const reason = isEligible(l, fromBox, toBox);
    if (reason) excluded.push({ orderId: l.order.orderId, reason });
    else eligible.push(l);
  }

  const rows = eligible.map((l) => replayOrder(l, ds, fromBox, toBox));
  const before = averageTrial(rows.map((r) => r.before));
  const after = averageTrial(rows.map((r) => r.after));
  const savings = {
    shipping: before.shipping - after.shipping,
    packaging: before.packaging - after.packaging,
    returns: before.returns - after.returns,
    total: sumTrial(before) - sumTrial(after),
  };
  const matched = rows.filter((r) => r.replayMatchesObserved).length;

  const minSavings = Math.floor(savings.total * TARGET_SHARE_OF_PROJECTED);
  const target: SuccessTarget = {
    metric: "Shipping + packaging + returns saved per settled trial order",
    minSavingsPerOrder: minSavings,
    minSettledOrders: MIN_SETTLED_TRIAL_ORDERS,
    projectedSavingsPerOrder: savings.total,
    shareOfProjected: TARGET_SHARE_OF_PROJECTED,
    description: `Trial succeeds if settled trial orders save at least ₹${minSavings} per order (${Math.round(
      TARGET_SHARE_OF_PROJECTED * 100,
    )}% of the ₹${savings.total.toFixed(2)} projection) across at least ${MIN_SETTLED_TRIAL_ORDERS} settled orders.`,
  };

  const vol = (b: Box) => volumetricWeightKg(b, ds.volumetricDivisor).toFixed(2);
  const assumptions = [
    `Replays the ${rows.length} eligible ${period.label} orders with the same zones and the same return outcomes.`,
    `Billed weight = max(dead weight, L×W×H ÷ ${ds.volumetricDivisor}), rounded up to the next 0.5 kg slab.`,
    `${fromBox.boxCode} ${fromBox.lengthCm}×${fromBox.widthCm}×${fromBox.heightCm} cm → volumetric ${vol(fromBox)} kg; ${toBox.boxCode} ${toBox.lengthCm}×${toBox.widthCm}×${toBox.heightCm} cm → volumetric ${vol(toBox)} kg.`,
    `Dead weight changes by the box tare: ${fromBox.tareKg} kg → ${toBox.tareKg} kg.`,
    `Forward and reverse shipping use the sample rate table (not an official marketplace rate card). It reproduces ${matched} of ${rows.length} observed shipping fees for these orders.`,
    `Packaging cost per shipment: ₹${fromBox.costInr} (${fromBox.description}) → ₹${toBox.costInr} (${toBox.description}).`,
    `No reduction in damage returns is assumed. Only reverse shipping on returned orders changes.`,
    `Orders with more than ${toBox.maxUnits} unit(s) don't fit ${toBox.boxCode} and are excluded (${excluded.length} orders).`,
  ];

  return {
    periodId: period.id,
    fromBox,
    toBox,
    eligibleOrders: rows.length,
    eligibleOrderIds: rows.map((r) => r.orderId),
    excluded,
    before,
    after,
    savingsPerOrder: savings,
    periodSavings: savings.total * rows.length,
    calibration: {
      matched,
      checked: rows.length,
      note: `Sample rate table reproduces ${matched}/${rows.length} observed forward and reverse shipping fees.`,
    },
    assumptions,
    target,
    rows,
  };
}
