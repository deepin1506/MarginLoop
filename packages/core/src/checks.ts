// Pure rules for orders and delivery areas worth checking first.
// Returns codes and numbers only — never sentences, scores out of 100, or claims about buyers.

import { round2 } from "./dataset";
import type { PeriodSummary } from "./profit";
import { shippingCost } from "./shipping";
import { ZONES, type Dataset, type Zone } from "./types";

export const MIN_ZONE_PAID_ORDERS = 20;
export const MIN_ZONE_RETURNS_NOW = 5;
export const CHECKED_ZONES = ZONES.length; // 3
export const RETURN_JUMP_ALPHA = 0.05;
export const MAX_RETURN_JUMP_P = RETURN_JUMP_ALPHA / CHECKED_ZONES;
export const PAYOUT_TOLERANCE_INR = 0.01;

export type PayoutCode = "refund_on_delivered" | "refund_above_sale" | "delivery_overcharged";

export interface ZonePeriodCheck {
  paidOrders: number;
  returned: number;
  damaged: number;
  returnsCost: number;
  riskPerOrder: number;
}

export interface AreaCheck {
  zone: Zone;
  before: ZonePeriodCheck;
  now: ZonePeriodCheck;
}

export interface ReturnJump {
  zone: Zone;
  beforePaid: number;
  beforeReturned: number;
  beforeDamaged: number;
  nowPaid: number;
  nowReturned: number;
  nowDamaged: number;
  pValue: number;
  extraReturns: number;
  extraCost: number;
  orderIds: string[]; // returned order IDs in the later month, costliest first
}

export interface PayoutFlag {
  orderId: string;
  code: PayoutCode;
  amount: number;
}

export interface CheckLimits {
  minPaidOrders: number;
  minReturnsNow: number;
  checkedZones: number;
  alpha: number;
  maxP: number;
}

export interface OrderChecks {
  areas: AreaCheck[];
  returnsComparable: boolean;
  returnJumps: ReturnJump[];
  payouts: PayoutFlag[];
  ratesChecked: boolean;
  limits: CheckLimits;
}

const logFacts: number[] = [0, 0];

/** Exact ln(n!) via cached table, so large uploads never overflow. */
export function logFactorial(n: number): number {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`Invalid factorial input: ${n}`);
  for (let i = logFacts.length; i <= n; i++) {
    logFacts.push(logFacts[i - 1]! + Math.log(i));
  }
  return logFacts[n]!;
}

function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k);
}

/**
 * One-sided Fisher exact p-value testing whether the return rate in the later month
 * (nowReturned / nowPaid) is higher than in the earlier month (beforeReturned / beforePaid).
 */
export function fisherOneSidedP(
  beforeReturned: number,
  beforePaid: number,
  nowReturned: number,
  nowPaid: number,
): number {
  if (beforePaid <= 0 || nowPaid <= 0 || nowReturned <= 0) return 1;
  const totalPaid = beforePaid + nowPaid;
  const totalReturned = beforeReturned + nowReturned;
  const minX = Math.max(0, totalReturned - beforePaid);
  const maxX = Math.min(nowPaid, totalReturned);
  if (nowReturned <= minX) return 1;
  if (nowReturned > maxX) return 0;

  const logDenom = logChoose(totalPaid, totalReturned);
  const lps: number[] = [];
  let maxLp = -Infinity;
  for (let x = nowReturned; x <= maxX; x++) {
    const lp = logChoose(nowPaid, x) + logChoose(beforePaid, totalReturned - x) - logDenom;
    if (lp > maxLp) maxLp = lp;
    lps.push(lp);
  }
  if (maxLp === -Infinity) return 0;
  let sum = 0;
  for (const lp of lps) sum += Math.exp(lp - maxLp);
  return Math.min(1, Math.exp(maxLp + Math.log(sum)));
}

function summarizeZone(p: PeriodSummary, zone: Zone): ZonePeriodCheck {
  const inZone = p.lines.filter((l) => l.order.zone === zone);
  const returnedLines = inZone.filter((l) => l.settlement.status === "returned");
  const paidOrders = inZone.length;
  const returned = returnedLines.length;
  const damaged = returnedLines.filter((l) => l.settlement.returnCondition === "damaged").length;
  const returnsCost = returnedLines.reduce((acc, l) => acc + l.amounts.returns, 0);
  return {
    paidOrders,
    returned,
    damaged,
    returnsCost,
    riskPerOrder: paidOrders > 0 ? returnsCost / paidOrders : 0,
  };
}

export function checkOrders(ds: Dataset, base: PeriodSummary, cur: PeriodSummary): OrderChecks {
  const areas: AreaCheck[] = [];
  const returnJumps: ReturnJump[] = [];

  for (const zone of ZONES) {
    const before = summarizeZone(base, zone);
    const now = summarizeZone(cur, zone);
    if (before.paidOrders === 0 && now.paidOrders === 0) continue;
    areas.push({ zone, before, now });

    if (
      before.paidOrders >= MIN_ZONE_PAID_ORDERS &&
      now.paidOrders >= MIN_ZONE_PAID_ORDERS &&
      now.returned >= MIN_ZONE_RETURNS_NOW &&
      now.returned / now.paidOrders > before.returned / before.paidOrders
    ) {
      const pValue = fisherOneSidedP(before.returned, before.paidOrders, now.returned, now.paidOrders);
      if (pValue <= MAX_RETURN_JUMP_P) {
        const earlierRate = before.returned / before.paidOrders;
        const extraReturns = now.returned - now.paidOrders * earlierRate;
        const avgReturnCostNow = now.returnsCost / now.returned;
        const extraCost = extraReturns * avgReturnCostNow;
        const orderIds = cur.lines
          .filter((l) => l.order.zone === zone && l.settlement.status === "returned")
          .sort((a, b) => b.amounts.returns - a.amounts.returns || a.order.orderId.localeCompare(b.order.orderId))
          .map((l) => l.order.orderId);
        returnJumps.push({
          zone,
          beforePaid: before.paidOrders,
          beforeReturned: before.returned,
          beforeDamaged: before.damaged,
          nowPaid: now.paidOrders,
          nowReturned: now.returned,
          nowDamaged: now.damaged,
          pValue,
          extraReturns,
          extraCost,
          orderIds,
        });
      }
    }
  }

  const returnsComparable = areas.some(
    (a) => a.before.paidOrders >= MIN_ZONE_PAID_ORDERS && a.now.paidOrders >= MIN_ZONE_PAID_ORDERS,
  );
  returnJumps.sort((a, b) => b.extraCost - a.extraCost || a.zone.localeCompare(b.zone));

  const ratesChecked = ds.seller.synthetic === true;
  const boxBy = new Map(ds.boxes.map((b) => [b.boxCode, b]));
  const payouts: PayoutFlag[] = [];

  for (const l of cur.lines) {
    const { order: o, settlement: s } = l;
    if (s.status === "delivered" && s.refundAmount > 0) {
      payouts.push({ orderId: o.orderId, code: "refund_on_delivered", amount: round2(s.refundAmount) });
    } else if (s.status === "returned" && s.refundAmount - s.saleAmount > PAYOUT_TOLERANCE_INR + 1e-9) {
      payouts.push({ orderId: o.orderId, code: "refund_above_sale", amount: round2(s.refundAmount - s.saleAmount) });
    }
    if (ratesChecked) {
      const box = boxBy.get(o.boxCode);
      if (box) {
        const expected = shippingCost(ds.rates, o.zone, o.deadWeightKg, box, ds.volumetricDivisor).rate;
        if (s.shippingFee - expected > PAYOUT_TOLERANCE_INR + 1e-9) {
          payouts.push({ orderId: o.orderId, code: "delivery_overcharged", amount: round2(s.shippingFee - expected) });
        }
      }
    }
  }

  payouts.sort((a, b) => b.amount - a.amount || a.orderId.localeCompare(b.orderId) || a.code.localeCompare(b.code));

  return {
    areas,
    returnsComparable,
    returnJumps,
    payouts,
    ratesChecked,
    limits: {
      minPaidOrders: MIN_ZONE_PAID_ORDERS,
      minReturnsNow: MIN_ZONE_RETURNS_NOW,
      checkedZones: CHECKED_ZONES,
      alpha: RETURN_JUMP_ALPHA,
      maxP: MAX_RETURN_JUMP_P,
    },
  };
}
