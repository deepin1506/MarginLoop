import { describe, expect, it } from "vitest";
import {
  analyzeMargin,
  COMPONENTS,
  DataError,
  forecastBoxChange,
  loadDataset,
  parseSettlements,
  sourceOrders,
  verifyTrial,
} from "../src";
import { loadDemo, readFixture } from "./helpers";

const ds = loadDemo();
const { analysis, base, cur } = analyzeMargin(ds);

describe("1. margin drop analysis", () => {
  it("shows unit sales rising while profit per order falls", () => {
    expect(analysis.current.units).toBeGreaterThan(analysis.baseline.units);
    expect(analysis.current.settledOrders).toBeGreaterThan(analysis.baseline.settledOrders);
    expect(analysis.current.profitPerOrder).toBeLessThan(analysis.baseline.profitPerOrder);
  });

  it("waterfall reconciles to the change in profit per order", () => {
    const wf = analysis.waterfall;
    const sumSteps = wf.steps.reduce((a, s) => a + s.delta, 0);
    expect(wf.start).toBeCloseTo(analysis.baseline.profitPerOrder, 9);
    expect(wf.end).toBeCloseTo(analysis.current.profitPerOrder, 9);
    expect(sumSteps).toBeCloseTo(analysis.current.profitPerOrder - analysis.baseline.profitPerOrder, 9);
    expect(Math.abs(wf.residual)).toBeLessThan(1e-9);
  });

  it("uses one denominator (settled orders) for every component within a period", () => {
    for (const p of [base, cur]) {
      expect(p.settledOrders).toBe(p.lines.length);
      for (const c of COMPONENTS) expect(p.perOrder[c.key] * p.settledOrders).toBeCloseTo(p.totals[c.key], 6);
      expect(p.profitPerOrder * p.settledOrders).toBeCloseTo(p.totalProfit, 6);
    }
  });

  it("matches the settlement file: Σ profit = Σ net settlement − packaging − COGS + recovered COGS", () => {
    for (const p of [base, cur]) {
      const viaSettlement = p.lines.reduce(
        (a, l) => a + l.settlement.netSettlement - l.amounts.packaging - l.amounts.cogs + l.recoveredCogs,
        0,
      );
      expect(p.totalProfit).toBeCloseTo(viaSettlement, 6);
    }
  });

  it("every zone/qty/status/box drill-down adds up to its component change", () => {
    for (const c of COMPONENTS) {
      for (const d of Object.values(analysis.breakdowns[c.key])) {
        expect(Math.abs(d.residual)).toBeLessThan(1e-9);
        const step = analysis.waterfall.steps.find((s) => s.key === c.key)!;
        expect(d.delta).toBeCloseTo(step.currentValue - step.baseValue, 9);
      }
    }
  });

  it("lets the seller trace a component back to source orders", () => {
    const rows = sourceOrders(base, cur, "returns");
    expect(rows).toHaveLength(base.settledOrders + cur.settledOrders);
    const total = rows.filter((r) => r.period === cur.id).reduce((a, r) => a + r.componentValue, 0);
    expect(total).toBeCloseTo(cur.totals.returns, 6);
  });
});

describe("2. smaller-box forecast", () => {
  const fc = forecastBoxChange(ds, cur);

  it("only replays single-unit orders shipped in the old box", () => {
    expect(fc.eligibleOrders + fc.excluded.length).toBe(cur.settledOrders);
    const byId = new Map(cur.lines.map((l) => [l.order.orderId, l]));
    for (const id of fc.eligibleOrderIds) expect(byId.get(id)!.order.qty).toBe(1);
    for (const e of fc.excluded) expect(byId.get(e.orderId)!.order.qty).toBeGreaterThan(1);
  });

  it("is calibrated: the rate table reproduces the observed old-box shipping fees", () => {
    expect(fc.calibration.matched).toBe(fc.calibration.checked);
  });

  it("projects positive savings that add up across components", () => {
    const s = fc.savingsPerOrder;
    expect(s.shipping).toBeGreaterThan(0);
    expect(s.packaging).toBe(fc.fromBox.costInr - fc.toBox.costInr);
    expect(s.total).toBeCloseTo(s.shipping + s.packaging + s.returns, 9);
    expect(fc.target.minSavingsPerOrder).toBeLessThanOrEqual(s.total);
    expect(fc.assumptions.length).toBeGreaterThanOrEqual(5);
  });
});

describe("4. trial verification", () => {
  const fc = forecastBoxChange(ds, cur);
  const v = verifyTrial(ds, ds.trial!, fc);

  it("keeps pending orders out of the settled comparison", () => {
    expect(v.pending.length).toBeGreaterThan(0);
    expect(v.settledOrders + v.pending.length).toBe(v.trialOrders);
    const settledIds = new Set(v.rows.map((r) => r.orderId));
    for (const p of v.pending) expect(settledIds.has(p.orderId)).toBe(false);
    // Observed per-order figures use the settled count as the only denominator.
    const shipSum = v.rows.reduce((a, r) => a + r.observed.shipping, 0);
    expect(v.observedPerOrder.shipping).toBeCloseTo(shipSum / v.settledOrders, 9);
  });

  it("is unaffected by adding more pending orders, however extreme", () => {
    const trial = ds.trial!;
    const extra = Array.from({ length: 50 }, (_, i) => ({
      ...trial.orders[0]!,
      orderId: `PENDING-${i}`,
      zone: "national" as const,
      deadWeightKg: 1.4,
    }));
    const v2 = verifyTrial(ds, { ...trial, orders: [...trial.orders, ...extra] }, fc);
    expect(v2.pending.length).toBe(v.pending.length + 50);
    expect(v2.settledOrders).toBe(v.settledOrders);
    expect(v2.observedPerOrder).toEqual(v.observedPerOrder);
    expect(v2.observedSavings).toEqual(v.observedSavings);
  });

  it("excludes multi-unit orders that stayed in the old box", () => {
    expect(v.notInTrial.length).toBeGreaterThan(0);
    for (const n of v.notInTrial) expect(n.reason).toMatch(/units do not fit/);
  });

  it("reports a verdict against the target and flags weight disputes", () => {
    expect(v.verdict).toBe("met");
    expect(v.observedSavings.total).toBeGreaterThanOrEqual(fc.target.minSavingsPerOrder);
    expect(v.metExcludingReturns).toBe(true);
    expect(v.exceptions).toHaveLength(3);
  });

  it("returns insufficient_data when too few orders have settled", () => {
    const trial = ds.trial!;
    const few = trial.settlements.slice(0, 5);
    const v3 = verifyTrial(ds, { ...trial, settlements: few }, fc);
    expect(v3.verdict).toBe("insufficient_data");
    expect(v3.settledOrders).toBe(5);
  });
});

describe("data validation", () => {
  it("rejects a settlement whose net amount does not add up", () => {
    const text = readFixture("settlement_2026-10.csv").replace(",302.52\n", ",999.00\n");
    expect(() => parseSettlements("settlement_2026-10.csv", text)).toThrow(DataError);
  });

  it("rejects duplicate order ids", () => {
    const lines = readFixture("orders_2026-09.csv").trim().split("\n");
    const dup = [...lines, lines[1]!].join("\n");
    expect(() =>
      loadDataset((f) => (f === "orders_2026-09.csv" ? dup : readFixture(f))),
    ).toThrow(/duplicate order_id/);
  });
});
