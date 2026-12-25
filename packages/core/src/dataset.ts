import { parseCsv } from "./csv";
import {
  ZONES,
  type Box,
  type Dataset,
  type Order,
  type PeriodInput,
  type RateRow,
  type ReturnCondition,
  type Seller,
  type SettlementRow,
  type Sku,
  type Zone,
} from "./types";

export class DataError extends Error {
  constructor(
    public file: string,
    public issues: string[],
  ) {
    super(`${file}: ${issues.length} issue(s)\n- ${issues.slice(0, 10).join("\n- ")}`);
    this.name = "DataError";
  }
}

export interface Manifest {
  seller: Seller;
  sku: Sku;
  volumetricDivisor: number;
  files: { boxes: string; rates: string };
  periods: {
    baseline: PeriodFiles;
    current: PeriodFiles;
    trial: PeriodFiles;
    control?: PeriodFiles; // orders kept in the old box during the trial
  };
  trialConfig: Dataset["trialConfig"];
}

interface PeriodFiles {
  id: string;
  label: string;
  from: string;
  to: string;
  orders: string;
  settlement: string;
}

type Reader = (fileName: string) => string;

class RowReader {
  issues: string[] = [];
  constructor(
    private rec: Record<string, string>,
    private line: number,
  ) {}
  str(key: string, required = true): string {
    const v = this.rec[key];
    if (v === undefined || (required && v === "")) {
      this.issues.push(`row ${this.line}: missing ${key}`);
      return "";
    }
    return v;
  }
  num(key: string, { min = 0 }: { min?: number } = {}): number {
    const raw = this.str(key);
    const n = Number(raw);
    if (raw === "" || !Number.isFinite(n)) {
      this.issues.push(`row ${this.line}: ${key}="${raw}" is not a number`);
      return 0;
    }
    if (n < min) this.issues.push(`row ${this.line}: ${key}=${n} is below ${min}`);
    return n;
  }
  date(key: string): string {
    const v = this.str(key);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) this.issues.push(`row ${this.line}: ${key}="${v}" is not YYYY-MM-DD`);
    return v;
  }
  oneOf<T extends string>(key: string, allowed: readonly T[], required = true): T {
    const v = this.str(key, required);
    if (!required && v === "") return v as T;
    if (!allowed.includes(v as T)) this.issues.push(`row ${this.line}: ${key}="${v}" not in [${allowed.join(", ")}]`);
    return v as T;
  }
}

function parseRows<T>(file: string, text: string, map: (r: RowReader) => T): T[] {
  const recs = parseCsv(text);
  const out: T[] = [];
  const issues: string[] = [];
  recs.forEach((rec, i) => {
    const rr = new RowReader(rec, i + 2); // header is line 1
    const v = map(rr);
    issues.push(...rr.issues);
    out.push(v);
  });
  if (issues.length) throw new DataError(file, issues);
  return out;
}

export function parseOrders(file: string, text: string): Order[] {
  const rows = parseRows(file, text, (r) => ({
    orderId: r.str("order_id"),
    orderDate: r.date("order_date"),
    sku: r.str("sku"),
    qty: r.num("qty", { min: 1 }),
    listPrice: r.num("list_price"),
    sellingPrice: r.num("selling_price"),
    zone: r.oneOf<Zone>("zone", ZONES),
    boxCode: r.str("box_code"),
    deadWeightKg: r.num("dead_weight_kg"),
  }));
  assertUnique(file, rows.map((o) => o.orderId));
  return rows;
}

export function parseSettlements(file: string, text: string): SettlementRow[] {
  const rows = parseRows(file, text, (r) => ({
    orderId: r.str("order_id"),
    settlementDate: r.date("settlement_date"),
    status: r.oneOf("status", ["delivered", "returned"] as const),
    saleAmount: r.num("sale_amount"),
    commission: r.num("commission"),
    fixedFee: r.num("fixed_fee"),
    shippingFee: r.num("shipping_fee"),
    reverseShippingFee: r.num("reverse_shipping_fee"),
    refundAmount: r.num("refund_amount"),
    returnCondition: r.oneOf<ReturnCondition>("return_condition", ["", "restockable", "damaged"], false),
    netSettlement: r.num("net_settlement", { min: -Infinity }),
  }));
  assertUnique(file, rows.map((s) => s.orderId));
  const issues: string[] = [];
  rows.forEach((s, i) => {
    const expected =
      s.saleAmount - s.refundAmount - s.commission - s.fixedFee - s.shippingFee - s.reverseShippingFee;
    if (Math.abs(expected - s.netSettlement) > 0.011) {
      issues.push(`row ${i + 2}: net_settlement ${s.netSettlement} != computed ${expected.toFixed(2)} for ${s.orderId}`);
    }
    if (s.status === "returned" && s.returnCondition === "") {
      issues.push(`row ${i + 2}: returned order ${s.orderId} has no return_condition`);
    }
  });
  if (issues.length) throw new DataError(file, issues);
  return rows;
}

export function parseBoxes(file: string, text: string): Box[] {
  return parseRows(file, text, (r) => ({
    boxCode: r.str("box_code"),
    description: r.str("description"),
    lengthCm: r.num("length_cm", { min: 1 }),
    widthCm: r.num("width_cm", { min: 1 }),
    heightCm: r.num("height_cm", { min: 1 }),
    costInr: r.num("cost_inr"),
    tareKg: r.num("tare_kg"),
    maxUnits: r.num("max_units", { min: 1 }),
  }));
}

export function parseRates(file: string, text: string): RateRow[] {
  return parseRows(file, text, (r) => ({
    zone: r.oneOf<Zone>("zone", ZONES),
    maxKg: r.num("max_kg", { min: 0.01 }),
    rateInr: r.num("rate_inr"),
  }));
}

function assertUnique(file: string, ids: string[]) {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const id of ids) (seen.has(id) ? dups : seen).add(id);
  if (dups.size) throw new DataError(file, [...dups].map((d) => `duplicate order_id ${d}`));
}

function loadPeriod(read: Reader, p: PeriodFiles, boxes: Box[], sku: Sku): PeriodInput {
  const orders = parseOrders(p.orders, read(p.orders));
  const settlements = parseSettlements(p.settlement, read(p.settlement));
  const issues: string[] = [];
  const orderIds = new Set(orders.map((o) => o.orderId));
  const boxCodes = new Set(boxes.map((b) => b.boxCode));
  for (const o of orders) {
    if (o.orderDate < p.from || o.orderDate > p.to) issues.push(`${o.orderId}: order_date ${o.orderDate} outside ${p.from}..${p.to}`);
    if (o.sku !== sku.sku) issues.push(`${o.orderId}: unexpected sku ${o.sku}`);
    if (!boxCodes.has(o.boxCode)) issues.push(`${o.orderId}: unknown box ${o.boxCode}`);
  }
  const byId = new Map(orders.map((o) => [o.orderId, o]));
  for (const s of settlements) {
    const o = byId.get(s.orderId);
    if (!orderIds.has(s.orderId) || !o) {
      issues.push(`settlement for unknown order ${s.orderId}`);
      continue;
    }
    const expectedSale = round2(o.sellingPrice * o.qty);
    if (Math.abs(expectedSale - s.saleAmount) > 0.011) {
      issues.push(`${s.orderId}: sale_amount ${s.saleAmount} != selling_price x qty ${expectedSale}`);
    }
  }
  if (issues.length) throw new DataError(`${p.orders} + ${p.settlement}`, issues);
  return { id: p.id, label: p.label, from: p.from, to: p.to, orders, settlements };
}

export function loadDataset(read: Reader, opts: { includeTrial?: boolean } = {}): Dataset {
  const manifest = JSON.parse(read("manifest.json")) as Manifest;
  const boxes = parseBoxes(manifest.files.boxes, read(manifest.files.boxes));
  const rates = parseRates(manifest.files.rates, read(manifest.files.rates));
  const ds: Dataset = {
    seller: manifest.seller,
    sku: manifest.sku,
    boxes,
    rates,
    volumetricDivisor: manifest.volumetricDivisor,
    baseline: loadPeriod(read, manifest.periods.baseline, boxes, manifest.sku),
    current: loadPeriod(read, manifest.periods.current, boxes, manifest.sku),
    trialConfig: manifest.trialConfig,
  };
  for (const code of [ds.trialConfig.fromBox, ds.trialConfig.toBox]) {
    if (!boxes.some((b) => b.boxCode === code)) throw new DataError("manifest.json", [`trial box ${code} not in boxes`]);
  }
  if (opts.includeTrial) {
    const { trial, control } = manifest.periods;
    ds.trial = loadPeriod(read, trial, boxes, manifest.sku);
    if (control) {
      ds.control = loadPeriod(read, control, boxes, manifest.sku);
      const issues: string[] = [];
      if (control.from !== trial.from || control.to !== trial.to) issues.push("the comparison group must cover the same dates as the trial");
      const inTrial = new Set(ds.trial.orders.map((o) => o.orderId));
      for (const o of ds.control.orders) if (inTrial.has(o.orderId)) issues.push(`${o.orderId} is in both groups`);
      if (issues.length) throw new DataError(control.orders, issues);
    }
  }
  return ds;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
