// Generates the synthetic MarginLoop demo dataset in ./fixtures.
// Deterministic: exact counts per attribute are shuffled with a seeded PRNG, so the story is stable.
//
// Story (all synthetic): a Jaipur seller of one hand-painted mug ran a festive discount in October.
// Orders rose 120 → 190, but more orders went to the national zone in an oversized box (billed at
// the 1 kg slab) and long-haul breakage drove up damage returns. Profit per order fell sharply.
// In December the seller trials a smaller box with a molded pulp insert for single-unit orders.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toCsv } from "../packages/core/src/csv";
import { round2 } from "../packages/core/src/dataset";
import { shippingCost, shippingRate } from "../packages/core/src/shipping";
import type { Box, Order, RateRow, SettlementRow, Zone } from "../packages/core/src/types";

const OUT = join(import.meta.dirname, "..", "fixtures");
const DIVISOR = 5000;
const LIST_PRICE = 499;
const COMMISSION_RATE = 0.12;
const FIXED_FEE = 15;
const UNIT_WEIGHT = 0.38;
const SETTLEMENT_LAG_DAYS = 12;

const boxes: Box[] = [
  { boxCode: "B-STD", description: "5-ply carton 20×16×14 cm with bubble wrap", lengthCm: 20, widthCm: 16, heightCm: 14, costInr: 22, tareKg: 0.06, maxUnits: 2 },
  { boxCode: "B-SLIM", description: "3-ply carton 13×11×12 cm with molded pulp insert", lengthCm: 13, widthCm: 11, heightCm: 12, costInr: 17, tareKg: 0.04, maxUnits: 1 },
];
const boxBy = Object.fromEntries(boxes.map((b) => [b.boxCode, b])) as Record<string, Box>;

// Sample forward/reverse shipping rate table (INR per shipment). Illustrative, not an official rate card.
const rates: RateRow[] = [
  { zone: "local", maxKg: 0.5, rateInr: 42 }, { zone: "local", maxKg: 1, rateInr: 60 }, { zone: "local", maxKg: 1.5, rateInr: 78 },
  { zone: "regional", maxKg: 0.5, rateInr: 55 }, { zone: "regional", maxKg: 1, rateInr: 79 }, { zone: "regional", maxKg: 1.5, rateInr: 103 },
  { zone: "national", maxKg: 0.5, rateInr: 70 }, { zone: "national", maxKg: 1, rateInr: 106 }, { zone: "national", maxKg: 1.5, rateInr: 142 },
];

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

function repeat<T>(pairs: [T, number][]): T[] {
  return pairs.flatMap(([v, n]) => Array.from({ length: n }, () => v));
}

function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

type ReturnKind = "none" | "restockable" | "damaged";

interface Spec {
  prefix: string;
  from: string;
  days: number;
  price: number;
  zonesQty1: [Zone, number][];
  zonesQty2: [Zone, number][];
  returnsQty1: [ReturnKind, number][]; // assigned among qty-1 orders
  returnsQty2: [ReturnKind, number][];
  qty1Box: string;
  seed: number;
  damagedNationalShare?: number;
}

interface Draft {
  order: Order;
  ret: ReturnKind;
  weightDispute: boolean;
}

function draftOrders(spec: Spec): Draft[] {
  const rnd = mulberry32(spec.seed);
  const make = (qty: number, zones: [Zone, number][], box: string) =>
    shuffle(repeat(zones), rnd).map((zone) => {
      const noise = Math.round((rnd() - 0.5) * 2) / 100; // ±0.01 kg
      const dead = round2(UNIT_WEIGHT * qty + boxBy[box]!.tareKg + noise);
      return { qty, zone, box, dead, ret: "none" as ReturnKind, day: Math.floor(rnd() * spec.days) };
    });
  // Returns are assigned from an exact-count list so totals stay fixed.
  const g1 = make(1, spec.zonesQty1, spec.qty1Box);
  // Breakage skews to long-haul shipments: damaged returns land on national orders first.
  const damaged = spec.returnsQty1.find(([k]) => k === "damaged")?.[1] ?? 0;
  const restock = spec.returnsQty1.find(([k]) => k === "restockable")?.[1] ?? 0;
  const national = shuffle(g1.filter((d) => d.zone === "national"), rnd);
  const nationalDamaged = Math.min(national.length, Math.round(damaged * (spec.damagedNationalShare ?? 0)));
  national.slice(0, nationalDamaged).forEach((d) => (d.ret = "damaged"));
  const rest = shuffle(g1.filter((d) => d.ret === "none"), rnd);
  rest.slice(0, damaged - nationalDamaged).forEach((d) => (d.ret = "damaged"));
  rest.slice(damaged - nationalDamaged, damaged - nationalDamaged + restock).forEach((d) => (d.ret = "restockable"));
  const g2 = make(2, spec.zonesQty2, "B-STD");
  const r2 = shuffle(repeat(spec.returnsQty2), rnd);
  g2.forEach((d, i) => (d.ret = r2[i] ?? "none"));

  const all = [...g1, ...g2].sort((a, b) => a.day - b.day || a.zone.localeCompare(b.zone) || a.qty - b.qty);
  return all.map((d, i) => ({
    order: {
      orderId: `${spec.prefix}-${String(i + 1).padStart(3, "0")}`,
      orderDate: addDays(spec.from, d.day),
      sku: "KGS-MUG-350",
      qty: d.qty,
      listPrice: LIST_PRICE,
      sellingPrice: spec.price,
      zone: d.zone,
      boxCode: d.box,
      deadWeightKg: d.dead,
    },
    ret: d.ret,
    weightDispute: false,
  }));
}

function settle(d: Draft): SettlementRow {
  const o = d.order;
  const box = boxBy[o.boxCode]!;
  const ship = shippingCost(rates, o.zone, o.deadWeightKg, box, DIVISOR);
  const shippingFee = d.weightDispute ? shippingRate(rates, o.zone, ship.billedKg + 0.5) : ship.rate;
  const sale = round2(o.sellingPrice * o.qty);
  const returned = d.ret !== "none";
  const commission = returned ? 0 : round2(sale * COMMISSION_RATE);
  const reverse = returned ? ship.rate : 0;
  const refund = returned ? sale : 0;
  return {
    orderId: o.orderId,
    // Payouts are released once the return window closes, for delivered and returned orders alike.
    // A shared lag keeps the settled cohort unbiased: returns can't lag behind deliveries.
    settlementDate: addDays(o.orderDate, SETTLEMENT_LAG_DAYS),
    status: returned ? "returned" : "delivered",
    saleAmount: sale,
    commission,
    fixedFee: FIXED_FEE,
    shippingFee,
    reverseShippingFee: reverse,
    refundAmount: refund,
    returnCondition: returned ? (d.ret as "restockable" | "damaged") : "",
    netSettlement: round2(sale - refund - commission - FIXED_FEE - shippingFee - reverse),
  };
}

const ORDER_COLS: (keyof Order)[] = ["orderId", "orderDate", "sku", "qty", "listPrice", "sellingPrice", "zone", "boxCode", "deadWeightKg"];
const ORDER_HEAD = "order_id,order_date,sku,qty,list_price,selling_price,zone,box_code,dead_weight_kg";
const SETTLE_COLS: (keyof SettlementRow)[] = [
  "orderId", "settlementDate", "status", "saleAmount", "commission", "fixedFee", "shippingFee", "reverseShippingFee", "refundAmount", "returnCondition", "netSettlement",
];
const SETTLE_HEAD =
  "order_id,settlement_date,status,sale_amount,commission,fixed_fee,shipping_fee,reverse_shipping_fee,refund_amount,return_condition,net_settlement";

function withHeader(csv: string, header: string) {
  return header + "\n" + csv.split("\n").slice(1).join("\n");
}

function writePeriod(name: string, drafts: Draft[], settledFilter: (s: SettlementRow) => boolean = () => true) {
  const orders = drafts.map((d) => d.order);
  const settlements = drafts.map(settle).filter(settledFilter);
  writeFileSync(join(OUT, `orders_${name}.csv`), withHeader(toCsv(orders, ORDER_COLS), ORDER_HEAD));
  writeFileSync(join(OUT, `settlement_${name}.csv`), withHeader(toCsv(settlements, SETTLE_COLS), SETTLE_HEAD));
  return { orders: orders.length, settlements: settlements.length };
}

mkdirSync(OUT, { recursive: true });

// P1 — September 2026: 120 orders at ₹459.
const p1 = draftOrders({
  prefix: "KGS-2609", from: "2026-09-01", days: 30, price: 459, qty1Box: "B-STD", seed: 9, damagedNationalShare: 0.5,
  zonesQty1: [["local", 39], ["regional", 43], ["national", 26]],
  zonesQty2: [["local", 3], ["regional", 5], ["national", 4]],
  returnsQty1: [["restockable", 5], ["damaged", 4]],
  returnsQty2: [["damaged", 1]],
});

// P2 — October 2026 festive sale: 190 orders at ₹429; national share jumps, breakage returns climb.
const p2 = draftOrders({
  prefix: "KGS-2610", from: "2026-10-01", days: 31, price: 429, qty1Box: "B-STD", seed: 10, damagedNationalShare: 0.8,
  zonesQty1: [["local", 34], ["regional", 51], ["national", 86]],
  zonesQty2: [["local", 4], ["regional", 6], ["national", 9]],
  returnsQty1: [["restockable", 8], ["damaged", 15]],
  returnsQty2: [["damaged", 2]],
});

// Trial — 1–14 December 2026: single-unit orders ship in B-SLIM. Settlement as of 20 Dec.
const trialFrom = "2026-12-01";
const asOf = "2026-12-20";
const trial = draftOrders({
  prefix: "KGS-2612", from: trialFrom, days: 14, price: 429, qty1Box: "B-SLIM", seed: 12,
  zonesQty1: [["local", 19], ["regional", 29], ["national", 48]],
  zonesQty2: [["local", 2], ["regional", 2], ["national", 4]],
  returnsQty1: [],
  returnsQty2: [],
});
// Return outcomes are only known for orders already settled, so assign them among those.
{
  const isSettled = (d: Draft) => addDays(d.order.orderDate, SETTLEMENT_LAG_DAYS) <= asOf;
  const rnd = mulberry32(1212);
  const pick = shuffle(trial.filter((d) => d.order.qty === 1 && isSettled(d)), rnd);
  pick.slice(0, 3).forEach((d) => (d.ret = "restockable"));
  pick.slice(3, 5).forEach((d) => (d.ret = "damaged"));
  // Three delivered slim-box orders billed one slab higher (marketplace weight dispute).
  const delivered = shuffle(trial.filter((d) => d.order.qty === 1 && d.ret === "none" && isSettled(d)), rnd);
  delivered.slice(0, 3).forEach((d) => (d.weightDispute = true));
}

// Comparison group: during the trial, every second single-unit order stayed in the old box. So there is one old-box
// order for each trial order, on the same date, drawn from the same zone mix.
// Its return rate was set before any result was computed: the September + October average for single-unit orders,
// 32 returns in 279 orders, 19 of them damaged. No billing disputes, as in those months.
// IDs carry on from the trial's, so the trial files stay as they were.
const control: Draft[] = (() => {
  const rnd = mulberry32(13);
  const partners = trial.filter((d) => d.order.qty === 1);
  const zones = shuffle(repeat<Zone>([["local", 19], ["regional", 29], ["national", 48]]), rnd);
  const drafts = partners.map((p, i): Draft => ({
    order: {
      ...p.order,
      orderId: `KGS-2612-${String(trial.length + i + 1).padStart(3, "0")}`,
      zone: zones[i]!,
      boxCode: "B-STD",
      deadWeightKg: round2(UNIT_WEIGHT + boxBy["B-STD"]!.tareKg + Math.round((rnd() - 0.5) * 2) / 100),
    },
    ret: "none",
    weightDispute: false,
  }));
  const settled = shuffle(drafts.filter((d) => addDays(d.order.orderDate, SETTLEMENT_LAG_DAYS) <= asOf), rnd);
  const returned = Math.round((settled.length * 32) / 279);
  const damaged = Math.round((returned * 19) / 32);
  settled.slice(0, returned).forEach((d, i) => (d.ret = i < damaged ? "damaged" : "restockable"));
  return drafts;
})();

const stats = {
  p1: writePeriod("2026-09", p1),
  p2: writePeriod("2026-10", p2),
  trial: writePeriod("2026-12_trial", trial, (s) => s.settlementDate <= asOf),
  control: writePeriod("2026-12_control", control, (s) => s.settlementDate <= asOf),
};

writeFileSync(
  join(OUT, "boxes.csv"),
  withHeader(
    toCsv(boxes, ["boxCode", "description", "lengthCm", "widthCm", "heightCm", "costInr", "tareKg", "maxUnits"]),
    "box_code,description,length_cm,width_cm,height_cm,cost_inr,tare_kg,max_units",
  ),
);
writeFileSync(join(OUT, "shipping_rates.csv"), withHeader(toCsv(rates, ["zone", "maxKg", "rateInr"]), "zone,max_kg,rate_inr"));

const manifest = {
  seller: {
    sellerId: "seller-kgs-001",
    name: "Kalaa Ghar Studio",
    city: "Jaipur, Rajasthan",
    synthetic: true,
    note: "Synthetic demo seller. All orders, fees and rates are generated for illustration.",
  },
  sku: { sku: "KGS-MUG-350", title: "Hand-painted ceramic mug, 350 ml", unitCostInr: 150 },
  volumetricDivisor: DIVISOR,
  files: { boxes: "boxes.csv", rates: "shipping_rates.csv" },
  periods: {
    baseline: { id: "2026-09", label: "Sep 2026", from: "2026-09-01", to: "2026-09-30", orders: "orders_2026-09.csv", settlement: "settlement_2026-09.csv" },
    current: { id: "2026-10", label: "Oct 2026", from: "2026-10-01", to: "2026-10-31", orders: "orders_2026-10.csv", settlement: "settlement_2026-10.csv" },
    trial: { id: "2026-12-trial", label: "Dec 1–14 2026 trial", from: trialFrom, to: "2026-12-14", orders: "orders_2026-12_trial.csv", settlement: "settlement_2026-12_trial.csv" },
    control: { id: "2026-12-control", label: "Dec 1–14 2026, old box", from: trialFrom, to: "2026-12-14", orders: "orders_2026-12_control.csv", settlement: "settlement_2026-12_control.csv" },
  },
  trialConfig: { fromBox: "B-STD", toBox: "B-SLIM", startDate: trialFrom, settlementAsOf: asOf },
};
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log("Fixtures written to", OUT, stats);
