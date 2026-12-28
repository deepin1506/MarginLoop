// What the chat's agent can look up. Gemini chooses which of these to use, and in what order.
// Each one only reads. The figures come back as named blanks, so Gemini can use them without ever writing a number.
// There is deliberately nothing here that approves, sends, starts or changes anything.

import { COMPONENTS, type ComponentKey, type ReturnJump } from "@marginloop/core";
import type { DisputeState } from "../agents/disputes";
import type { Engine } from "../engine";
import type { Ticket } from "../store/types";
import { AREAS, count, inr, NAMES, type Facts } from "./advice";
import { lookUp, type OrderFact } from "./lookup";

/** What the agent may read about the shop on screen. */
export interface AgentShop {
  engine: Engine;
  isUpload: boolean;
  ticket: Ticket | null;
  /** Null for an upload, and before the seller said yes to the plan: that screen isn't open yet. */
  complaint: { state: DisputeState | "not asked"; overcharged: number; orders: number } | null;
  /** The questions Drilldown can take, by ID. Empty when it isn't connected. */
  drilldown: string[];
}

export interface Looked {
  facts: Facts;
  /** What it means, without figures. */
  say: string;
}

const KEYS = COMPONENTS.map((c) => c.key);
const SPLITS = ["profit", "shipping", "returns"];
const pct = (n: number) => `${Math.round(n * 100)}%`;
const inrWhole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Every lookup, and what it tells. Gemini gets this list. */
export const TOOLS: Record<string, string> = {
  reasons: "everything that changed the profit on one order, with how much each reason took or gave",
  ...Object.fromEntries(KEYS.map((k) => [`cost:${k}`, `${NAMES[k]} on one order, before and now, and what is behind the change`])),
  ...Object.fromEntries(SPLITS.map((k) => [`area:${k}`, `${k === "profit" ? "profit" : NAMES[k]} on one order in each delivery area`])),
  ...Object.fromEntries(SPLITS.map((k) => [`size:${k}`, `${k === "profit" ? "profit" : NAMES[k]} on one-piece orders and on bigger orders`])),
  ...Object.fromEntries(["profit", ...KEYS].map((k) => [`total:${k}`, `${k === "profit" ? "profit" : NAMES[k]} added up for each whole month`])),
  returned: "how many orders came back, how many were damaged, and what that cost",
  checks: "orders or delivery areas worth checking first: jumps in returns by area, and unusual refunds or delivery charges",
  worst: "the orders that lost the most money, and why",
  order: "one order. Put its number, as the seller said it, in order_number",
  plan: "the change MarginLoop suggests, what it could save, and whether the seller said yes to it",
  result: "whether the change worked, once it was tried",
  complaint: "delivery charges that were too high, and where the complaint about them stands",
};

/** What the seller reads while each lookup runs. The web app translates these. */
export function stepOf(tool: string): string {
  const [kind] = tool.split(":");
  switch (kind) {
    case "reasons": return "Looking at why your profit changed";
    case "cost": return "Looking closer at one cost";
    case "area": return "Comparing your delivery areas";
    case "size": return "Comparing small and big orders";
    case "total": return "Adding up each month";
    case "returned": return "Counting the orders that came back";
    case "checks": return "Checking which orders deserve a look";
    case "worst": return "Finding the orders that lost money";
    case "order": return "Finding that order";
    case "plan": return "Reading the plan";
    case "result": return "Checking the result";
    default: return "Checking your delivery charges";
  }
}

function aboutOrder(o: OrderFact, name: string, facts: Facts): string {
  facts[name] = { about: "the order's number", value: o.id };
  facts[`${name}_date`] = { about: "its date", value: day(o.date) };
  const where = `It went ${AREAS[o.zone] ?? o.zone}.`;
  if (o.profit === null) return `{${name}}: ${where} The marketplace hasn't paid for it yet, so its profit isn't known.`;
  const lost = o.profit < 0;
  facts[`${name}_${lost ? "loss" : "profit"}`] = { about: lost ? "money LOST on it" : "profit on it", value: inr(Math.abs(o.profit)) };
  for (const c of o.costs) facts[`${name}_${c.key}`] = { about: `its ${NAMES[c.key]}`, value: inr(c.amount) };
  const state = o.state === "damaged" ? " It came back damaged." : o.state === "restockable" ? " It came back, and can be sold again." : " It was delivered and kept.";
  return `{${name}}: ${where}${state} Its biggest costs, largest first: ${o.costs.map((c) => NAMES[c.key]).join(", ") || "none"}.`;
}

/** Most of the orders behind this jump in returns came back damaged. */
export const isMostlyDamaged = (j: ReturnJump) => j.nowDamaged * 2 > j.nowReturned;

/** Runs one lookup. Null when there is no such lookup. */
export function runTool(tool: string, orderNumber: string, shop: AgentShop): Looked | null {
  if (!Object.hasOwn(TOOLS, tool)) return null;
  const { engine } = shop;
  const { base, cur, analysis: a, forecast: f } = engine;
  const facts: Facts = {};
  const add = (key: string, about: string, value: string) => void (facts[key] = { about, value });
  const [kind, of = ""] = tool.split(":");

  const addJumpNow = (j: ReturnJump) => {
    const where = AREAS[j.zone] ?? j.zone;
    const k = `jump_${j.zone}`;
    add(`${k}_now_returned`, `returned orders sent ${where}, later month`, count(j.nowReturned));
    add(`${k}_now_orders`, `paid orders sent ${where}, later month`, count(j.nowPaid));
    add(`${k}_damaged`, `returned orders sent ${where} that came back damaged, later month`, count(j.nowDamaged));
    const damagedCount = j.nowDamaged === j.nowReturned ? `all {${k}_damaged}` : `{${k}_damaged}`;
    return { where, k, damagedCount };
  };

  if (kind === "reasons") {
    const moved = a.drivers.filter((d) => Math.abs(d.delta) >= 0.005);
    for (const d of moved) add(`reason_${d.key}`, `the change in ${NAMES[d.key]} made the profit on each order ${d.delta < 0 ? "LOWER" : "HIGHER"} by this`, inr(Math.abs(d.delta)));
    const down = moved.filter((d) => d.delta < 0).map((d) => NAMES[d.key]);
    return { facts, say: down.length ? `What hurt the profit, the biggest first: ${down.join(", ")}.` : "Nothing lowered the profit." };
  }

  if (kind === "checks") {
    const c = engine.checks;
    const suggestingSmallerBox = f.eligibleOrders >= 3 && f.target.minSavingsPerOrder >= 1 && !shop.ticket;
    const parts: string[] = [];
    if (!c.returnsComparable) {
      add("min_area_orders", "paid orders needed in an area in both months before returns can be compared", count(c.limits.minPaidOrders));
      parts.push("There are too few paid orders in each area to compare returns yet; an area needs at least {min_area_orders} in both months.");
    }
    for (const j of c.returnJumps) {
      const { where, k, damagedCount } = addJumpNow(j);
      add(`${k}_before_returned`, `returned orders sent ${where}, earlier month`, count(j.beforeReturned));
      add(`${k}_before_orders`, `paid orders sent ${where}, earlier month`, count(j.beforePaid));
      add(`${k}_extra_cost`, `estimated extra return cost from the jump in orders sent ${where}, rounded to whole rupees`, inrWhole.format(j.extraCost));
      j.orderIds.slice(0, 3).forEach((id, i) => add(`${k}_order_${"abc"[i]}`, `a costly returned order sent ${where}`, id));
      const next = isMostlyDamaged(j)
        ? suggestingSmallerBox
          ? "Most came back damaged. Suggest checking the padding before trying a smaller box."
          : "Most came back damaged, so suggest checking the packing."
        : "Suggest checking the return reasons and product details on those orders.";
      parts.push(`Returns on orders sent ${where} jumped from {${k}_before_returned} of {${k}_before_orders} to {${k}_now_returned} of {${k}_now_orders}, with ${damagedCount} damaged and about {${k}_extra_cost} in estimated extra cost. ${next}`);
    }
    if (c.payouts.length) {
      const flaggedOrderCount = new Set(c.payouts.map((p) => p.orderId)).size;
      add("payout_flags", "different later-month orders with a refund or delivery charge worth checking", count(flaggedOrderCount));
      add("payout_flags_total", "total extra amount across those flagged payouts", inr(c.payouts.reduce((s, p) => s + p.amount, 0)));
      const PAYOUT_NOTE = {
        refund_on_delivered: "marked delivered with a refund",
        refund_above_sale: "refund above the sale amount",
        delivery_overcharged: "delivery fee above the rate list",
      } as const;
      c.payouts.slice(0, 3).forEach((p, i) => {
        const tag = `payout_${"abc"[i]}`;
        add(tag, `an order worth checking (${PAYOUT_NOTE[p.code]})`, p.orderId);
        add(`${tag}_amount`, `amount worth checking on that order (${PAYOUT_NOTE[p.code]})`, inr(p.amount));
      });
      parts.push(`{payout_flags} ${flaggedOrderCount === 1 ? "order" : "orders"} in the later month ${flaggedOrderCount === 1 ? "has" : "have"} a payout or charge worth checking, {payout_flags_total} in all.`);
    } else if (!c.returnsComparable) {
      parts.push("Payouts in the later month look fine.");
    }
    if (c.returnsComparable && !c.returnJumps.length && !c.payouts.length) {
      const biggest = [...c.areas].sort((x, y) => y.now.paidOrders - x.now.paidOrders || y.before.paidOrders - x.before.paidOrders)[0];
      if (biggest) {
        const where = AREAS[biggest.zone] ?? biggest.zone;
        add("biggest_area_returned", `returned orders sent ${where}, later month`, count(biggest.now.returned));
        add("biggest_area_orders", `paid orders sent ${where}, later month`, count(biggest.now.paidOrders));
        parts.push(`Nothing unusual stands out in returns by area or in payouts; in the biggest area (orders sent ${where}), {biggest_area_returned} of {biggest_area_orders} paid orders came back.`);
      } else {
        parts.push("Nothing unusual stands out in returns by area or in payouts.");
      }
    }
    parts.push("A jump is worth checking and isn't proof of a cause.");
    if (!c.ratesChecked) parts.push("Delivery charges weren't checked because MarginLoop doesn't have the seller's rate list.");
    return { facts, say: parts.join(" ") };
  }

  if (kind === "cost") {
    const key = of as ComponentKey;
    const [before, now] = [base.perOrder[key], cur.perOrder[key]];
    add(`${key}_before`, `${NAMES[key]} on one order, earlier month`, inr(before));
    add(`${key}_now`, `${NAMES[key]} on one order, later month`, inr(now));
    const change = now - before;
    if (Math.abs(change) < 0.005) return { facts, say: `The ${NAMES[key]} didn't change.` };
    add(`${key}_change`, `how much it ${change > 0 ? "ROSE" : "FELL"}`, inr(Math.abs(change)));
    let say = `The ${NAMES[key]} ${change > 0 ? "rose" : "fell"}.`;
    if (key === "shipping") {
      const top = [...a.breakdowns.shipping.zone.segments].sort((x, y) => (change > 0 ? y.total - x.total : x.total - y.total))[0];
      if (top && Math.abs(top.total) > 0.005) {
        add("top_area_before", `share of orders sent ${AREAS[top.segment] ?? top.segment}, earlier month`, pct(top.baseShare));
        add("top_area_now", `share of orders sent ${AREAS[top.segment] ?? top.segment}, later month`, pct(top.currentShare));
        say += ` Orders sent ${AREAS[top.segment] ?? top.segment} changed it most.`;
      }
    }
    if (key === "returns") {
      const share = (p: typeof cur) => p.lines.filter((l) => l.settlement.status === "returned").length / p.settledOrders;
      add("return_rate_before", "share of orders that came back, earlier month", pct(share(base)));
      add("return_rate_now", "share of orders that came back, later month", pct(share(cur)));
    }
    return { facts, say };
  }

  if (kind === "plan") {
    const worth = f.eligibleOrders >= 3 && f.target.minSavingsPerOrder >= 1;
    if (!worth) return { facts, say: f.eligibleOrders < 3 ? "There are too few one-piece orders to suggest a smaller box yet." : "A smaller box wouldn't save enough, so there is no change to suggest." };
    add("plan_saving", "forecast saving on each one-piece order sent in the smaller box. A forecast, not a promise", inr(f.savingsPerOrder.total));
    add("plan_orders", "one-piece orders last month that fit the smaller box", count(f.eligibleOrders));
    add("plan_month_saving", "what the smaller box would have saved on all of those together", inr(f.periodSavings));
    add("plan_goal", "the goal: the least it must save on each order to count as working", inr(f.target.minSavingsPerOrder));
    let say = `The plan: send one-piece orders in a smaller box, as a two-week test. ${shop.ticket ? "The seller already said yes to it." : "The seller hasn't said yes yet. Only they can, with the button on the plan screen."}`;
    const damagedJump = engine.checks.returnJumps.find(isMostlyDamaged);
    if (damagedJump) {
      const { where, k, damagedCount } = addJumpNow(damagedJump);
      const step = shop.ticket
        ? "Suggest checking the padding on the test orders."
        : "Suggest checking the padding before trying the smaller box, because a smaller box leaves less room for padding.";
      say += ` Many orders sent ${where} came back damaged: {${k}_now_returned} of {${k}_now_orders} paid orders came back, ${damagedCount} damaged. ${step} It's worth checking, not proof that the box is the cause.`;
    }
    return { facts, say };
  }

  if (kind === "result") {
    if (shop.isUpload) return { facts, say: "The result works only with the sample shops for now." };
    if (!shop.ticket) return { facts, say: "There is no result yet, because the seller hasn't said yes to the plan." };
    const v = shop.ticket.verification;
    if (!v) return { facts, say: "The seller said yes to the plan, but the payments weren't checked yet. Opening the result screen checks them." };
    add("result_orders", "test orders that are paid", count(v.settledOrders));
    add("result_goal", "the goal for each order", inr(shop.ticket.target.minSavingsPerOrder));
    for (const [key, what, n] of [["result_total", "on each order, with returns counted", v.observedSavings.total], ["result_sure", "on delivery and packing alone, for each order", v.savingsExcludingReturns]] as const)
      add(key, `${n < 0 ? "LOST" : "saved"} ${what}`, inr(Math.abs(n)));
    return { facts, say: v.verdict === "met" ? "The smaller box reached the goal." : v.verdict === "not_met" ? "The smaller box didn't reach the goal." : "It's too early to say. More orders must be paid first." };
  }

  if (kind === "complaint") {
    if (shop.isUpload) return { facts, say: "Complaints work only with the sample shops for now." };
    const c = shop.complaint;
    if (!c) return { facts, say: "Complaints open on the result screen, after the seller says yes to the plan." };
    if (!c.orders) return { facts, say: "No order was charged more than the rate list, so there is nothing to complain about." };
    add("overcharged", "charged too much for delivery, in all", inr(c.overcharged));
    add("overcharged_orders", "orders that were charged too much", count(c.orders));
    const state: Record<typeof c.state, string> = {
      "not asked": "TriageAgent can write a complaint. The seller hasn't asked for one yet.",
      asking: "TriageAgent is writing the complaint now.",
      awaiting_approval: "The complaint is written. It waits for the seller to read it and say yes or no on the result screen.",
      filing: "The seller said yes, and TriageAgent is filing it now.",
      filed: "The complaint was filed.",
      rejected: "The seller said no to the complaint. Nothing was filed.",
      failed: "Writing the complaint didn't work. Nothing was filed, and the seller can ask again.",
      unconfirmed: "The seller said yes, but it isn't known whether the complaint was filed.",
    };
    return { facts, say: state[c.state] };
  }

  const x = lookUp(engine, kind === "order" ? `order:${orderNumber}` : tool);
  if (!x) return null;
  switch (x.kind) {
    case "order": {
      if (x.order) return { facts, say: aboutOrder(x.order, "order", facts) };
      x.matches.forEach((id, i) => add(`match_${"abcd"[i]}`, "an order that fits that number", id));
      return { facts, say: x.matches.length ? "More than one order fits that number. Ask which one it is." : "No order has that number. Ask the seller to check it." };
    }
    case "worst":
      if (!x.losing) return { facts, say: "No order lost money in the later month." };
      add("losing_orders", "orders that lost money in the later month", count(x.losing));
      add("losing_total", "money LOST on them together", inr(x.lost));
      return { facts, say: `The worst ones, the biggest loss first. ${x.worst.map((o, i) => aboutOrder(o, `worst_${"abc"[i]}`, facts)).join(" ")}` };
    case "returned":
      for (const [m, when] of [[x.months[0]!, "before"], [x.months[1]!, "now"]] as const) {
        const month = when === "before" ? "earlier month" : "later month";
        add(`returned_${when}`, `orders that came back, ${month}`, count(m.returned));
        add(`damaged_${when}`, `of those, orders that came back damaged, ${month}`, count(m.damaged));
        add(`returns_cost_${when}`, `money lost on returns in all, ${month}`, inr(m.cost));
      }
      return { facts, say: "These are whole months." };
    case "total":
      for (const [m, when] of [[x.months[0]!, "before"], [x.months[1]!, "now"]] as const)
        add(`total_${of}_${when}`, `${of === "profit" ? (m.amount < 0 ? "LOSS" : "profit") : NAMES[of]} of the whole ${when === "before" ? "earlier" : "later"} month`, inr(Math.abs(m.amount)));
      return { facts, say: "These are whole months. The number of orders differs too, so for a fair comparison use one order." };
    case "split": {
      const name = (g: string) => (x.by === "area" ? `sent ${AREAS[g] ?? g}` : g === "one" ? "with one piece" : "with more pieces");
      for (const g of x.groups) {
        const loss = of === "profit" && g.average < 0;
        add(`${of}_${x.by}_${g.name}`, `${of === "profit" ? (loss ? "LOSS" : "profit") : NAMES[of]} on one order ${name(g.name)}, later month`, inr(Math.abs(g.average)));
        add(`orders_${x.by}_${g.name}`, `orders ${name(g.name)}, later month`, count(g.orders));
      }
      return { facts, say: x.groups.length ? `The worst for the seller first: orders ${x.groups.map((g) => name(g.name)).join(", then orders ")}.` : "There are no paid orders to compare." };
    }
  }
}
