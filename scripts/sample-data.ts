// Makes made-up orders and payments for a sample shop. Exact counts are shuffled with a seeded generator, so the same
// input always gives the same files. Used by generate-fixtures.ts (the mug shop) and generate-shops.ts (the others).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toCsv } from "../packages/core/src/csv";
import { round2 } from "../packages/core/src/dataset";
import { shippingCost, shippingRate } from "../packages/core/src/shipping";
import type { Box, Order, RateRow, SettlementRow, Zone } from "../packages/core/src/types";

export const DIVISOR = 5000;
export const COMMISSION_RATE = 0.12;
export const FIXED_FEE = 15;
export const SETTLEMENT_LAG_DAYS = 12;

/** What is sold, and how it's packed. */
export interface Product {
  sku: string;
  listPrice: number;
  unitWeightKg: number;
  boxes: Box[];
  rates: RateRow[];
  /** The box for orders of two. */
  bigBox: string;
}

export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: T[], rnd: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export function repeat<T>(pairs: [T, number][]): T[] {
  return pairs.flatMap(([v, n]) => Array.from({ length: n }, () => v));
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type ReturnKind = "none" | "restockable" | "damaged";

export interface Spec {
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

export interface Draft {
  order: Order;
  ret: ReturnKind;
  weightDispute: boolean;
}

export function draftOrders(product: Product, spec: Spec): Draft[] {
  const boxBy = Object.fromEntries(product.boxes.map((b) => [b.boxCode, b])) as Record<string, Box>;
  const rnd = mulberry32(spec.seed);
  const make = (qty: number, zones: [Zone, number][], box: string) =>
    shuffle(repeat(zones), rnd).map((zone) => {
      const noise = Math.round((rnd() - 0.5) * 2) / 100; // ±0.01 kg
      const dead = round2(product.unitWeightKg * qty + boxBy[box]!.tareKg + noise);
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
  const g2 = make(2, spec.zonesQty2, product.bigBox);
  const r2 = shuffle(repeat(spec.returnsQty2), rnd);
  g2.forEach((d, i) => (d.ret = r2[i] ?? "none"));

  const all = [...g1, ...g2].sort((a, b) => a.day - b.day || a.zone.localeCompare(b.zone) || a.qty - b.qty);
  return all.map((d, i) => ({
    order: {
      orderId: `${spec.prefix}-${String(i + 1).padStart(3, "0")}`,
      orderDate: addDays(spec.from, d.day),
      sku: product.sku,
      qty: d.qty,
      listPrice: product.listPrice,
      sellingPrice: spec.price,
      zone: d.zone,
      boxCode: d.box,
      deadWeightKg: d.dead,
    },
    ret: d.ret,
    weightDispute: false,
  }));
}

export function settle(product: Product, d: Draft): SettlementRow {
  const o = d.order;
  const box = product.boxes.find((b) => b.boxCode === o.boxCode)!;
  const ship = shippingCost(product.rates, o.zone, o.deadWeightKg, box, DIVISOR);
  const shippingFee = d.weightDispute ? shippingRate(product.rates, o.zone, ship.billedKg + 0.5) : ship.rate;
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

export function writePeriod(out: string, name: string, product: Product, drafts: Draft[], settledFilter: (s: SettlementRow) => boolean = () => true) {
  const orders = drafts.map((d) => d.order);
  const settlements = drafts.map((d) => settle(product, d)).filter(settledFilter);
  writeFileSync(join(out, `orders_${name}.csv`), withHeader(toCsv(orders, ORDER_COLS), ORDER_HEAD));
  writeFileSync(join(out, `settlement_${name}.csv`), withHeader(toCsv(settlements, SETTLE_COLS), SETTLE_HEAD));
  return { orders: orders.length, settlements: settlements.length };
}

/** The boxes, the delivery rates and the file that ties everything together. */
export function writeShop(out: string, product: Product, manifest: object) {
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "boxes.csv"),
    withHeader(
      toCsv(product.boxes, ["boxCode", "description", "lengthCm", "widthCm", "heightCm", "costInr", "tareKg", "maxUnits"]),
      "box_code,description,length_cm,width_cm,height_cm,cost_inr,tare_kg,max_units",
    ),
  );
  writeFileSync(join(out, "shipping_rates.csv"), withHeader(toCsv(product.rates, ["zone", "maxKg", "rateInr"]), "zone,max_kg,rate_inr"));
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}
