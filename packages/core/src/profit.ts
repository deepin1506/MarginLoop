import type { Box, Order, PeriodInput, SettlementRow, Sku } from "./types";

/**
 * Profit formula (per order i, INR):
 *
 *   profit_i = list_value_i − discount_i − commission_i − fixed_fee_i
 *              − shipping_i − packaging_i − cogs_i − returns_i
 *
 *   list_value  = list_price × qty
 *   discount    = (list_price − selling_price) × qty
 *   commission, fixed_fee, shipping = forward fees on the settlement line
 *   packaging   = seller's cost of the box used (box + filler/insert)
 *   cogs        = unit_cost × qty (the goods left the shelf)
 *   returns     = refund + reverse_shipping − recovered_cogs
 *                 (recovered_cogs = cogs when the return is restockable, else 0)
 *
 * This equals net_settlement − packaging − cogs + recovered_cogs, which we assert per order.
 *
 * Profit per order for a period = Σ profit_i / N, where N is the number of SETTLED orders in
 * the period. Every component uses the same N, so the per-order components add up exactly to
 * profit per order, and a period-to-period waterfall reconciles with no residual.
 * Orders without a settlement line are "pending" and are excluded from both numerator and N.
 *
 * Out of scope for the prototype: GST on fees, TCS/TDS, payment-gateway and storage fees.
 */
export const COMPONENTS = [
  { key: "listValue", label: "List price value", sign: 1 },
  { key: "discount", label: "Discounts", sign: -1 },
  { key: "commission", label: "Commission", sign: -1 },
  { key: "fixedFee", label: "Fixed fee", sign: -1 },
  { key: "shipping", label: "Forward shipping", sign: -1 },
  { key: "packaging", label: "Packaging", sign: -1 },
  { key: "cogs", label: "Cost of goods", sign: -1 },
  { key: "returns", label: "Returns", sign: -1 },
] as const;

export type ComponentKey = (typeof COMPONENTS)[number]["key"];
export type ComponentAmounts = Record<ComponentKey, number>;

export interface OrderLine {
  order: Order;
  settlement: SettlementRow;
  amounts: ComponentAmounts; // positive magnitudes; apply COMPONENTS[].sign for profit
  recoveredCogs: number;
  profit: number;
}

export interface PeriodSummary {
  id: string;
  label: string;
  from: string;
  to: string;
  settledOrders: number; // N, the shared denominator
  units: number;
  pendingOrderIds: string[];
  totals: ComponentAmounts;
  perOrder: ComponentAmounts;
  totalProfit: number;
  profitPerOrder: number;
  lines: OrderLine[];
}

export function emptyAmounts(): ComponentAmounts {
  return Object.fromEntries(COMPONENTS.map((c) => [c.key, 0])) as ComponentAmounts;
}

export function signedProfit(a: ComponentAmounts): number {
  return COMPONENTS.reduce((acc, c) => acc + c.sign * a[c.key], 0);
}

export function buildOrderLine(order: Order, s: SettlementRow, sku: Sku, box: Box): OrderLine {
  const cogs = sku.unitCostInr * order.qty;
  const recoveredCogs = s.status === "returned" && s.returnCondition === "restockable" ? cogs : 0;
  const amounts: ComponentAmounts = {
    listValue: order.listPrice * order.qty,
    discount: (order.listPrice - order.sellingPrice) * order.qty,
    commission: s.commission,
    fixedFee: s.fixedFee,
    shipping: s.shippingFee,
    packaging: box.costInr,
    cogs,
    returns: s.refundAmount + s.reverseShippingFee - recoveredCogs,
  };
  const profit = signedProfit(amounts);
  const viaSettlement = s.netSettlement - box.costInr - cogs + recoveredCogs;
  if (Math.abs(profit - viaSettlement) > 0.011) {
    throw new Error(
      `Profit mismatch for ${order.orderId}: components ${profit.toFixed(2)} vs settlement ${viaSettlement.toFixed(2)}`,
    );
  }
  return { order, settlement: s, amounts, recoveredCogs, profit };
}

export function summarizePeriod(p: PeriodInput, sku: Sku, boxes: Box[]): PeriodSummary {
  const boxBy = new Map(boxes.map((b) => [b.boxCode, b]));
  const settleBy = new Map(p.settlements.map((s) => [s.orderId, s]));
  const lines: OrderLine[] = [];
  const pendingOrderIds: string[] = [];
  for (const o of p.orders) {
    const s = settleBy.get(o.orderId);
    if (!s) {
      pendingOrderIds.push(o.orderId);
      continue;
    }
    lines.push(buildOrderLine(o, s, sku, boxBy.get(o.boxCode)!));
  }
  return summarizeLines(p, lines, pendingOrderIds);
}

export function summarizeLines(
  meta: { id: string; label: string; from: string; to: string },
  lines: OrderLine[],
  pendingOrderIds: string[] = [],
): PeriodSummary {
  const totals = emptyAmounts();
  let units = 0;
  for (const l of lines) {
    units += l.order.qty;
    for (const c of COMPONENTS) totals[c.key] += l.amounts[c.key];
  }
  const n = lines.length;
  const perOrder = emptyAmounts();
  for (const c of COMPONENTS) perOrder[c.key] = n ? totals[c.key] / n : 0;
  const totalProfit = signedProfit(totals);
  return {
    id: meta.id,
    label: meta.label,
    from: meta.from,
    to: meta.to,
    settledOrders: n,
    units,
    pendingOrderIds,
    totals,
    perOrder,
    totalProfit,
    profitPerOrder: n ? totalProfit / n : 0,
    lines,
  };
}
