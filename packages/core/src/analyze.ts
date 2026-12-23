import { contributionWaterfall, decomposeByDimension, type DimensionBreakdown, type Waterfall } from "./analysis/contribution";
import { COMPONENTS, summarizePeriod, type ComponentKey, type OrderLine, type PeriodSummary } from "./profit";
import type { Dataset } from "./types";

export const DIMENSIONS = {
  zone: (l: OrderLine) => l.order.zone,
  qty: (l: OrderLine) => (l.order.qty === 1 ? "1 unit" : `${l.order.qty} units`),
  status: (l: OrderLine) =>
    l.settlement.status === "delivered" ? "delivered" : `returned (${l.settlement.returnCondition})`,
  box: (l: OrderLine) => l.order.boxCode,
} as const;
export type DimensionKey = keyof typeof DIMENSIONS;

export interface MarginAnalysis {
  seller: Dataset["seller"];
  sku: Dataset["sku"];
  formula: string;
  baseline: PeriodHeadline;
  current: PeriodHeadline;
  waterfall: Waterfall<ComponentKey>;
  /** Steps ranked by how much they reduced profit per order (most negative first). */
  drivers: { key: ComponentKey; label: string; delta: number; shareOfDrop: number }[];
  /** For every component, its change split by each dimension. */
  breakdowns: Record<ComponentKey, Record<DimensionKey, DimensionBreakdown>>;
}

export interface PeriodHeadline {
  id: string;
  label: string;
  from: string;
  to: string;
  settledOrders: number;
  units: number;
  pendingOrders: number;
  totalProfit: number;
  profitPerOrder: number;
  perOrder: PeriodSummary["perOrder"];
  totals: PeriodSummary["totals"];
}

export const PROFIT_FORMULA =
  "Profit per order = (list value − discounts − commission − fixed fee − forward shipping − packaging − cost of goods − returns) ÷ settled orders in the period. " +
  "Returns = refund + reverse shipping − cost of goods recovered from restockable returns. The same settled-order count divides every component, so the components add up to profit per order exactly.";

export function headline(p: PeriodSummary): PeriodHeadline {
  return {
    id: p.id,
    label: p.label,
    from: p.from,
    to: p.to,
    settledOrders: p.settledOrders,
    units: p.units,
    pendingOrders: p.pendingOrderIds.length,
    totalProfit: p.totalProfit,
    profitPerOrder: p.profitPerOrder,
    perOrder: p.perOrder,
    totals: p.totals,
  };
}

export function analyzeMargin(ds: Dataset): { analysis: MarginAnalysis; base: PeriodSummary; cur: PeriodSummary } {
  const base = summarizePeriod(ds.baseline, ds.sku, ds.boxes);
  const cur = summarizePeriod(ds.current, ds.sku, ds.boxes);
  const waterfall = contributionWaterfall(COMPONENTS, base.perOrder, cur.perOrder);

  const totalDrop = waterfall.steps.filter((s) => s.delta < 0).reduce((a, s) => a + s.delta, 0);
  const drivers = [...waterfall.steps]
    .sort((a, b) => a.delta - b.delta)
    .map((s) => ({ key: s.key, label: s.label, delta: s.delta, shareOfDrop: s.delta < 0 && totalDrop < 0 ? s.delta / totalDrop : 0 }));

  const breakdowns = {} as MarginAnalysis["breakdowns"];
  for (const c of COMPONENTS) {
    breakdowns[c.key] = {} as Record<DimensionKey, DimensionBreakdown>;
    for (const [dim, fn] of Object.entries(DIMENSIONS) as [DimensionKey, (l: OrderLine) => string][]) {
      breakdowns[c.key][dim] = decomposeByDimension(dim, base.lines, cur.lines, (l) => l.amounts[c.key], fn);
    }
  }

  return {
    analysis: {
      seller: ds.seller,
      sku: ds.sku,
      formula: PROFIT_FORMULA,
      baseline: headline(base),
      current: headline(cur),
      waterfall,
      drivers,
      breakdowns,
    },
    base,
    cur,
  };
}

export interface SourceOrderRow {
  period: string;
  orderId: string;
  orderDate: string;
  zone: string;
  qty: number;
  boxCode: string;
  status: string;
  componentValue: number;
  profit: number;
}

/** Source orders behind a component, for the seller to inspect. Sorted by component value, largest first. */
export function sourceOrders(base: PeriodSummary, cur: PeriodSummary, key: ComponentKey): SourceOrderRow[] {
  const rows = (p: PeriodSummary) =>
    p.lines.map((l) => ({
      period: p.id,
      orderId: l.order.orderId,
      orderDate: l.order.orderDate,
      zone: l.order.zone,
      qty: l.order.qty,
      boxCode: l.order.boxCode,
      status: DIMENSIONS.status(l),
      componentValue: l.amounts[key],
      profit: l.profit,
    }));
  return [...rows(base), ...rows(cur)].sort((a, b) => b.componentValue - a.componentValue || a.orderId.localeCompare(b.orderId));
}
