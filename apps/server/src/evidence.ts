import { round2 } from "@marginloop/core";
import { coreFigures } from "./claims";
import type { AllowedFigure, EvidencePack } from "./drafter/types";
import type { Engine } from "./engine";

/** Figures a draft may quote, besides the biggest drivers. Values come from the shared figure list in claims.ts. */
const QUOTABLE_FIGURES = [
  "profit_per_order_baseline",
  "profit_per_order_current",
  "profit_per_order_change",
  "orders_baseline",
  "orders_current",
  "units_baseline",
  "units_current",
  "national_share_baseline",
  "national_share_current",
  "projected_savings_per_order",
  "projected_shipping_savings_per_order",
  "projected_packaging_savings_per_order",
  "projected_returns_savings_per_order",
  "projected_period_savings",
  "eligible_orders",
  "excluded_orders",
  "box_cost_from",
  "box_cost_to",
  "target_min_savings_per_order",
  "target_min_settled_orders",
  "target_share_percent",
];

/** Builds the grounded evidence pack. Every figure is computed here, the model only phrases it. */
export function buildEvidence(engine: Engine): EvidencePack {
  const { analysis: a, forecast: f, cur, ds } = engine;
  const r = (n: number) => round2(n);

  const drivers = a.drivers.filter((d) => d.delta < 0).slice(0, 3);
  const quotable = new Set([...QUOTABLE_FIGURES, ...drivers.map((d) => `driver_${d.key}`)]);
  const figures: AllowedFigure[] = coreFigures(engine)
    .filter((x) => quotable.has(x.key))
    .map(({ key, label, value, unit }) => ({ key, label, value, unit }));

  // Source orders: one representative replayed order per zone, the returned order with the biggest
  // saving, damaged returns from the current period, and excluded multi-unit orders.
  const bySaving = [...f.rows].sort((x, y) => y.saving - x.saving || x.orderId.localeCompare(y.orderId));
  const perZone = ["national", "regional", "local"]
    .map((z) => bySaving.find((x) => x.zone === z && x.status === "delivered"))
    .filter((x) => x !== undefined);
  const returnedReplay = bySaving.find((x) => x.status !== "delivered");
  const topSavers = [...perZone, ...(returnedReplay ? [returnedReplay] : [])].map((x) => ({
    orderId: x.orderId,
    why: `${x.zone}, ${x.status}, billed ${x.billedBeforeKg} kg → ${x.billedAfterKg} kg in ${f.toBox.boxCode}, saves ₹${r(x.saving)}`,
  }));
  const damaged = cur.lines
    .filter((l) => l.settlement.returnCondition === "damaged" && l.order.qty === 1 && l.order.orderId !== returnedReplay?.orderId) // named once is enough
    .slice(0, 3)
    .map((l) => ({ orderId: l.order.orderId, why: `${l.order.zone}, returned damaged, returns cost ₹${r(l.amounts.returns)}` }));
  const excluded = f.excluded.slice(0, 2).map((x) => ({ orderId: x.orderId, why: `excluded: ${x.reason}` }));

  return {
    seller: { name: ds.seller.name, city: ds.seller.city },
    sku: { sku: ds.sku.sku, title: ds.sku.title },
    periods: {
      baseline: { label: a.baseline.label, settledOrders: a.baseline.settledOrders, units: a.baseline.units, profitPerOrder: r(a.baseline.profitPerOrder) },
      current: { label: a.current.label, settledOrders: a.current.settledOrders, units: a.current.units, profitPerOrder: r(a.current.profitPerOrder) },
    },
    drivers: drivers.map((d) => ({ label: d.label, deltaPerOrder: r(d.delta) })),
    forecast: {
      fromBox: f.fromBox.boxCode,
      toBox: f.toBox.boxCode,
      eligibleOrders: f.eligibleOrders,
      excludedOrders: f.excluded.length,
      savingsPerOrder: {
        shipping: r(f.savingsPerOrder.shipping),
        packaging: r(f.savingsPerOrder.packaging),
        returns: r(f.savingsPerOrder.returns),
        total: r(f.savingsPerOrder.total),
      },
      periodSavings: r(f.periodSavings),
      assumptions: f.assumptions,
    },
    trialDesign: `For two weeks, ship every second single-unit order in ${f.toBox.boxCode} and keep the others in ${f.fromBox.boxCode}, going by the order in which they come in. Then compare the two groups over the same dates. Orders with ${f.toBox.maxUnits === 1 ? "two or more units" : `more than ${f.toBox.maxUnits} units`} stay in ${f.fromBox.boxCode} and are left out.`,
    target: { minSavingsPerOrder: f.target.minSavingsPerOrder, minSettledOrders: f.target.minSettledOrders, description: f.target.description },
    sourceOrders: [...topSavers, ...damaged, ...excluded],
    allowedFigures: figures,
  };
}
