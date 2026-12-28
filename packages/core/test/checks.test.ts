import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeMargin,
  CHECKED_ZONES,
  checkOrders,
  fisherOneSidedP,
  loadDataset,
  logFactorial,
  MAX_RETURN_JUMP_P,
  MIN_ZONE_PAID_ORDERS,
  MIN_ZONE_RETURNS_NOW,
  parseCsv,
  PAYOUT_TOLERANCE_INR,
  RETURN_JUMP_ALPHA,
  round2,
  summarizePeriod,
  ZONES,
  type Box,
  type Dataset,
  type Order,
  type PeriodInput,
  type RateRow,
  type SettlementRow,
  type Zone,
} from "../src";
import { FIXTURES } from "./helpers";

const SAMPLE_SHOPS: readonly [string, string][] = [
  ["demo", FIXTURES],
  ["glass", join(FIXTURES, "shops", "glass")],
  ["linen", join(FIXTURES, "shops", "linen")],
  ["spice", join(FIXTURES, "shops", "spice")],
  ["toys", join(FIXTURES, "shops", "toys")],
];

/** Works out zone counts, return costs and payout flags directly from the raw CSV rows, without checkOrders. */
function fromRawCsv(dir: string) {
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  const manifest = JSON.parse(read("manifest.json")) as {
    sku: { unitCostInr: number };
    volumetricDivisor: number;
    files: { boxes: string; rates: string };
    periods: {
      baseline: { orders: string; settlement: string };
      current: { orders: string; settlement: string };
    };
  };
  const boxes = new Map(
    parseCsv(read(manifest.files.boxes)).map((b) => [
      b.box_code!,
      {
        lengthCm: Number(b.length_cm),
        widthCm: Number(b.width_cm),
        heightCm: Number(b.height_cm),
      },
    ]),
  );
  const rates = parseCsv(manifest.files.rates ? read(manifest.files.rates) : "").map((r) => ({
    zone: r.zone as Zone,
    maxKg: Number(r.max_kg),
    rateInr: Number(r.rate_inr),
  }));

  const readPeriod = (pf: { orders: string; settlement: string }) => {
    const orders = new Map(parseCsv(read(pf.orders)).map((o) => [o.order_id!, o]));
    const settlements = parseCsv(read(pf.settlement));
    const zones = Object.fromEntries(
      ZONES.map((z) => [z, { paidOrders: 0, returned: 0, damaged: 0, returnsCost: 0, returnedOrders: [] as { id: string; cost: number }[] }]),
    ) as Record<Zone, { paidOrders: number; returned: number; damaged: number; returnsCost: number; returnedOrders: { id: string; cost: number }[] }>;
    const payouts: { orderId: string; code: string; amount: number }[] = [];

    for (const s of settlements) {
      const o = orders.get(s.order_id!)!;
      const zone = o.zone as Zone;
      const qty = Number(o.qty);
      const refund = Number(s.refund_amount);
      const revShip = Number(s.reverse_shipping_fee);
      const sale = Number(s.sale_amount);
      const ship = Number(s.shipping_fee);
      const z = zones[zone];
      z.paidOrders++;
      if (s.status === "returned") {
        z.returned++;
        if (s.return_condition === "damaged") z.damaged++;
        const recovered = s.return_condition === "restockable" ? manifest.sku.unitCostInr * qty : 0;
        const cost = refund + revShip - recovered;
        z.returnsCost += cost;
        z.returnedOrders.push({ id: s.order_id!, cost });
      }
      if (s.status === "delivered" && refund > 0) {
        payouts.push({ orderId: s.order_id!, code: "refund_on_delivered", amount: round2(refund) });
      } else if (s.status === "returned" && refund - sale > 0.01) {
        payouts.push({ orderId: s.order_id!, code: "refund_above_sale", amount: round2(refund - sale) });
      }
      const box = boxes.get(o.box_code!)!;
      const volKg = (box.lengthCm * box.widthCm * box.heightCm) / manifest.volumetricDivisor;
      const billedKg = Math.ceil(Math.max(Number(o.dead_weight_kg), volKg) / 0.5 - 1e-9) * 0.5;
      const expectedRate = rates
        .filter((r) => r.zone === zone)
        .sort((a, b) => a.maxKg - b.maxKg)
        .find((r) => billedKg <= r.maxKg + 1e-9)!.rateInr;
      if (ship - expectedRate > 0.01) {
        payouts.push({ orderId: s.order_id!, code: "delivery_overcharged", amount: round2(ship - expectedRate) });
      }
    }
    return { zones, payouts };
  };

  return {
    before: readPeriod(manifest.periods.baseline),
    now: readPeriod(manifest.periods.current),
  };
}

const BOX: Box = {
  boxCode: "B-1",
  description: "Test box",
  lengthCm: 20,
  widthCm: 15,
  heightCm: 10, // volumetric = 3000 / 5000 = 0.6 kg -> 1.0 kg slab
  costInr: 12,
  tareKg: 0.1,
  maxUnits: 4,
};

const RATES: RateRow[] = [
  { zone: "local", maxKg: 0.5, rateInr: 40 },
  { zone: "local", maxKg: 1.0, rateInr: 55 },
  { zone: "regional", maxKg: 1.0, rateInr: 75 },
  { zone: "national", maxKg: 1.0, rateInr: 110 },
];

function makeOrder(id: string, zone: Zone = "national"): Order {
  return {
    orderId: id,
    orderDate: "2026-10-10",
    sku: "SKU-1",
    qty: 1,
    listPrice: 500,
    sellingPrice: 400,
    zone,
    boxCode: "B-1",
    deadWeightKg: 0.4,
  };
}

function makeSettlement(
  id: string,
  overrides: Partial<Omit<SettlementRow, "orderId" | "netSettlement">> = {},
): SettlementRow {
  const base: Omit<SettlementRow, "netSettlement"> = {
    orderId: id,
    settlementDate: "2026-10-18",
    status: "delivered",
    saleAmount: 400,
    commission: 40,
    fixedFee: 10,
    shippingFee: 110,
    reverseShippingFee: 0,
    refundAmount: 0,
    returnCondition: "",
    ...overrides,
  };
  const netSettlement = round2(
    base.saleAmount - base.refundAmount - base.commission - base.fixedFee - base.shippingFee - base.reverseShippingFee,
  );
  return { ...base, netSettlement };
}

function makePeriod(id: string, pairs: [Order, SettlementRow][]): PeriodInput {
  return {
    id,
    label: id,
    from: "2026-10-01",
    to: "2026-10-31",
    orders: pairs.map(([o]) => o),
    settlements: pairs.map(([, s]) => s),
  };
}

function makeDataset(baseline: PeriodInput, current: PeriodInput, synthetic = true): Dataset {
  return {
    seller: { sellerId: "s1", name: "Test Seller", city: "Jaipur", synthetic, note: "" },
    sku: { sku: "SKU-1", title: "Test Item", unitCostInr: 150 },
    boxes: [BOX],
    rates: RATES,
    volumetricDivisor: 5000,
    baseline,
    current,
    trialConfig: { fromBox: "B-1", toBox: "B-1", startDate: "2026-11-01", settlementAsOf: "2026-11-15" },
  };
}

describe("order checks across the sample shops (verified against raw CSV rows)", () => {
  it("exports the rule limits as named constants", () => {
    expect(MIN_ZONE_PAID_ORDERS).toBe(20);
    expect(MIN_ZONE_RETURNS_NOW).toBe(5);
    expect(CHECKED_ZONES).toBe(3);
    expect(RETURN_JUMP_ALPHA).toBe(0.05);
    expect(MAX_RETURN_JUMP_P).toBeCloseTo(0.05 / 3, 12);
    expect(PAYOUT_TOLERANCE_INR).toBe(0.01);
  });

  it("flags glass national (2 of 29 to 15 of 48, all 15 damaged), no other return jumps, and no later-month payout flags", () => {
    for (const [name, dir] of SAMPLE_SHOPS) {
      const raw = fromRawCsv(dir);
      const ds = loadDataset((f) => readFileSync(join(dir, f), "utf8"));
      const { base, cur } = analyzeMargin(ds);
      const res = checkOrders(ds, base, cur);

      expect(res.ratesChecked, name).toBe(true);
      expect(res.returnsComparable, name).toBe(true);
      expect(raw.now.payouts, `${name} raw CSV payouts`).toEqual([]);
      expect(res.payouts, `${name} checkOrders payouts`).toEqual([]);

      for (const area of res.areas) {
        const rb = raw.before.zones[area.zone];
        const rn = raw.now.zones[area.zone];
        expect(area.before.paidOrders, `${name} ${area.zone} before paid`).toBe(rb.paidOrders);
        expect(area.before.returned, `${name} ${area.zone} before returned`).toBe(rb.returned);
        expect(area.before.damaged, `${name} ${area.zone} before damaged`).toBe(rb.damaged);
        expect(area.before.returnsCost, `${name} ${area.zone} before cost`).toBeCloseTo(rb.returnsCost, 9);
        expect(area.before.riskPerOrder, `${name} ${area.zone} before risk`).toBeCloseTo(rb.returnsCost / rb.paidOrders, 9);

        expect(area.now.paidOrders, `${name} ${area.zone} now paid`).toBe(rn.paidOrders);
        expect(area.now.returned, `${name} ${area.zone} now returned`).toBe(rn.returned);
        expect(area.now.damaged, `${name} ${area.zone} now damaged`).toBe(rn.damaged);
        expect(area.now.returnsCost, `${name} ${area.zone} now cost`).toBeCloseTo(rn.returnsCost, 9);
        expect(area.now.riskPerOrder, `${name} ${area.zone} now risk`).toBeCloseTo(rn.returnsCost / rn.paidOrders, 9);
      }

      if (name === "glass") {
        const natBefore = raw.before.zones.national;
        const natNow = raw.now.zones.national;
        expect([natBefore.returned, natBefore.paidOrders, natNow.returned, natNow.paidOrders, natNow.damaged]).toEqual([
          2, 29, 15, 48, 15,
        ]);
        expect(res.returnJumps).toHaveLength(1);
        const jump = res.returnJumps[0]!;
        const expectedExtraReturns = natNow.returned - natNow.paidOrders * (natBefore.returned / natBefore.paidOrders);
        const expectedExtraCost = expectedExtraReturns * (natNow.returnsCost / natNow.returned);
        const expectedIds = [...natNow.returnedOrders]
          .sort((a, b) => b.cost - a.cost || a.id.localeCompare(b.id))
          .map((x) => x.id);

        expect(jump.zone).toBe("national");
        expect([jump.beforeReturned, jump.beforePaid, jump.nowReturned, jump.nowPaid, jump.nowDamaged]).toEqual([
          2, 29, 15, 48, 15,
        ]);
        expect(jump.pValue).toBeLessThanOrEqual(MAX_RETURN_JUMP_P);
        expect(jump.extraReturns).toBeCloseTo(expectedExtraReturns, 9);
        expect(jump.extraCost).toBeCloseTo(expectedExtraCost, 9);
        expect(jump.orderIds).toEqual(expectedIds);
      } else {
        expect(res.returnJumps, `${name} returnJumps`).toEqual([]);
      }

      // Pure codes and numbers only: never prose sentences or buyer accusations.
      expect(JSON.stringify(res)).not.toMatch(/fraud|fake|cheating|suspicious/i);
    }
  });
});

describe("thresholds, payout codes, uploads and large Fisher counts", () => {
  const pair = (id: string, returned: boolean, zone: Zone = "national", revShip = 90): [Order, SettlementRow] => [
    makeOrder(id, zone),
    returned
      ? makeSettlement(id, {
          status: "returned",
          returnCondition: "damaged",
          commission: 0,
          refundAmount: 400,
          reverseShippingFee: revShip,
        })
      : makeSettlement(id),
  ];

  it("does not flag a return jump when either month has too few paid orders or too few returns", () => {
    const run = (beforePaid: number, beforeRet: number, nowPaid: number, nowRet: number) => {
      const p1 = makePeriod(
        "m1",
        Array.from({ length: beforePaid }, (_, i) => pair(`B-${i}`, i < beforeRet)),
      );
      const p2 = makePeriod(
        "m2",
        Array.from({ length: nowPaid }, (_, i) => pair(`N-${i}`, i < nowRet)),
      );
      const ds = makeDataset(p1, p2);
      return checkOrders(ds, summarizePeriod(ds.baseline, ds.sku, ds.boxes), summarizePeriod(ds.current, ds.sku, ds.boxes));
    };

    // 19 paid orders in baseline (< 20), even with 0 -> 15/30 jump
    expect(run(19, 0, 30, 15)).toMatchObject({ returnsComparable: false, returnJumps: [] });
    // 19 paid orders in later month (< 20), even with 0/40 -> 15/19 jump
    expect(run(40, 0, 19, 15)).toMatchObject({ returnsComparable: false, returnJumps: [] });
    // Different zones reach 20 in different months, but no single zone reaches 20 in BOTH months
    const splitBefore = makePeriod("m1", [
      ...Array.from({ length: 25 }, (_, i) => pair(`BL-${i}`, false, "local")),
      ...Array.from({ length: 19 }, (_, i) => pair(`BN-${i}`, false, "national")),
    ]);
    const splitNow = makePeriod("m2", [
      ...Array.from({ length: 19 }, (_, i) => pair(`NL-${i}`, false, "local")),
      ...Array.from({ length: 25 }, (_, i) => pair(`NN-${i}`, i < 10, "national")),
    ]);
    const splitDs = makeDataset(splitBefore, splitNow);
    expect(
      checkOrders(
        splitDs,
        summarizePeriod(splitDs.baseline, splitDs.sku, splitDs.boxes),
        summarizePeriod(splitDs.current, splitDs.sku, splitDs.boxes),
      ),
    ).toMatchObject({ returnsComparable: false, returnJumps: [] });
    // Only 4 returns in later month (< 5), even with 0/200 -> 4/20 jump
    expect(run(200, 0, 20, 4)).toMatchObject({ returnsComparable: true, returnJumps: [] });
    // High return count in both months, lower rate in later month
    expect(run(30, 15, 30, 10).returnJumps).toEqual([]);
    // Higher rate and >= 5 returns, but Fisher p > 0.05 / 3 (3/30 -> 7/30 has p ≈ 0.149)
    expect(run(30, 3, 30, 7).returnJumps).toEqual([]);
    // Meets every threshold and orders returned IDs costliest first
    const p1 = makePeriod("m1", Array.from({ length: 30 }, (_, i) => pair(`B-${i}`, i < 1)));
    const p2 = makePeriod("m2", [
      pair("N-LOW", true, "national", 20),
      pair("N-HIGH", true, "national", 180),
      ...Array.from({ length: 28 }, (_, i) => pair(`N-${i}`, i < 10, "national", 60)),
    ]);
    const ds = makeDataset(p1, p2);
    const flagged = checkOrders(ds, summarizePeriod(ds.baseline, ds.sku, ds.boxes), summarizePeriod(ds.current, ds.sku, ds.boxes));
    expect(flagged.returnJumps).toHaveLength(1);
    expect(flagged.returnJumps[0]!.orderIds[0]).toBe("N-HIGH");
    expect(flagged.returnJumps[0]!.orderIds.at(-1)).toBe("N-LOW");
    // Zones with zero orders in both months are omitted from areas
    expect(flagged.areas.map((a) => a.zone)).toEqual(["national"]);
  });

  it("detects each payout code without double-counting delivered refunds, allows refund + delivery flags on one order, and skips delivery_overcharged on uploads", () => {
    // Put anomalies in baseline too to prove only the later month is checked for payouts.
    const baseline = makePeriod("m1", [
      [makeOrder("OLD-1", "local"), makeSettlement("OLD-1", { shippingFee: 99, refundAmount: 50 })],
    ]);
    const current = makePeriod("m2", [
      // 1. Delivered order with refund ABOVE sale (450 > 400): raises ONLY refund_on_delivered, not refund_above_sale
      [makeOrder("ORD-DEL-OVER-SALE", "local"), makeSettlement("ORD-DEL-OVER-SALE", { shippingFee: 55, refundAmount: 450 })],
      // 2. Returned order with refund above sale (425.5 > 400 -> excess 25.5) AND delivery overcharge (95 > 75 -> excess 20)
      [
        makeOrder("ORD-BOTH", "regional"),
        makeSettlement("ORD-BOTH", {
          status: "returned",
          returnCondition: "restockable",
          shippingFee: 95,
          refundAmount: 425.5,
          reverseShippingFee: 60,
        }),
      ],
      // Within 0.01 tolerance for refund_above_sale -> not flagged
      [
        makeOrder("ORD-TOL-REF", "regional"),
        makeSettlement("ORD-TOL-REF", {
          status: "returned",
          returnCondition: "restockable",
          shippingFee: 75,
          refundAmount: 400.01,
          reverseShippingFee: 60,
        }),
      ],
      // 3. delivery_overcharged alone: national 1.0 kg slab rate is 110, billed 152 -> excess 42
      [makeOrder("ORD-OVER-SHIP", "national"), makeSettlement("ORD-OVER-SHIP", { shippingFee: 152 })],
      // Within 0.01 tolerance for delivery_overcharged -> not flagged
      [makeOrder("ORD-TOL-SHIP", "national"), makeSettlement("ORD-TOL-SHIP", { shippingFee: 110.01 })],
    ]);

    const syntheticDs = makeDataset(baseline, current, true);
    const baseSummary = summarizePeriod(syntheticDs.baseline, syntheticDs.sku, syntheticDs.boxes);
    const curSummary = summarizePeriod(syntheticDs.current, syntheticDs.sku, syntheticDs.boxes);
    const synChecks = checkOrders(syntheticDs, baseSummary, curSummary);

    expect(synChecks.ratesChecked).toBe(true);
    expect(synChecks.returnsComparable).toBe(false);
    expect(synChecks.payouts).toEqual([
      { orderId: "ORD-DEL-OVER-SALE", code: "refund_on_delivered", amount: 450 },
      { orderId: "ORD-OVER-SHIP", code: "delivery_overcharged", amount: 42 },
      { orderId: "ORD-BOTH", code: "refund_above_sale", amount: 25.5 },
      { orderId: "ORD-BOTH", code: "delivery_overcharged", amount: 20 },
    ]);
    // Delivered orders with refunds do not count as returned orders in area return risk
    expect(synChecks.areas.find((a) => a.zone === "local")!.now).toMatchObject({
      paidOrders: 1,
      returned: 0,
      returnsCost: 0,
    });

    // Same orders for an uploaded sheet (synthetic: false): skips delivery_overcharged
    const uploadDs = makeDataset(baseline, current, false);
    const upChecks = checkOrders(uploadDs, baseSummary, curSummary);
    expect(upChecks.ratesChecked).toBe(false);
    expect(upChecks.payouts).toEqual([
      { orderId: "ORD-DEL-OVER-SALE", code: "refund_on_delivered", amount: 450 },
      { orderId: "ORD-BOTH", code: "refund_above_sale", amount: 25.5 },
    ]);
  });

  it("handles large counts in Fisher exact test using log-factorials without overflow", () => {
    expect(logFactorial(20_000)).toBeGreaterThan(150_000);
    expect(Number.isFinite(logFactorial(100_000))).toBe(true);

    // 20,000 orders each month (max upload size): 5% -> 6.5% return rate is strongly significant
    const pJump = fisherOneSidedP(1_000, 20_000, 1_300, 20_000);
    expect(Number.isFinite(pJump)).toBe(true);
    expect(pJump).toBeGreaterThan(0);
    expect(pJump).toBeLessThan(1e-9);

    // Equal large rates: 2,500 / 50,000 vs 2,500 / 50,000 -> p just above 0.5, never NaN or Infinity
    const pSame = fisherOneSidedP(2_500, 50_000, 2_500, 50_000);
    expect(pSame).toBeGreaterThan(0.49);
    expect(pSame).toBeLessThan(0.52);
  });
});
