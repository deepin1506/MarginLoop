// Generates the other sample shops in ./fixtures/shops, one folder each. Everything in them is made up.
// Each shop has a different problem and a different ending, so every path through the app can be tried:
//
//   glass  Too many items come back broken, and the smaller box breaks more. The goal is not reached.
//   linen  The discount is too big. The box is already small enough, so there is no plan to suggest.
//   spice  Parcels go further and cost more. The test has just begun, so most payments are missing.
//   toys   A good month: profit went up. The smaller box saves a little more.
//
// Run: npm run fixtures:shops

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { round2 } from "../packages/core/src/dataset";
import type { Box, RateRow, Zone } from "../packages/core/src/types";
import { addDays, DIVISOR, draftOrders, mulberry32, repeat, SETTLEMENT_LAG_DAYS, shuffle, writePeriod, writeShop, type Draft, type Product, type ReturnKind, type Spec } from "./sample-data";

const OUT = join(import.meta.dirname, "..", "fixtures", "shops");
const TRIAL_FROM = "2026-12-01";

// Sample forward and reverse delivery rates per parcel, up to 3 kg. Illustrative, not an official rate card.
const rates: RateRow[] = (["local", "regional", "national"] as const).flatMap((zone, z) =>
  [0.5, 1, 1.5, 2, 2.5, 3].map((maxKg, i) => ({ zone, maxKg, rateInr: [42, 55, 70][z]! + i * [18, 24, 36][z]! })),
);

type Mix = [local: number, regional: number, national: number];
const zones = ([l, r, n]: Mix): [Zone, number][] => [["local", l], ["regional", r], ["national", n]];

interface Month {
  price: number;
  single: Mix;
  double: Mix;
  /** Single orders that came back, by what state they were in. */
  back: { good: number; broken: number };
  /** Share of the broken ones that had gone far away. */
  far?: number;
}
interface Shop {
  id: string;
  seller: { name: string; city: string };
  code: string;
  title: string;
  unitCostInr: number;
  listPrice: number;
  unitWeightKg: number;
  boxes: [Box, Box]; // the one in use, then the smaller one
  before: Month;
  after: Month;
  /** What happened in the two weeks of the test, among orders that were already paid. */
  trial: { single: Mix; double: Mix; back: { good: number; broken: number }; overcharged: number; asOf: string; oldBox?: { good: number; broken: number } };
  seed: number;
}

const box = (boxCode: string, description: string, [lengthCm, widthCm, heightCm]: [number, number, number], costInr: number, tareKg: number, maxUnits: number): Box => ({
  boxCode, description: `${description} ${lengthCm}×${widthCm}×${heightCm} cm`, lengthCm, widthCm, heightCm, costInr, tareKg, maxUnits,
});

const SHOPS: Shop[] = [
  {
    id: "glass",
    seller: { name: "Diya Glass Works", city: "Firozabad, Uttar Pradesh" },
    code: "DGW", title: "Hand-blown glass lantern", unitCostInr: 260, listPrice: 799, unitWeightKg: 0.7,
    boxes: [box("B-LARGE", "Double-wall carton with foam", [26, 22, 21], 34, 0.18, 2), box("B-SNUG", "Single-wall carton with paper fill", [20, 17, 20], 24, 0.1, 1)],
    before: { price: 699, single: [34, 40, 26], double: [3, 4, 3], back: { good: 4, broken: 3 }, far: 0.7 },
    after: { price: 689, single: [32, 44, 44], double: [3, 5, 4], back: { good: 5, broken: 17 }, far: 0.8 },
    trial: { single: [20, 30, 30], double: [2, 2, 3], back: { good: 2, broken: 11 }, overcharged: 2, asOf: "2026-12-20", oldBox: { good: 2, broken: 6 } },
    seed: 41,
  },
  {
    id: "linen",
    seller: { name: "Panipat Home Linen", city: "Panipat, Haryana" },
    code: "PHL", title: "Cotton cushion covers, set of 2", unitCostInr: 170, listPrice: 599, unitWeightKg: 0.26,
    boxes: [box("B-FLAT", "Paper mailer", [28, 22, 3.5], 9, 0.03, 2), box("B-MINI", "Paper mailer", [26, 20, 3.5], 8.5, 0.03, 1)],
    before: { price: 529, single: [40, 46, 30], double: [6, 8, 6], back: { good: 7, broken: 0 } },
    after: { price: 419, single: [66, 74, 48], double: [12, 14, 10], back: { good: 12, broken: 1 } },
    trial: { single: [0, 0, 0], double: [0, 0, 0], back: { good: 0, broken: 0 }, overcharged: 0, asOf: "2026-12-20" }, // nothing was tried
    seed: 52,
  },
  {
    id: "spice",
    seller: { name: "Malabar Spice Box", city: "Kochi, Kerala" },
    code: "MSB", title: "Spice gift box, 12 jars", unitCostInr: 310, listPrice: 899, unitWeightKg: 1.1,
    boxes: [box("B-GIFT", "Rigid carton with paper shreds", [32, 24, 15], 30, 0.2, 2), box("B-TRIM", "Rigid carton with card dividers", [24, 18, 12], 26, 0.14, 1)],
    before: { price: 799, single: [52, 36, 14], double: [4, 3, 1], back: { good: 4, broken: 1 } },
    after: { price: 789, single: [24, 42, 78], double: [2, 4, 5], back: { good: 6, broken: 2 }, far: 0.5 },
    trial: { single: [14, 24, 44], double: [1, 2, 3], back: { good: 1, broken: 0 }, overcharged: 1, asOf: "2026-12-15" }, // only the first days are paid
    seed: 63,
  },
  {
    id: "toys",
    seller: { name: "Channapatna Toy House", city: "Channapatna, Karnataka" },
    code: "CTH", title: "Wooden toy train", unitCostInr: 210, listPrice: 699, unitWeightKg: 0.42,
    boxes: [box("B-TOY", "3-ply carton with bubble wrap", [24, 14, 14], 20, 0.07, 2), box("B-FIT", "3-ply carton with card insert", [20, 12, 10], 17, 0.05, 1)],
    before: { price: 599, single: [24, 38, 46], double: [2, 3, 4], back: { good: 9, broken: 6 }, far: 0.6 },
    after: { price: 609, single: [62, 48, 30], double: [5, 4, 3], back: { good: 6, broken: 2 } },
    trial: { single: [36, 28, 20], double: [3, 2, 2], back: { good: 2, broken: 1 }, overcharged: 0, asOf: "2026-12-20", oldBox: { good: 2, broken: 1 } },
    seed: 74,
  },
];

for (const shop of SHOPS) {
  const out = join(OUT, shop.id);
  mkdirSync(out, { recursive: true });
  const [now, small] = shop.boxes;
  const sku = `${shop.code}-${shop.id.toUpperCase()}`;
  const product: Product = { sku, listPrice: shop.listPrice, unitWeightKg: shop.unitWeightKg, boxes: shop.boxes, rates, bigBox: now.boxCode };

  const month = (m: Month, code: string, from: string, days: number, seed: number): Draft[] =>
    draftOrders(product, {
      prefix: `${shop.code}-${code}`, from, days, price: m.price, qty1Box: now.boxCode, seed, damagedNationalShare: m.far,
      zonesQty1: zones(m.single), zonesQty2: zones(m.double),
      returnsQty1: [["restockable", m.back.good], ["damaged", m.back.broken]], returnsQty2: [],
    } satisfies Spec);
  const isPaid = (d: Draft) => addDays(d.order.orderDate, SETTLEMENT_LAG_DAYS) <= shop.trial.asOf;
  const comeBack = (among: Draft[], back: { good: number; broken: number }) =>
    among.slice(0, back.good + back.broken).forEach((d, i) => (d.ret = (i < back.good ? "restockable" : "damaged") as ReturnKind));

  const trial = draftOrders(product, {
    prefix: `${shop.code}-2612`, from: TRIAL_FROM, days: 14, price: shop.after.price, qty1Box: small.boxCode, seed: shop.seed + 2,
    zonesQty1: zones(shop.trial.single), zonesQty2: zones(shop.trial.double), returnsQty1: [], returnsQty2: [],
  });
  // How an order ended is only known once it's paid.
  const rnd = mulberry32(shop.seed + 3);
  const single = trial.filter((d) => d.order.qty === 1);
  comeBack(shuffle(single.filter(isPaid), rnd), shop.trial.back);
  shuffle(single.filter((d) => isPaid(d) && d.ret === "none"), rnd).slice(0, shop.trial.overcharged).forEach((d) => (d.weightDispute = true));

  // Every second single order stayed in the old box: one for each test order, on the same day, from the same mix of places.
  let control: Draft[] | undefined;
  if (shop.trial.oldBox) {
    const where = shuffle(repeat(zones(shop.trial.single)), rnd);
    control = single.map((p, i) => ({
      order: {
        ...p.order,
        orderId: `${shop.code}-2612-${String(trial.length + i + 1).padStart(3, "0")}`,
        zone: where[i]!,
        boxCode: now.boxCode,
        deadWeightKg: round2(shop.unitWeightKg + now.tareKg + Math.round((rnd() - 0.5) * 2) / 100),
      },
      ret: "none",
      weightDispute: false,
    }));
    comeBack(shuffle(control.filter(isPaid), rnd), shop.trial.oldBox);
  }

  const paid = (s: { settlementDate: string }) => s.settlementDate <= shop.trial.asOf;
  const counts = {
    before: writePeriod(out, "2026-09", product, month(shop.before, "2609", "2026-09-01", 30, shop.seed)),
    after: writePeriod(out, "2026-10", product, month(shop.after, "2610", "2026-10-01", 31, shop.seed + 1)),
    trial: writePeriod(out, "2026-12_trial", product, trial, paid),
    control: control && writePeriod(out, "2026-12_control", product, control, paid),
  };
  const files = (name: string) => ({ orders: `orders_${name}.csv`, settlement: `settlement_${name}.csv` });
  writeShop(out, product, {
    seller: { sellerId: `seller-${shop.id}-001`, ...shop.seller, synthetic: true, note: "Synthetic demo seller. All orders, fees and rates are generated for illustration." },
    sku: { sku, title: shop.title, unitCostInr: shop.unitCostInr },
    volumetricDivisor: DIVISOR,
    files: { boxes: "boxes.csv", rates: "shipping_rates.csv" },
    periods: {
      baseline: { id: "2026-09", label: "Sep 2026", from: "2026-09-01", to: "2026-09-30", ...files("2026-09") },
      current: { id: "2026-10", label: "Oct 2026", from: "2026-10-01", to: "2026-10-31", ...files("2026-10") },
      trial: { id: "2026-12-trial", label: "Dec 1–14 2026 trial", from: TRIAL_FROM, to: "2026-12-14", ...files("2026-12_trial") },
      ...(control && { control: { id: "2026-12-control", label: "Dec 1–14 2026, old box", from: TRIAL_FROM, to: "2026-12-14", ...files("2026-12_control") } }),
    },
    trialConfig: { fromBox: now.boxCode, toBox: small.boxCode, startDate: TRIAL_FROM, settlementAsOf: shop.trial.asOf },
  });
  console.log(shop.id, JSON.stringify(counts));
}
