// Detailed questions the helper can answer: one order, which area costs most, which orders lost money, and totals.
// Everything is added up here from the settled orders. No AI is involved, and nothing is changed.

import { COMPONENTS, type ComponentKey, type OrderLine, type PeriodSummary } from "@marginloop/core";
import type { Engine } from "../engine";

export type Of = "profit" | ComponentKey;

export interface OrderFact {
  id: string;
  date: string;
  zone: string;
  qty: number;
  /** "waiting" when the marketplace hasn't paid for it yet. Then there are no amounts. */
  state: "delivered" | "restockable" | "damaged" | "waiting";
  profit: number | null;
  /** What an order earned on average that month. */
  usual: number;
  /** Its three biggest costs, largest first. */
  costs: { key: ComponentKey; amount: number }[];
}

export type Lookup =
  /** Averages for the later month, worst for the seller first. */
  | { kind: "split"; by: "area" | "size"; of: Of; month: string; groups: { name: string; orders: number; average: number }[] }
  | { kind: "total"; of: Of | "orders"; months: { label: string; orders: number; pieces: number; amount: number }[] }
  | { kind: "returned"; months: { label: string; orders: number; returned: number; damaged: number; cost: number }[] }
  | { kind: "worst"; month: string; orders: number; losing: number; lost: number; worst: OrderFact[] }
  | { kind: "order"; order: OrderFact | null; matches: string[]; months: string[] };

const SPLITS = { area: (l: OrderLine) => l.order.zone as string, size: (l: OrderLine) => (l.order.qty === 1 ? "one" : "more") };
const isOf = (x: string | undefined): x is Of => x === "profit" || COMPONENTS.some((c) => c.key === x);
const amountOf = (l: OrderLine, of: Of) => (of === "profit" ? l.profit : l.amounts[of]);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

const MAX_MATCHES = 4;
const words = (id: string) => (id.toLowerCase().match(/[a-z]+|\d+/g) ?? []).map((w) => (/^\d/.test(w) ? w.replace(/^0+(?=\d)/, "") : w));

/** People say "order 2610 2" for KGS-2610-002, so the end of the ID is enough when it fits only one order. */
function matching(ids: string[], asked: string): string[] {
  const want = words(asked);
  if (!want.length) return [];
  const joined = asked.toLowerCase().replace(/[^a-z\d]/g, "");
  const exact = ids.filter((id) => id.toLowerCase().replace(/[^a-z\d]/g, "") === joined);
  if (exact.length) return exact;
  return ids.filter((id) => {
    const has = words(id);
    return want.every((w, i) => has[has.length - want.length + i] === w) || (joined.length >= 4 && id.toLowerCase().replace(/[^a-z\d]/g, "").endsWith(joined));
  });
}

function factOf(l: OrderLine, usual: number): OrderFact {
  return {
    id: l.order.orderId,
    date: l.order.orderDate,
    zone: l.order.zone,
    qty: l.order.qty,
    state: l.settlement.status === "delivered" ? "delivered" : l.settlement.returnCondition === "damaged" ? "damaged" : "restockable",
    profit: l.profit,
    usual,
    costs: COMPONENTS.filter((c) => c.sign < 0 && l.amounts[c.key] > 0.005)
      .map((c) => ({ key: c.key, amount: l.amounts[c.key] }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 3),
  };
}

/** One order, or the few it could be. */
function order(engine: Engine, asked: string): Lookup {
  const { ds, base, cur } = engine;
  const months = [base.label, cur.label];
  const all = [...ds.baseline.orders, ...ds.current.orders];
  const ids = matching(all.map((o) => o.orderId), asked);
  if (ids.length !== 1) return { kind: "order", order: null, matches: ids.slice(-MAX_MATCHES), months };
  for (const p of [cur, base]) {
    const line = p.lines.find((l) => l.order.orderId === ids[0]);
    if (line) return { kind: "order", order: factOf(line, p.profitPerOrder), matches: [], months };
  }
  const o = all.find((x) => x.orderId === ids[0])!;
  return { kind: "order", order: { id: o.orderId, date: o.orderDate, zone: o.zone, qty: o.qty, state: "waiting", profit: null, usual: 0, costs: [] }, matches: [], months };
}

function split(cur: PeriodSummary, by: "area" | "size", of: Of): Lookup {
  const groups = new Map<string, OrderLine[]>();
  for (const l of cur.lines) groups.set(SPLITS[by](l), [...(groups.get(SPLITS[by](l)) ?? []), l]);
  const averages = [...groups].map(([name, lines]) => ({ name, orders: lines.length, average: sum(lines, (l) => amountOf(l, of)) / lines.length }));
  averages.sort((a, b) => (of === "profit" || of === "listValue" ? a.average - b.average : b.average - a.average));
  return { kind: "split", by, of, month: cur.label, groups: averages };
}

/** The answer to a lookup topic such as "area:shipping" or "order:2610 002". Null when it isn't one. */
export function lookUp(engine: Engine, topic: string): Lookup | null {
  const at = topic.indexOf(":");
  const [kind, about] = at < 0 ? [topic, undefined] : [topic.slice(0, at), topic.slice(at + 1)];
  const { base, cur } = engine;
  const months = [base, cur];
  if (kind === "order" && about) return order(engine, about);
  if ((kind === "area" || kind === "size") && isOf(about)) return split(cur, kind, about);
  if (kind === "total" && (about === "orders" || isOf(about))) {
    return { kind: "total", of: about, months: months.map((p) => ({ label: p.label, orders: p.settledOrders, pieces: p.units, amount: about === "orders" ? 0 : sum(p.lines, (l) => amountOf(l, about)) })) };
  }
  if (topic === "returned") {
    return {
      kind: "returned",
      months: months.map((p) => {
        const back = p.lines.filter((l) => l.settlement.status === "returned");
        return { label: p.label, orders: p.settledOrders, returned: back.length, damaged: back.filter((l) => l.settlement.returnCondition === "damaged").length, cost: sum(back, (l) => l.amounts.returns) };
      }),
    };
  }
  if (topic === "worst") {
    const sorted = [...cur.lines].sort((a, b) => a.profit - b.profit || a.order.orderId.localeCompare(b.order.orderId));
    const losing = sorted.filter((l) => l.profit < -0.005);
    return { kind: "worst", month: cur.label, orders: cur.settledOrders, losing: losing.length, lost: -sum(losing, (l) => l.profit), worst: losing.slice(0, 3).map((l) => factOf(l, cur.profitPerOrder)) };
  }
  return null;
}
