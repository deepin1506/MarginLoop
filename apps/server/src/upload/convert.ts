// Turns confirmed columns into MarginLoop's own CSV files, in memory. The existing validation and math then
// run on them unchanged. Nothing is dropped or repaired without telling the seller.

import { DataError, toCsv, type Dataset } from "@marginloop/core";
import { z } from "zod";
import type { ReadFile } from "../engine";
import { HttpError } from "../http-error";
import { cellText, dateOrder, readAmount, readDate } from "./cells";
import {
  CONDITION_VALUES, FIELD_KEYS, FIELDS, fieldLabel, STATUS_VALUES, VALUE_FIELDS, ZONE_VALUES,
  type FieldKey, type Mapping, type ValueField,
} from "./fields";
import { guessValue } from "./guess";
import type { Cell, Tab } from "./read-sheet";

export interface NamedTab {
  fileName: string;
  tab: Tab;
}

const positive = z.number().finite().positive();
export const MappingSchema = z.object(
  Object.fromEntries(FIELD_KEYS.map((k) => [k, z.string().nullable()])) as Record<FieldKey, z.ZodNullable<z.ZodString>>,
);
const valueMap = z.record(z.string(), z.string());
export const ConfirmSchema = z.object({
  mapping: MappingSchema,
  values: z.object({ zone: valueMap, status: valueMap, return_condition: valueMap, box_code: valueMap }),
  sku: z.string().max(200).nullable(),
  weightUnit: z.enum(["kg", "g"]),
  answers: z.object({
    unitCost: z.number().finite().nonnegative().max(1_000_000),
    listPrice: positive.max(1_000_000).optional(),
    boxCode: z.string().optional(),
    /** Packed weight in kg for each quantity. */
    weights: z.record(z.string(), positive.max(100)).optional(),
    returnCondition: z.enum(["restockable", "damaged"]).optional(),
  }),
});
export type Confirmed = z.infer<typeof ConfirmSchema>;

export interface Told {
  label: string;
  value: string;
}

export interface Converted {
  read: ReadFile;
  told: Told[]; // what the seller typed or chose
  notes: string[]; // how the sheet was read
  /** Rewrites the loader's errors so they point at the seller's own rows. */
  explain: (err: DataError) => HttpError;
}

const MAX_ISSUES = 25;
const ONLY_PRODUCT = "All rows";
const AMOUNTS = ["sale_amount", "commission", "fixed_fee", "shipping_fee", "reverse_shipping_fee", "refund_amount"] as const;
const FEES = ["commission", "fixed_fee", "shipping_fee", "reverse_shipping_fee", "refund_amount"] as const;
const BLANK_FEE = /^(-|–|—|na|n\/a|nil)?$/i;

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function fail(message: string, issues: string[]): never {
  const more = issues.length - MAX_ISSUES;
  throw new HttpError(422, message, more > 0 ? [...issues.slice(0, MAX_ISSUES), `…and ${more.toLocaleString("en-IN")} more like these`] : issues);
}

/** Checks the mapping points at real columns, and returns a cell reader for a tab. */
function columnReader(tabs: NamedTab[], mapping: Mapping) {
  const issues: string[] = [];
  for (const f of FIELDS) {
    const column = mapping[f.key];
    if (!column) {
      if (f.ifMissing === "required") {
        issues.push(f.key === "zone" ? "MarginLoop needs a delivery zone column. Shipping costs depend on it, so it can't be guessed." : `Choose the column for "${f.label}".`);
      }
      continue;
    }
    for (const t of tabs) if (!t.tab.columns.includes(column)) issues.push(`${t.fileName} has no column called "${column}" (chosen for "${f.label}").`);
  }
  if (issues.length) fail("Some columns still need attention.", [...new Set(issues)]);
  return (tab: Tab) => {
    const at = Object.fromEntries(FIELD_KEYS.map((k) => [k, mapping[k] ? tab.columns.indexOf(mapping[k]) : -1])) as Record<FieldKey, number>;
    return (cells: Cell[], key: FieldKey): Cell => (at[key] < 0 ? null : (cells[at[key]] ?? null));
  };
}

const allCells = (tabs: NamedTab[], reader: ReturnType<typeof columnReader>, key: FieldKey) =>
  tabs.flatMap((t) => {
    const get = reader(t.tab);
    return t.tab.rows.map((r) => get(r.cells, key));
  });

const tally = (cells: Cell[]) => {
  const counts = new Map<string, number>();
  for (const c of cells) {
    const v = cellText(c);
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
};

export interface Inspection {
  skus: { value: string; count: number }[];
  values: Record<ValueField, { value: string; count: number; guess: string | null }[]>;
  quantities: string[]; // for the chosen product
  weightUnit: "kg" | "g";
}

/** What the confirm screen has to ask about, given the chosen columns. */
export function inspect(tabs: NamedTab[], mapping: Mapping, sku: string | null, boxCodes: string[]): Inspection {
  const present = Object.fromEntries(
    FIELD_KEYS.map((k) => [k, mapping[k] && tabs.every((t) => t.tab.columns.includes(mapping[k]!)) ? mapping[k] : null]),
  ) as Mapping;
  const at = (tab: Tab, k: FieldKey) => (present[k] ? tab.columns.indexOf(present[k]) : -1);
  const cells = (k: FieldKey, onlySku = false) =>
    tabs.flatMap(({ tab }) => {
      const i = at(tab, k);
      const s = at(tab, "sku");
      if (i < 0) return [];
      return tab.rows.filter((r) => !onlySku || !sku || s < 0 || cellText(r.cells[s] ?? null) === sku).map((r) => r.cells[i] ?? null);
    });
  const weights = cells("dead_weight_kg").map(readAmount).filter((n) => n !== null);
  return {
    skus: tally(cells("sku")).slice(0, 200),
    values: Object.fromEntries(
      VALUE_FIELDS.map((f) => [f, tally(cells(f, true)).slice(0, 30).map((v) => ({ ...v, guess: guessValue(f, v.value, boxCodes) ?? null }))]),
    ) as Inspection["values"],
    quantities: tally(cells("qty", true)).map((q) => q.value).sort((a, b) => Number(a) - Number(b)).slice(0, 20),
    weightUnit: weights.some((w) => w > 40) ? "g" : "kg", // nobody ships a 40 kg parcel through these slabs
  };
}

interface Period {
  source: NamedTab;
  orders: Record<string, unknown>[];
  settlements: Record<string, unknown>[];
  orderRows: number[]; // sheet row of each order, so problems point at the seller's own sheet
  settlementRows: number[];
  from: string;
  to: string;
}

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const monthOf = (iso: string) => iso.slice(0, 7);

function periodInfo(p: Period, wholeMonths: boolean) {
  if (!wholeMonths) return { id: `${p.from}_${p.to}`, label: `${DAY.format(utc(p.from))} – ${DAY.format(utc(p.to))}`, from: p.from, to: p.to };
  const [y, m] = monthOf(p.from).split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { id: monthOf(p.from), label: MONTH.format(utc(p.from)).replace("Sept", "Sep"), from: `${monthOf(p.from)}-01`, to: last };
}

export function convert(tabs: [NamedTab, NamedTab], confirmed: Confirmed, base: { sellerId: string; read: ReadFile; ds: Dataset; today: string }): Converted {
  const { mapping, values, answers } = confirmed;
  const reader = columnReader(tabs, mapping);
  const boxCodes = base.ds.boxes.map((b) => b.boxCode);
  const told: Told[] = [];
  const notes: string[] = [];

  // Answers the sheet can't give.
  const missing: string[] = [];
  const need = (key: FieldKey, answered: unknown, question: string) => {
    if (!mapping[key] && (answered === undefined || answered === "")) missing.push(question);
  };
  need("list_price", answers.listPrice, "Enter the list price of one unit.");
  need("box_code", answers.boxCode, "Choose the box you ship in.");
  need("return_condition", answers.returnCondition, "Say whether you can usually resell returned items.");
  if (!mapping.box_code && answers.boxCode && !boxCodes.includes(answers.boxCode)) missing.push("Choose one of the listed boxes.");
  if (mapping.sku && !confirmed.sku) missing.push("Choose which product to look at.");
  if (missing.length) fail("A few answers are missing.", missing);

  const sku = mapping.sku ? confirmed.sku! : ONLY_PRODUCT;
  const inProduct = (c: Cell) => !mapping.sku || cellText(c) === sku;

  told.push({ label: "Cost of one unit", value: inr(answers.unitCost) });
  if (!mapping.sku) told.push({ label: "Product", value: "Every row is the same product" });
  if (!mapping.list_price) told.push({ label: "List price", value: `${inr(answers.listPrice!)} on every order` });
  if (!mapping.box_code) told.push({ label: "Box", value: `${answers.boxCode} on every order` });
  if (!mapping.return_condition) told.push({ label: "Returned items", value: answers.returnCondition === "restockable" ? "Usually fit to resell" : "Usually can't be resold" });
  for (const k of FEES) if (!mapping[k]) told.push({ label: fieldLabel(k), value: "Not in the sheet, so read as ₹0" });
  if (mapping.dead_weight_kg && confirmed.weightUnit === "g") notes.push("Packed weights were read as grams.");

  // Rules that need the whole column: day-first dates, and fees written as negatives.
  const orders: Record<"order_date" | "settlement_date", ReturnType<typeof dateOrder>> = {
    order_date: dateOrder(allCells(tabs, reader, "order_date")),
    settlement_date: dateOrder(allCells(tabs, reader, "settlement_date")),
  };
  for (const key of ["order_date", "settlement_date"] as const) {
    const o = orders[key];
    if (o.mixed) fail("The dates don't follow one pattern.", [`"${mapping[key]}" mixes day-first and month-first dates, so they can't be read safely.`]);
    if (o.numeric && !o.certain) notes.push(`"${mapping[key]}" dates were read day first, so 03/09/2026 means 3 Sep 2026.`);
    if (o.numeric && o.order === "month_first") notes.push(`"${mapping[key]}" dates were read month first, so 09/03/2026 means 3 Sep 2026.`);
  }
  const negative = new Set<FieldKey>();
  for (const k of FEES) {
    const nums = allCells(tabs, reader, k).map(readAmount).filter((n) => n !== null && n !== 0) as number[];
    if (nums.length && nums.every((n) => n < 0)) {
      negative.add(k);
      notes.push(`"${mapping[k]}" is written as negative amounts. They were read as deductions.`);
    }
  }

  const issues: string[] = [];
  let blankFees = 0;
  let otherProducts = 0;
  let leftOut = 0;
  let pending = 0;

  const periods = tabs.map((source): Period => {
    const get = reader(source.tab);
    const p: Period = { source, orders: [], settlements: [], orderRows: [], settlementRows: [], from: "", to: "" };
    for (const { row, cells } of source.tab.rows) {
      const where = `${source.fileName}, row ${row}`;
      const say = (problem: string) => void issues.push(`${where}: ${problem}`);
      const raw = (k: FieldKey) => get(cells, k);

      const idCell = raw("order_id");
      if (cellText(idCell) === "") {
        say("no order ID. If this is a total or a note, delete the row and upload again.");
        continue;
      }
      if (!inProduct(raw("sku"))) {
        otherProducts++;
        continue;
      }
      if (typeof idCell === "number" && !Number.isSafeInteger(idCell)) {
        say("the order ID is stored as a number that Excel has rounded. Export it again with order IDs as text.");
        continue;
      }
      const orderId = cellText(idCell);

      const translate = (k: ValueField, allowed: readonly string[]): string | null => {
        const v = cellText(raw(k));
        const chosen = Object.hasOwn(values[k], v) ? values[k][v]! : undefined;
        if (chosen !== undefined && allowed.includes(chosen)) return chosen;
        say(v ? `"${v}" in "${mapping[k]}" has no meaning chosen.` : `"${mapping[k]}" is empty.`);
        return null;
      };
      const amount = (k: FieldKey): number => {
        if (!mapping[k]) return 0;
        const c = raw(k);
        if ((FEES as readonly string[]).includes(k) && BLANK_FEE.test(cellText(c))) {
          blankFees++;
          return 0;
        }
        const n = readAmount(c);
        if (n === null) {
          say(c === null ? `"${mapping[k]}" is empty.` : `"${cellText(c)}" in "${mapping[k]}" isn't an amount.`);
          return 0;
        }
        return negative.has(k) ? Math.abs(n) : n;
      };
      const date = (k: "order_date" | "settlement_date"): string => {
        const c = raw(k);
        const d = readDate(c, orders[k].order);
        if (!d) say(c === null ? `"${mapping[k]}" is empty.` : `"${cellText(c)}" in "${mapping[k]}" isn't a date.`);
        return d ?? "";
      };

      const unsettled = (["status", "settlement_date", "net_settlement"] as const).every((k) => cellText(raw(k)) === "");
      const status = unsettled ? "pending" : translate("status", STATUS_VALUES);
      if (status === "leave_out") {
        leftOut++;
        continue;
      }
      const qty = readAmount(raw("qty"));
      if (qty === null || !Number.isInteger(qty) || qty < 1) say(`"${cellText(raw("qty"))}" in "${mapping.qty}" isn't a whole number of units.`);

      let weight = 0;
      if (mapping.dead_weight_kg) {
        const w = amount("dead_weight_kg") / (confirmed.weightUnit === "g" ? 1000 : 1);
        if (w <= 0) say(`"${mapping.dead_weight_kg}" must be more than 0.`);
        weight = Number(w.toFixed(4));
      } else if (qty !== null) {
        weight = answers.weights?.[String(qty)] ?? 0;
        if (!weight) say(`Enter the packed weight of a parcel with ${qty} unit${qty === 1 ? "" : "s"}.`);
      }

      const orderDate = date("order_date");
      p.orders.push({
        order_id: orderId,
        order_date: orderDate,
        sku,
        qty: qty ?? "",
        list_price: mapping.list_price ? amount("list_price") : answers.listPrice,
        selling_price: amount("selling_price"),
        zone: translate("zone", ZONE_VALUES),
        box_code: mapping.box_code ? translate("box_code", boxCodes) : answers.boxCode,
        dead_weight_kg: weight,
      });
      p.orderRows.push(row);
      if (orderDate) {
        if (!p.from || orderDate < p.from) p.from = orderDate;
        if (orderDate > p.to) p.to = orderDate;
      }

      if (status === "pending") {
        pending++;
        continue; // an order without a settlement line is exactly how MarginLoop marks a pending order
      }
      let condition = "";
      if (status === "returned") {
        condition = mapping.return_condition ? (translate("return_condition", CONDITION_VALUES) ?? "") : answers.returnCondition!;
        if (condition === "none") {
          say("this order was returned, but its return condition doesn't say whether it can be resold.");
          condition = "";
        }
      }
      p.settlements.push({
        order_id: orderId,
        settlement_date: date("settlement_date"),
        status,
        ...Object.fromEntries(AMOUNTS.map((k) => [k, amount(k)])),
        return_condition: condition,
        net_settlement: amount("net_settlement"),
      });
      p.settlementRows.push(row);
    }
    return p;
  });

  if (issues.length) fail("Some rows couldn't be read, so nothing was calculated.", [...new Set(issues)]);
  for (const p of periods) {
    if (!p.settlements.length) fail("There isn't enough to compare.", [`${p.source.fileName} has no settled orders for this product.`]);
  }

  // Oldest first, whichever way round they were uploaded.
  const [first, second] = [...periods].sort((a, b) => a.from.localeCompare(b.from)) as [Period, Period];
  const firstIds = new Set(first.orders.map((o) => o.order_id));
  const shared = second.orders.filter((o) => firstIds.has(o.order_id)).length;
  if (shared) fail("These two sheets overlap.", [`${shared} order${shared > 1 ? "s are" : " is"} in both sheets. Upload two different months.`]);
  if (first.to >= second.from) {
    fail("These two sheets overlap.", [`One covers ${DAY.format(utc(first.from))} – ${DAY.format(utc(first.to))} and the other ${DAY.format(utc(second.from))} – ${DAY.format(utc(second.to))}.`]);
  }

  if (!mapping.dead_weight_kg) {
    const used = [...new Set(periods.flatMap((p) => p.orders.map((o) => String(o.qty))))].sort((a, b) => Number(a) - Number(b));
    told.push({ label: "Packed weight", value: used.map((q) => `${q} unit${q === "1" ? "" : "s"}: ${answers.weights![q]} kg`).join(", ") });
  }
  const n = (x: number, thing: string) => `${x.toLocaleString("en-IN")} ${thing}${x === 1 ? "" : "s"}`;
  if (otherProducts) notes.push(`${n(otherProducts, "row")} for other products left out.`);
  if (leftOut) notes.push(`${n(leftOut, "order")} left out because you marked their status that way, such as cancelled.`);
  if (pending) notes.push(`${n(pending, "order")} not settled yet. They're counted as pending and kept out of profit per order.`);
  if (blankFees) notes.push(`${n(blankFees, "empty fee cell")} read as ₹0. The net payout still adds up on every order.`);

  const wholeMonths = [first, second].every((p) => monthOf(p.from) === monthOf(p.to)) && monthOf(first.from) !== monthOf(second.from);
  const files: Record<string, string> = {
    "orders_1.csv": toCsv(first.orders, FIELD_KEYS.slice(0, 9) as never),
    "settlement_1.csv": toCsv(first.settlements, ["order_id", ...FIELD_KEYS.slice(9)] as never),
    "orders_2.csv": toCsv(second.orders, FIELD_KEYS.slice(0, 9) as never),
    "settlement_2.csv": toCsv(second.settlements, ["order_id", ...FIELD_KEYS.slice(9)] as never),
  };
  const { trialConfig } = base.ds;
  files["manifest.json"] = JSON.stringify({
    seller: { sellerId: base.sellerId, name: "Your sheet", city: "", synthetic: false, note: "Uploaded sheet. It isn't saved, and disappears when the server restarts." },
    sku: { sku, title: mapping.sku ? sku : "Your product", unitCostInr: answers.unitCost },
    volumetricDivisor: base.ds.volumetricDivisor,
    files: { boxes: "boxes.csv", rates: "shipping_rates.csv" },
    periods: {
      baseline: { ...periodInfo(first, wholeMonths), orders: "orders_1.csv", settlement: "settlement_1.csv" },
      current: { ...periodInfo(second, wholeMonths), orders: "orders_2.csv", settlement: "settlement_2.csv" },
    },
    trialConfig: { fromBox: trialConfig.fromBox, toBox: trialConfig.toBox, startDate: base.today, settlementAsOf: base.today },
  });

  const byFile: Record<string, [Period, number[]]> = {
    "orders_1.csv": [first, first.orderRows],
    "settlement_1.csv": [first, first.settlementRows],
    "orders_2.csv": [second, second.orderRows],
    "settlement_2.csv": [second, second.settlementRows],
  };

  return { told, notes, read: (f) => files[f] ?? base.read(f), explain: (err) => explain(err, byFile) };
}

function explain(err: DataError, byFile: Record<string, [Period, number[]]>): HttpError {
  const [name = ""] = err.file.split(" + ");
  const [period, rows] = byFile[name] ?? [];
  const file = period?.source.fileName ?? "Your sheet";
  const issues = err.issues.map((issue) => {
    const m = /^row (\d+): (.*)$/.exec(issue);
    const where = m && rows ? `${file}, row ${rows[Number(m[1]) - 2]}` : file;
    const text = m ? m[2]! : issue;
    const net = /^net_settlement (\S+) != computed (\S+) for (.+)$/.exec(text);
    if (net) {
      const gap = Math.abs(Number(net[1]) - Number(net[2]));
      return `${where}: order ${net[3]} was paid ${inr(Number(net[1]))}, but the sale minus the refund and fees gives ${inr(Number(net[2]))}. The ${inr(gap)} gap may be GST, TCS, TDS or another charge MarginLoop doesn't handle yet.`;
    }
    const sale = /^(\S+): sale_amount (\S+) != selling_price x qty (\S+)$/.exec(text);
    if (sale) return `${file}: order ${sale[1]} has a sale amount of ${inr(Number(sale[2]))}, but selling price × quantity is ${inr(Number(sale[3]))}.`;
    const dup = /^duplicate order_id (.+)$/.exec(text);
    if (dup) return `${file}: order ${dup[1]} appears more than once. MarginLoop needs one row per order.`;
    return `${where}: ${text}`;
  });
  const shown = issues.length > MAX_ISSUES ? [...issues.slice(0, MAX_ISSUES), `…and ${issues.length - MAX_ISSUES} more like these`] : issues;
  return new HttpError(422, "The sheet doesn't add up, so nothing was calculated.", shown);
}
