import { describe, expect, it } from "vitest";
import {
  analyzeMargin, compareGroups, DataError, forecastBoxChange, loadDataset, MIN_RETURNED_PER_GROUP, round2, verifyTrial, welchInterval,
  type PeriodInput, type SettlementRow,
} from "../src";
import { loadDemo, readFixture } from "./helpers";

const ds = loadDemo();
const fc = forecastBoxChange(ds, analyzeMargin(ds).cur);
const before = verifyTrial(ds, ds.trial!, fc);
const compare = (trial = ds.trial!, control = ds.control!) => compareGroups(ds, trial, control, fc, before);
const c = compare();
const part = (key: string, from = c) => from.parts.find((p) => p.key === key)!;

describe("5. trial against orders kept in the old box", () => {
  it("compares single-unit orders over the same dates, and leaves pending ones out", () => {
    expect([c.oldGroup, c.newGroup].map(({ boxCode, orders, settled, pending }) => ({ boxCode, orders, settled, pending }))).toEqual([
      { boxCode: "B-STD", orders: 96, settled: 58, pending: 38 },
      { boxCode: "B-SLIM", orders: 96, settled: 58, pending: 38 },
    ]);
    expect(c.notCompared).toHaveLength(before.notInTrial.length); // the multi-unit orders
    const bill = new Map(ds.control!.settlements.map((s) => [s.orderId, s.shippingFee]));
    const sum = [...bill.values()].reduce((a, x) => a + x, 0);
    expect(c.oldGroup.perOrder.shipping).toBeCloseTo(sum / 58, 9);
  });

  it("agrees with the before-and-after check on what the new box cost", () => {
    for (const k of ["shipping", "packaging", "returns"] as const) expect(c.newGroup.perOrder[k]).toBeCloseTo(before.observedPerOrder[k], 9);
  });

  it("calls shipping and packaging proven, and returns too early to tell", () => {
    expect(part("shipping_packaging").verdict).toBe("proven");
    expect(part("shipping_packaging").low).toBeGreaterThan(0);
    expect(part("returns").verdict).toBe("too_early");
    expect(part("total").verdict).toBe("too_early");
    expect(part("total").saving).toBeCloseTo(part("shipping_packaging").saving + part("returns").saving, 9);
    expect(c.findings.join(" ")).toContain("too early to say whether the new box cut returns");
  });

  it("says when chance gave the groups a different mix, and points to the result without that problem", () => {
    expect(c.oldGroup.nationalShare - c.newGroup.nationalShare).toBeGreaterThan(0.1);
    expect(c.findings.at(-1)).toContain(`₹${before.savingsExcludingReturns.toFixed(2)}`);
  });

  it("won't judge a small group", () => {
    const few = compare(ds.trial!, { ...ds.control!, settlements: ds.control!.settlements.slice(0, 10) });
    expect(few.parts.map((p) => p.verdict)).toEqual(["too_early", "too_early", "too_early"]);
    expect(few.findings).toHaveLength(1);
    const none = compare(ds.trial!, { ...ds.control!, settlements: [] });
    expect(none.parts.every((p) => p.verdict === "too_early" && p.oldBox === 0)).toBe(true);
  });

  /** Marks the first `n` delivered single-unit orders as damaged returns. */
  const damage = (p: PeriodInput, n: number): PeriodInput => {
    let left = n;
    const single = new Set(p.orders.filter((o) => o.qty === 1).map((o) => o.orderId));
    return {
      ...p,
      settlements: p.settlements.map((s): SettlementRow => {
        if (s.status === "returned" || !single.has(s.orderId) || left-- <= 0) return s;
        const row = { ...s, status: "returned" as const, returnCondition: "damaged" as const, commission: 0, refundAmount: s.saleAmount, reverseShippingFee: s.shippingFee };
        return { ...row, netSettlement: round2(-row.fixedFee - row.shippingFee - row.reverseShippingFee) };
      }),
    };
  };

  it("can prove a returns saving, or a loss, once enough orders came back", () => {
    const saved = compare(damage(ds.trial!, MIN_RETURNED_PER_GROUP - 5), damage(ds.control!, 30));
    expect(saved.newGroup.returned).toBe(MIN_RETURNED_PER_GROUP);
    expect(part("returns", saved).verdict).toBe("proven");
    const lost = compare(damage(ds.trial!, 40), damage(ds.control!, 3));
    expect(part("returns", lost).verdict).toBe("worse");
    // One return short of the minimum, the same big difference isn't called.
    expect(part("returns", compare(damage(ds.trial!, 4), damage(ds.control!, 30))).verdict).toBe("too_early");
  });

  it("gives a wider range when there's less data, and no false certainty with none", () => {
    const wide = (n: number) => {
      const xs = Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 500 : 0));
      const r = welchInterval(xs, xs);
      expect(r.diff).toBe(0);
      return r.high - r.low;
    };
    expect(wide(30)).toBeGreaterThan(wide(300));
    expect(welchInterval([1], [2, 3])).toMatchObject({ low: -Infinity, high: Infinity });
  });
});

describe("comparison group files", () => {
  const load = (edit: Record<string, (t: string) => string>) => () => loadDataset((f) => (edit[f] ?? ((t: string) => t))(readFixture(f)), { includeTrial: true });

  it("must not share an order with the trial, and must cover the same dates", () => {
    expect(load({ "orders_2026-12_control.csv": (t) => t.replaceAll("KGS-2612-105", "KGS-2612-001"), "settlement_2026-12_control.csv": (t) => t.replaceAll("KGS-2612-105", "KGS-2612-001") })).toThrow(/both groups/);
    const other = (t: string) => {
      const m = JSON.parse(t);
      m.periods.control.to = "2026-12-31";
      return JSON.stringify(m);
    };
    expect(load({ "manifest.json": other })).toThrow(DataError);
  });

  it("are optional", () => {
    const without = (t: string) => {
      const m = JSON.parse(t);
      delete m.periods.control;
      return JSON.stringify(m);
    };
    expect(load({ "manifest.json": without })().control).toBeUndefined();
  });
});
