// Generates the synthetic MarginLoop demo dataset in ./fixtures.
// Deterministic: exact counts per attribute are shuffled with a seeded PRNG, so the story is stable.
//
// Story (all synthetic): a Jaipur seller of one hand-painted mug ran a festive discount in October.
// Orders rose 120 → 190, but more orders went to the national zone in an oversized box (billed at
// the 1 kg slab) and long-haul breakage drove up damage returns. Profit per order fell sharply.
// In December the seller trials a smaller box with a molded pulp insert for single-unit orders.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { round2 } from "../packages/core/src/dataset";
import type { Box, RateRow, SettlementRow, Zone } from "../packages/core/src/types";
import { addDays, DIVISOR, draftOrders, mulberry32, repeat, SETTLEMENT_LAG_DAYS, shuffle, writePeriod, writeShop, type Draft, type Product, type Spec } from "./sample-data";

const OUT = join(import.meta.dirname, "..", "fixtures");
const UNIT_WEIGHT = 0.38;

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

const mug: Product = { sku: "KGS-MUG-350", listPrice: 499, unitWeightKg: UNIT_WEIGHT, boxes, rates, bigBox: "B-STD" };
const make = (spec: Spec) => draftOrders(mug, spec);
const write = (name: string, drafts: Draft[], settled?: (s: SettlementRow) => boolean) => writePeriod(OUT, name, mug, drafts, settled);

mkdirSync(OUT, { recursive: true });

// P1 — September 2026: 120 orders at ₹459.
const p1 = make({
  prefix: "KGS-2609", from: "2026-09-01", days: 30, price: 459, qty1Box: "B-STD", seed: 9, damagedNationalShare: 0.5,
  zonesQty1: [["local", 39], ["regional", 43], ["national", 26]],
  zonesQty2: [["local", 3], ["regional", 5], ["national", 4]],
  returnsQty1: [["restockable", 5], ["damaged", 4]],
  returnsQty2: [["damaged", 1]],
});

// P2 — October 2026 festive sale: 190 orders at ₹429; national share jumps, breakage returns climb.
const p2 = make({
  prefix: "KGS-2610", from: "2026-10-01", days: 31, price: 429, qty1Box: "B-STD", seed: 10, damagedNationalShare: 0.8,
  zonesQty1: [["local", 34], ["regional", 51], ["national", 86]],
  zonesQty2: [["local", 4], ["regional", 6], ["national", 9]],
  returnsQty1: [["restockable", 8], ["damaged", 15]],
  returnsQty2: [["damaged", 2]],
});

// Trial — 1–14 December 2026: single-unit orders ship in B-SLIM. Settlement as of 20 Dec.
const trialFrom = "2026-12-01";
const asOf = "2026-12-20";
const trial = make({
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
  p1: write("2026-09", p1),
  p2: write("2026-10", p2),
  trial: write("2026-12_trial", trial, (s) => s.settlementDate <= asOf),
  control: write("2026-12_control", control, (s) => s.settlementDate <= asOf),
};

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
writeShop(OUT, mug, manifest);

console.log("Fixtures written to", OUT, stats);
