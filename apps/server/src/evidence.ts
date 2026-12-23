import { round2 } from "@marginloop/core";
import type { AllowedFigure, EvidencePack } from "./drafter/types";
import type { Engine } from "./engine";

/** Builds the grounded evidence pack. Every figure is computed here, the model only phrases it. */
export function buildEvidence(engine: Engine): EvidencePack {
  const { analysis: a, forecast: f, cur, ds } = engine;
  const r = (n: number) => round2(n);

  const drivers = a.drivers.filter((d) => d.delta < 0).slice(0, 3);
  const nationalShare = (lines: typeof cur.lines) =>
    r((100 * lines.filter((l) => l.order.zone === "national").length) / Math.max(lines.length, 1));

  const figures: AllowedFigure[] = [
    { key: "profit_per_order_baseline", label: `Profit per order, ${a.baseline.label}`, value: r(a.baseline.profitPerOrder), unit: "inr" },
    { key: "profit_per_order_current", label: `Profit per order, ${a.current.label}`, value: r(a.current.profitPerOrder), unit: "inr" },
    { key: "profit_per_order_change", label: "Change in profit per order", value: r(a.current.profitPerOrder - a.baseline.profitPerOrder), unit: "inr" },
    { key: "orders_baseline", label: `Settled orders, ${a.baseline.label}`, value: a.baseline.settledOrders, unit: "count" },
    { key: "orders_current", label: `Settled orders, ${a.current.label}`, value: a.current.settledOrders, unit: "count" },
    { key: "units_baseline", label: `Units, ${a.baseline.label}`, value: a.baseline.units, unit: "count" },
    { key: "units_current", label: `Units, ${a.current.label}`, value: a.current.units, unit: "count" },
    { key: "national_share_baseline", label: `National-zone share of orders, ${a.baseline.label}`, value: nationalShare(engine.base.lines), unit: "percent" },
    { key: "national_share_current", label: `National-zone share of orders, ${a.current.label}`, value: nationalShare(cur.lines), unit: "percent" },
    ...drivers.map((d) => ({ key: `driver_${d.key}`, label: `${d.label}: change in profit per order`, value: r(d.delta), unit: "inr" as const })),
    { key: "projected_savings_per_order", label: "Projected savings per eligible order", value: r(f.savingsPerOrder.total), unit: "inr" },
    { key: "projected_shipping_savings_per_order", label: "Projected forward shipping savings per order", value: r(f.savingsPerOrder.shipping), unit: "inr" },
    { key: "projected_packaging_savings_per_order", label: "Projected packaging savings per order", value: r(f.savingsPerOrder.packaging), unit: "inr" },
    { key: "projected_returns_savings_per_order", label: "Projected reverse-shipping savings per order", value: r(f.savingsPerOrder.returns), unit: "inr" },
    { key: "projected_period_savings", label: `Projected savings on ${a.current.label} eligible orders`, value: r(f.periodSavings), unit: "inr" },
    { key: "eligible_orders", label: "Eligible single-unit orders replayed", value: f.eligibleOrders, unit: "count" },
    { key: "excluded_orders", label: "Multi-unit orders excluded", value: f.excluded.length, unit: "count" },
    { key: "box_cost_from", label: `${f.fromBox.boxCode} packaging cost`, value: f.fromBox.costInr, unit: "inr" },
    { key: "box_cost_to", label: `${f.toBox.boxCode} packaging cost`, value: f.toBox.costInr, unit: "inr" },
    { key: "target_min_savings_per_order", label: "Success target: minimum savings per settled order", value: f.target.minSavingsPerOrder, unit: "inr" },
    { key: "target_min_settled_orders", label: "Success target: minimum settled trial orders", value: f.target.minSettledOrders, unit: "count" },
    { key: "target_share_percent", label: "Target as a share of projected savings", value: Math.round(f.target.shareOfProjected * 100), unit: "percent" },
  ];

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
    .filter((l) => l.settlement.returnCondition === "damaged" && l.order.qty === 1)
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
    target: { minSavingsPerOrder: f.target.minSavingsPerOrder, minSettledOrders: f.target.minSettledOrders, description: f.target.description },
    sourceOrders: [...topSavers, ...damaged, ...excluded],
    allowedFigures: figures,
  };
}
