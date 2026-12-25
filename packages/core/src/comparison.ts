// Did the new box help, or did December just differ from October? Compares trial orders with orders kept in the
// old box over the same dates. verify.ts still gives the before-and-after result. This sits beside it.
//
// Ranges are 95% Welch intervals for a difference between two averages. They're rough when few orders are
// returned, so nothing that includes returns is called either way until each group has MIN_RETURNED_PER_GROUP.

import { averageTrial, isEligible, MIN_SETTLED_TRIAL_ORDERS, sumTrial, type BoxForecast, type TrialAmounts } from "./forecast";
import { buildOrderLine, type OrderLine } from "./profit";
import type { Box, Dataset, PeriodInput } from "./types";
import type { TrialVerification } from "./verify";

export const MIN_RETURNED_PER_GROUP = 10;

export type PartKey = "shipping_packaging" | "returns" | "total";
/** proven: the whole range is a saving. worse: the whole range is a loss. too_early: it could be either. */
export type PartVerdict = "proven" | "worse" | "too_early";

export interface GroupSummary {
  boxCode: string;
  orders: number;
  settled: number;
  pending: number;
  returned: number; // of the settled ones
  nationalShare: number; // of the settled ones
  perOrder: TrialAmounts; // settled orders only
}

export interface ComparedPart {
  key: PartKey;
  label: string;
  oldBox: number; // cost per settled order
  newBox: number;
  saving: number;
  low: number;
  high: number;
  verdict: PartVerdict;
}

export interface GroupComparison {
  from: string;
  to: string;
  oldGroup: GroupSummary;
  newGroup: GroupSummary;
  parts: ComparedPart[];
  minReturnedPerGroup: number; // before returns, or a total that includes them, are called either way
  /** Returns cost per order before the trial, and how far it moved in the old box alone. */
  returnsBefore: number;
  returnsMovedWithoutNewBox: number;
  /** Settled orders each group would need to confirm a returns saving as big as the before-and-after one. */
  settledNeededPerGroup: number | null;
  findings: string[];
  notCompared: { orderId: string; reason: string }[];
}

const mean = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
const variance = (xs: number[]) => {
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
};
const rupees = (n: number) => `${n < 0 ? "−" : ""}₹${Math.abs(n).toFixed(2)}`;

/** 95% interval for mean(a) − mean(b), without assuming both groups vary equally. */
export function welchInterval(a: number[], b: number[]): { diff: number; low: number; high: number } {
  if (a.length < 2 || b.length < 2) return { diff: a.length && b.length ? mean(a) - mean(b) : 0, low: -Infinity, high: Infinity };
  const diff = mean(a) - mean(b);
  const va = variance(a) / a.length;
  const vb = variance(b) / b.length;
  const se = Math.sqrt(va + vb);
  if (se === 0) return { diff, low: diff, high: diff };
  const df = (va + vb) ** 2 / (va ** 2 / (a.length - 1) + vb ** 2 / (b.length - 1));
  const z = 1.959964;
  const t = z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2); // Student's t from the normal
  return { diff, low: diff - t * se, high: diff + t * se };
}

function group(box: Box, orders: number, settled: OrderLine[]): GroupSummary & { amounts: TrialAmounts[] } {
  const amounts = settled.map((l) => ({ shipping: l.settlement.shippingFee, packaging: box.costInr, returns: l.amounts.returns }));
  return {
    boxCode: box.boxCode,
    orders,
    settled: settled.length,
    pending: orders - settled.length,
    returned: settled.filter((l) => l.settlement.status === "returned").length,
    nationalShare: settled.length ? settled.filter((l) => l.order.zone === "national").length / settled.length : 0,
    perOrder: averageTrial(amounts),
    amounts,
  };
}

export function compareGroups(ds: Dataset, trial: PeriodInput, control: PeriodInput, forecast: BoxForecast, before: TrialVerification): GroupComparison {
  const { fromBox, toBox } = forecast;
  const notCompared: GroupComparison["notCompared"] = [];

  const collect = (p: PeriodInput, box: Box) => {
    const settleBy = new Map(p.settlements.map((s) => [s.orderId, s]));
    let orders = 0;
    const settled: OrderLine[] = [];
    for (const o of p.orders) {
      // Both groups hold only orders that fit the new box, so the box is the difference between them.
      const reason = o.boxCode !== box.boxCode ? `shipped in ${o.boxCode}` : isEligible({ order: { ...o, boxCode: fromBox.boxCode } }, fromBox, toBox);
      if (reason) {
        notCompared.push({ orderId: o.orderId, reason });
        continue;
      }
      orders++;
      const s = settleBy.get(o.orderId);
      if (s) settled.push(buildOrderLine(o, s, ds.sku, box));
    }
    return group(box, orders, settled);
  };
  const { amounts: oldRows, ...oldGroup } = collect(control, fromBox);
  const { amounts: newRows, ...newGroup } = collect(trial, toBox);

  const enoughSettled = Math.min(oldGroup.settled, newGroup.settled) >= MIN_SETTLED_TRIAL_ORDERS;
  const enoughReturned = Math.min(oldGroup.returned, newGroup.returned) >= MIN_RETURNED_PER_GROUP;
  const part = (key: PartKey, label: string, cost: (a: TrialAmounts) => number): ComparedPart => {
    const { diff, low, high } = welchInterval(oldRows.map(cost), newRows.map(cost));
    const canTell = enoughSettled && (key === "shipping_packaging" || enoughReturned);
    return {
      key,
      label,
      oldBox: oldRows.length ? mean(oldRows.map(cost)) : 0,
      newBox: newRows.length ? mean(newRows.map(cost)) : 0,
      saving: diff,
      low,
      high,
      verdict: !canTell ? "too_early" : low > 0 ? "proven" : high < 0 ? "worse" : "too_early",
    };
  };
  const parts = [
    part("shipping_packaging", "Shipping + packaging", (a) => a.shipping + a.packaging),
    part("returns", "Returns", (a) => a.returns),
    part("total", "Total", sumTrial),
  ];

  // Usual sample-size rule for two averages: 95% confidence, 80% chance of seeing a real saving of this size.
  const claimed = before.observedSavings.returns;
  const spread = oldRows.length > 1 && newRows.length > 1 ? (variance(oldRows.map((a) => a.returns)) + variance(newRows.map((a) => a.returns))) / 2 : 0;
  const settledNeededPerGroup = claimed > 0 && spread > 0 ? Math.ceil((2 * spread * (1.959964 + 0.841621) ** 2) / claimed ** 2) : null;

  const returnsBefore = forecast.before.returns;
  const returnsMovedWithoutNewBox = returnsBefore - oldGroup.perOrder.returns;

  return {
    from: control.from,
    to: control.to,
    oldGroup,
    newGroup,
    parts,
    minReturnedPerGroup: MIN_RETURNED_PER_GROUP,
    returnsBefore,
    returnsMovedWithoutNewBox,
    settledNeededPerGroup,
    findings: findings(parts, oldGroup, newGroup, { returnsBefore, returnsMovedWithoutNewBox, settledNeededPerGroup, claimed, sameOrders: before.savingsExcludingReturns, monthBefore: ds.current.label }),
    notCompared,
  };
}

function findings(
  parts: ComparedPart[],
  oldGroup: GroupSummary,
  newGroup: GroupSummary,
  r: { returnsBefore: number; returnsMovedWithoutNewBox: number; settledNeededPerGroup: number | null; claimed: number; sameOrders: number; monthBefore: string },
): string[] {
  const [ship, returns] = parts as [ComparedPart, ComparedPart, ComparedPart];
  const out: string[] = [];
  if (Math.min(oldGroup.settled, newGroup.settled) < MIN_SETTLED_TRIAL_ORDERS) {
    return [`Each group needs ${MIN_SETTLED_TRIAL_ORDERS} settled orders before they can be compared. The old box has ${oldGroup.settled} and the new box has ${newGroup.settled}.`];
  }
  const range = (p: ComparedPart) => `likely between ${rupees(p.low)} and ${rupees(p.high)}`;

  if (ship.verdict === "proven") out.push(`The new box cut shipping and packaging by ${rupees(ship.saving)} per order, ${range(ship)}. The season can't explain that, because both groups shipped on the same dates.`);
  else if (ship.verdict === "worse") out.push(`Shipping and packaging cost ${rupees(-ship.saving)} more per order in the new box.`);
  else out.push(`It's too early to say whether the new box cut shipping and packaging. The difference is ${range(ship)}.`);

  if (returns.verdict === "proven") out.push(`Returns cost ${rupees(returns.saving)} less per order in the new box, ${range(returns)}.`);
  else if (returns.verdict === "worse") out.push(`Returns cost ${rupees(-returns.saving)} more per order in the new box.`);
  else {
    out.push(
      `It's too early to say whether the new box cut returns. The difference is ${range(returns)}, from ${newGroup.returned} returned orders in the new box and ${oldGroup.returned} in the old one. Each group needs at least ${MIN_RETURNED_PER_GROUP}.` +
        (r.settledNeededPerGroup && r.settledNeededPerGroup > Math.min(oldGroup.settled, newGroup.settled) ? ` Confirming a saving of ${rupees(r.claimed)} would take about ${r.settledNeededPerGroup} settled orders in each group.` : ""),
    );
  }
  if (r.claimed > 0 && r.returnsMovedWithoutNewBox > 0) {
    out.push(`Returns also fell in the old box, from ${rupees(r.returnsBefore)} per order in ${r.monthBefore} to ${rupees(oldGroup.perOrder.returns)}. So the new box may not deserve credit for all of the ${rupees(r.claimed)} before-and-after saving.`);
  }
  if (Math.abs(oldGroup.nationalShare - newGroup.nationalShare) > 0.1) {
    out.push(`The groups differ in national orders (${Math.round(oldGroup.nationalShare * 100)}% in the old box, ${Math.round(newGroup.nationalShare * 100)}% in the new one), which affects this shipping comparison. The result for the same orders priced in both boxes, ${rupees(r.sameOrders)} per order, doesn't have that problem.`);
  }
  return out;
}
