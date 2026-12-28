// The helper's brain: answers from the figures MarginLoop already calculated. What a question is about is found in lang/heard.ts.
// It works without Gemini and without internet. It can open a screen or read something out. It can't say yes to a plan.

import { fixState } from "./fix";
import { count, inr, longDate, pct } from "./format";
import { stop, t, type Lang } from "./i18n";
import type { BoxForecast, ComponentKey, Lookup, MarginAnalysis, OrderFact, Ticket } from "./types";
import { COMPONENT_WORDS, WORDS, type WordId } from "./words";
import type { PageId } from "./components/ui";

type CostTopic = `cost:${ComponentKey}`;
type WordTopic = `word:${WordId}`;
/** A closer look at something that was just answered. */
type MoreTopic = `more:${ComponentKey | "why" | "saving"}`;
export type Of = "profit" | ComponentKey;
/** Questions the server answers from single orders. */
export type LookupTopic = `area:${Of}` | `size:${Of}` | `total:${Of | "orders"}` | `order:${string}` | "returned" | "worst";
export type Topic =
  | MoreTopic | LookupTopic | "order" | "advice" | "bye"
  | "why" | "plan" | "saving" | "approve" | "result" | "next" | "upload" | "helpers" | "activity" | "complaint" | "privacy" | "use" | "hello" | "none"
  | `lang:${Lang}` | CostTopic | WordTopic;

const PLAIN: Topic[] = ["why", "plan", "saving", "approve", "result", "next", "upload", "helpers", "activity", "complaint", "privacy", "use", "hello", "bye", "order", "none", "lang:hi", "lang:en", "more:why", "more:saving"];
const PARTS = Object.keys(COMPONENT_WORDS) as ComponentKey[];
/** Answered here, from the figures on screen. */
export const ALL_TOPICS: Topic[] = [
  ...PLAIN,
  ...PARTS.flatMap((k): Topic[] => [`cost:${k}`, `more:${k}`]),
  ...(Object.keys(WORDS) as WordId[]).map((k): Topic => `word:${k}`),
];
/** Splitting by area or size says something about these three. The rest are much the same for every order. */
export const SPLIT_BY = ["profit", "shipping", "returns"] as const;
export const LOOKUP_TOPICS: LookupTopic[] = [
  ...SPLIT_BY.flatMap((of): LookupTopic[] => [`area:${of}`, `size:${of}`]),
  ...(["profit", "orders", ...PARTS] as const).map((of): LookupTopic => `total:${of}`),
  "returned",
  "worst",
];
export const isLookup = (x: Topic): x is LookupTopic => x.startsWith("order:") || (LOOKUP_TOPICS as Topic[]).includes(x);
export const isTopic = (x: unknown): x is Topic => ALL_TOPICS.includes(x as Topic) || x === "advice" || (typeof x === "string" && (/^order:[a-z\d ]{1,60}$/.test(x) || isLookup(x as Topic)));

/** The screen that shows more about a topic. */
export function pageOf(topic: Topic): PageId | undefined {
  if (topic === "why" || topic.startsWith("cost:") || (topic.startsWith("more:") && topic !== "more:saving")) return "analyze";
  if (topic === "plan" || topic === "saving" || topic === "more:saving" || topic === "approve") return "plan";
  if (topic === "result" || topic === "complaint") return "verify";
  if (topic === "helpers") return "agents";
  if (topic === "activity") return "activity";
  return undefined;
}

export interface Shop {
  analysis: MarginAnalysis;
  forecast: BoxForecast;
  ticket: Ticket | null;
  isUpload: boolean;
  /** Answers are read aloud by a voice from Microsoft, not by the device. */
  naturalVoice?: boolean;
  /** The demo without internet, where nothing leaves this computer. */
  offline?: boolean;
}
export interface Reply {
  /** One idea per line, ready to show and to read aloud. */
  lines: string[];
  /** Where to see more. */
  page?: PageId;
  /** Opens the screen where the seller picks their own sheets. */
  upload?: boolean;
  /** Offers the usual questions again. */
  suggest?: boolean;
  /** Orders to look at with one tap. */
  orders?: string[];
}

/** Said at any time, these mean the same thing. */
const ANYTIME = /^(?:bye|hello|use|lang:.+|order:.+)$/;
const CLEAR_WORDS = 8;
/** A question or a wish to see something. "My courier can't take small boxes" names a cost too, but it asks for nothing. */
const ASKS = /[?？]|(?<![\p{L}\p{M}])(?:why|what|which|how|when|where|who|is|are|did|does|do|can|show|open|tell|see|kyu|kyun|kyon|kya|kaise|kitna|kitne|kitni|kaun|kahan|dikhao|batao|kholo|क्यों|क्या|कैसे|कितना|कितने|कितनी|कौन|कहाँ|कहां|किस|किन|कब|दिखाओ|दिखाइए|दिखाएँ|बताओ|बताइए|बताएँ|खोलो|खोलिए|खोलें)(?![\p{L}\p{M}])/iu;
/**
 * Whether a question can be answered at once with the topic that was found in it. A long one may hold more than its
 * topic, a sentence that only mentions a cost may be about something else, and a word or two right after the agent
 * spoke ("why?", "yes") is about what it said. Those go to the agent.
 */
export function isClear(said: string, topic: Topic, before?: Topic): boolean {
  if (ANYTIME.test(topic)) return true;
  const words = said.trim().split(/\s+/).length;
  if (before === "advice" && words <= 3) return false;
  if (topic === "approve" || words <= 3) return true;
  return words <= CLEAR_WORDS && ASKS.test(said) && !topic.startsWith("cost:");
}

/** Money worries in everyday words. When Gemini can't be asked, why the profit changed is the best answer to them. */
const WORRY = /(?<![\p{L}\p{M}])(?:money|profits?|earn(?:ing|ings)?|loss(?:es)?|losing|sales|income|paisa|paise|kamai|nuksan|nuksaan|munafa|bachat|पैसा|पैसे|कमाई|नुकसान|नुक़सान|मुनाफ़ा|मुनाफा|बिक्री|घाटा)(?![\p{L}\p{M}])/iu;
export const nearestTo = (said: string): Topic => (WORRY.test(said) ? "why" : "none");

/** The three biggest reasons. Beside the first, anything under ₹1 an order is too small to be called one. */
export const biggest = (a: MarginAnalysis, fell: boolean) =>
  (fell ? a.drivers : [...a.drivers].reverse()).filter((d, i) => (fell ? -d.delta : d.delta) > (i ? 1 : 0.005)).slice(0, 3);

/** The change to try, or why there is none. */
function fixLine(f: BoxForecast): string {
  const state = fixState(f);
  if (state === "too_few") return t("There are too few single orders to test a smaller box yet. Try again with more orders.");
  if (state === "no_saving") return t("A smaller box wouldn't save enough on these orders, so there is no change to suggest right now.");
  return t("Send {single} in a smaller box. It could save you about {saving} on each of them.", { single: t("single orders"), saving: inr(f.savingsPerOrder.total) });
}

/** What changed in one cost, one step deeper than the first answer. */
function closer(key: ComponentKey, a: MarginAnalysis): string[] {
  const before = a.baseline.perOrder[key];
  const now = a.current.perOrder[key];
  const lines = [t("{part}: {before} on each order in {first}, and {now} in {second}.", { part: t(WORDS[key].word), before: inr(before), first: a.baseline.label, now: inr(now), second: a.current.label })];
  if (Math.abs(now - before) < 0.005) return [...lines, t("So this isn't why your profit changed.")];
  if (key === "shipping") {
    const top = [...a.breakdowns.shipping.zone.segments].sort((x, y) => (now > before ? y.total - x.total : x.total - y.total))[0];
    if (top && Math.abs(top.total) > 0.005) {
      lines.push(t("This area changed it most: {area}.", { area: areaName(top.segment) }));
      lines.push(t("It was {before} of your orders, and now it is {now}.", { before: pct(top.baseShare), now: pct(top.currentShare) }));
    }
  }
  if (key === "returns") {
    const back = a.breakdowns.returns.status.segments.filter((x) => x.segment !== "delivered");
    const share = (of: "baseShare" | "currentShare") => pct(back.reduce((sum, x) => sum + x[of], 0));
    lines.push(t("{now} of your orders came back. Before, it was {before}.", { now: share("currentShare"), before: share("baseShare") }));
    const damaged = back.find((x) => x.segment.includes("damaged"))?.currentAvg;
    if (damaged) lines.push(t("When an item comes back damaged, you lose about {amount}.", { amount: inr(damaged) }));
  }
  return lines;
}

function howSaved(f: BoxForecast): string[] {
  if (fixState(f) !== "worth_trying") return [fixLine(f)];
  const parts = (["shipping", "packaging", "returns"] as const).filter((k) => Math.abs(f.savingsPerOrder[k]) > 0.005);
  return [
    t("I took your real single orders and worked out what each would cost in the smaller box."),
    ...parts.map((k) => t(f.savingsPerOrder[k] > 0 ? "{part}: {amount} less" : "{part}: {amount} more", { part: t(WORDS[k].word), amount: inr(Math.abs(f.savingsPerOrder[k])) })),
    t("Together that is about {saving} on each of them.", { saving: inr(f.savingsPerOrder.total) }),
    t("This is a forecast, not a promise. You test it first."),
  ];
}

/** The answer to a topic, from the figures on screen now. The result needs a check of the payments, so the chat adds that itself. */
export function replyTo(topic: Topic, shop: Shop): Reply {
  const { analysis: a, forecast: f, ticket, isUpload } = shop;
  const worthTrying = fixState(f) === "worth_trying";
  const page = pageOf(topic);
  if (topic.startsWith("word:")) return { lines: [t(WORDS[topic.slice(5) as WordId].meaning)] };
  if (topic.startsWith("cost:")) {
    const key = topic.slice(5) as ComponentKey;
    const delta = a.drivers.find((d) => d.key === key)?.delta ?? 0;
    if (Math.abs(delta) < 0.005) return { lines: [t("{part}: no change in your profit from this.", { part: t(WORDS[key].word) })], page };
    const reason = t(COMPONENT_WORDS[key][delta < 0 ? "down" : "up"]);
    return { lines: [t(delta < 0 ? "{reason}: you keep {amount} less on each order." : "{reason}: you keep {amount} more on each order.", { reason, amount: inr(Math.abs(delta)) })], page };
  }
  if (topic === "more:saving") return { lines: howSaved(f), page };
  if (topic === "more:why") {
    const top = biggest(a, a.current.profitPerOrder < a.baseline.profitPerOrder)[0];
    if (!top) return replyTo("why", shop);
    return { lines: [t("This changed it most: {reason}.", { reason: t(COMPONENT_WORDS[top.key][top.delta < 0 ? "down" : "up"]) }), ...closer(top.key, a)], page };
  }
  if (topic.startsWith("more:")) return { lines: closer(topic.slice(5) as ComponentKey, a), page };
  switch (topic) {
    case "order":
      return { lines: [t("Tell me the order number, and I'll look it up.")] };
    case "bye":
      return { lines: [t("Okay. Tap the button when you need me.")] };
    case "why": {
      const change = a.current.profitPerOrder - a.baseline.profitPerOrder;
      const fell = change < 0;
      const reasons = biggest(a, fell);
      return {
        lines: [
          t(fell ? "You earn {amount} less on each order" : "You earn {amount} more on each order", { amount: inr(Math.abs(change)) }) + stop(),
          t("It was {before} in {first}, and it is {now} in {second}.", { before: inr(a.baseline.profitPerOrder), first: a.baseline.label, now: inr(a.current.profitPerOrder), second: a.current.label }),
          ...(reasons.length ? [t(fell ? "The biggest reasons:" : "What helped most:")] : []),
          ...reasons.map((d) => `${t(COMPONENT_WORDS[d.key][fell ? "down" : "up"])}: ${inr(Math.abs(d.delta))}`),
        ],
        page,
      };
    }
    case "plan":
    case "saving":
      if (ticket) return { lines: [t("You already said yes to this plan."), fixLine(f)], page };
      return { lines: [fixLine(f), ...(worthTrying ? [t("This is a forecast, not a promise. You test it first."), t("Nothing starts until you say yes.")] : [])], page };
    case "approve":
      if (ticket) return { lines: [t("You already said yes to this plan.")], page };
      if (!worthTrying) return { lines: [fixLine(f)], page };
      return { lines: [t("I can't say yes or no for you. Only you can decide."), t("Read the plan first. Then press “Yes, start this plan” or “No” on that screen.")], page };
    case "result":
      if (isUpload) return { lines: [t("The result works only with the sample shop for now.")] };
      return { lines: ticket ? [] : [t("There is no result yet. First say yes to the plan.")], page: ticket ? page : "plan" };
    case "next":
      if (!ticket) return worthTrying ? { lines: [t("Read the plan. If you agree, press “Yes, start this plan”.")], page: "plan" } : { lines: [fixLine(f)], page: "analyze" };
      return isUpload ? { lines: [t("Follow the plan you said yes to.")], page: "plan" } : { lines: [t("See if the smaller box saved you money") + stop()], page: "verify" };
    case "upload":
      return { lines: [t("Use two sheets, one for each month of orders. They can be .xlsx or .csv files."), t("They aren't saved, and they go when you close this tab.")], upload: true };
    case "complaint":
      if (isUpload) return { lines: [t("Complaints work only with the sample shop for now.")] };
      return { lines: [t("TriageAgent can prepare a complaint about delivery charges that are too high."), t("Nothing is sent until you read it and say yes."), ...(ticket ? [] : [t("It is on the result screen. First say yes to the plan.")])], page: ticket ? page : "plan" };
    case "helpers":
      return { lines: [t("Gemini writes the plan, and a second AI checks the words."), t("Drilldown looks for reasons, and TriageAgent prepares complaints."), t("None of them can say yes for you.")], page };
    case "activity":
      return { lines: [t("The activity screen lists what happened, when, and who did it."), t("Anything that didn't work is there too.")], page };
    case "privacy":
      if (shop.offline) return { lines: [t("Your sheets aren't saved. They go when you close this tab."), t("In this demo, nothing leaves this computer.")] };
      return { lines: [t("Your sheets aren't saved. They go when you close this tab."), t("I remember your last questions here and what you tell me about your shop. You can clear that at the top of this chat."), t("When you talk to me, Google turns your voice into text. MarginLoop doesn't keep the recording."), t("Gemini, made by Google, sees the numbers it needs to write your plan and answer some questions."), t("Google may use what Gemini sees and hears to improve its products."), ...(shop.naturalVoice ? [t("When something is read aloud, Microsoft's voice service gets those words. It says it doesn't keep them.")] : [])] };
    case "use":
      return { lines: [t("Ask me about your numbers in your own words. I can also open a screen for you."), t("I can look up one order, compare areas, give advice, or help with a complaint."), t("I can't say yes to a plan for you."), t("Try one of these questions:")], suggest: true };
    case "hello":
      return { lines: [t("Hello! Ask me anything about your numbers.")], suggest: true };
    case "lang:hi":
      return { lines: [t("The app is in Hindi now.")] };
    case "lang:en":
      return { lines: [t("The app is in English now.")] };
    default:
      return { lines: [t("Sorry, I don't have an answer to that."), t("Try one of these questions:")], suggest: true };
  }
}

const areaName = (zone: string) => (zone === "local" ? t("Nearby (local)") : zone === "regional" ? t("Same region (regional)") : zone === "national" ? t("Far away (national)") : zone);
const sizeName = (size: string) => (size === "one" ? t("One piece") : t("More than one piece"));
const kept = (profit: number) => t(profit < 0 ? "you lost {amount}" : "you kept {amount}", { amount: inr(Math.abs(profit)) });

function orderLines(o: OrderFact): string[] {
  const about = t(o.qty === 1 ? "Order {id}, {date}. {area}, 1 piece." : "Order {id}, {date}. {area}, {n} pieces.", { id: o.id, date: longDate(o.date), area: areaName(o.zone), n: o.qty });
  if (o.profit === null) return [about, t("The marketplace hasn't paid for this order yet, so its profit isn't known.")];
  return [
    about,
    t(o.profit < 0 ? "You lost {amount} on this order." : "You kept {amount} on this order.", { amount: inr(Math.abs(o.profit)) }),
    ...(o.usual > 0 ? [t("Usually you keep {usual}.", { usual: inr(o.usual) })] : []),
    ...(o.state === "damaged" ? [t("The item came back damaged.")] : o.state === "restockable" ? [t("The item came back, and you can sell it again.")] : []),
    ...(o.costs.length ? [t("Its biggest costs:")] : []),
    ...o.costs.map((c) => `${t(WORDS[c.key].word)}: ${inr(c.amount)}`),
  ];
}

/** Puts what the server looked up into words. */
export function lookupReply(x: Lookup): Reply {
  switch (x.kind) {
    case "order":
      if (x.order) return { lines: orderLines(x.order) };
      if (x.matches.length) return { lines: [t("More than one order fits that number. Which one is it?")], orders: x.matches };
      return { lines: [t("I can't find that order in {first} or {second}. Check the number and try again.", { first: x.months[0]!, second: x.months[1]! })] };
    case "worst":
      if (!x.losing) return { lines: [t("No order lost money in {month}.", { month: x.month })] };
      return {
        lines: [
          t("{losing} of your {orders} orders lost money in {month}.", { losing: count(x.losing), orders: count(x.orders), month: x.month }),
          t("Together you lost {amount} on them.", { amount: inr(x.lost) }),
          t("These lost the most:"),
          ...x.worst.map((o) => `${o.id}: ${inr(Math.abs(o.profit ?? 0))}`),
        ],
        orders: x.worst.map((o) => o.id),
      };
    case "returned": {
      const [before, now] = [x.months[0]!, x.months[1]!];
      return {
        lines: [
          t("{n} of your {orders} orders came back in {month}.", { n: count(now.returned), orders: count(now.orders), month: now.label }),
          ...(now.returned ? [t("{n} of them came back damaged. Returns cost you {amount} in all.", { n: count(now.damaged), amount: inr(now.cost) })] : []),
          t("In {month} it was {n} of {orders}.", { month: before.label, n: count(before.returned), orders: count(before.orders) }),
        ],
        page: "analyze",
      };
    }
    case "total": {
      const [before, now] = [x.months[0]!, x.months[1]!];
      if (x.of === "orders") {
        return { lines: [now, before].map((m) => t("{month}: {orders} paid orders, {n} pieces.", { month: m.label, orders: count(m.orders), n: count(m.pieces) })) };
      }
      const name = x.of === "profit" ? t("Total profit") : t(WORDS[x.of].word);
      return {
        lines: [
          t("{part}, for the whole month:", { part: name }),
          ...[now, before].map((m) => t(m.amount < 0 ? "{month}: a loss of {amount} on {n} orders." : "{month}: {amount} on {n} orders.", { month: m.label, amount: inr(Math.abs(m.amount)), n: count(m.orders) })),
        ],
        page: "analyze",
      };
    }
    case "split": {
      const name = x.by === "area" ? areaName : sizeName;
      const [worst] = x.groups;
      if (!worst) return { lines: [t("There are no paid orders to compare yet.")] };
      if (x.groups.length === 1) return { lines: [t(x.by === "area" ? "All your orders went to one area: {name}." : "All your orders were one size: {name}.", { name: name(worst.name) })] };
      const first =
        x.of === "profit"
          ? t("You keep the least here: {name}.", { name: name(worst.name) })
          : t(x.of === "shipping" ? "Delivery costs the most here: {name}." : "You lose the most on returns here: {name}.", { name: name(worst.name) });
      return {
        lines: [
          first,
          t("For each order in {month}, on average:", { month: x.month }),
          ...x.groups.map((g) => t(x.of === "profit" ? "{name}: {kept} ({n} orders)" : "{name}: {amount} ({n} orders)", { name: name(g.name), kept: kept(g.average), amount: inr(g.average), n: count(g.orders) })),
        ],
        page: "analyze",
      };
    }
  }
}

/** The questions most sellers have, one tap each. */
export function suggestions({ ticket, isUpload, forecast }: Shop): Suggestion[] {
  return [
    { topic: "why", text: t("Why did my profit change?") },
    { topic: "next", text: t("What should I do now?") },
    { topic: "area:profit", text: t("Which area costs me the most?") },
    ...(fixState(forecast) === "worth_trying" ? [{ topic: "saving" as const, text: t("How much can I save?") }] : []),
    ...(ticket && !isUpload ? [{ topic: "result" as const, text: t("Did the smaller box help?") }] : []),
    { topic: "upload", text: t("How do I see my own numbers?") },
    { topic: "privacy", text: t("Is my data safe?") },
  ];
}

export interface Suggestion {
  topic: Topic;
  text: string;
}

/** What people often ask right after an answer. */
export function followUps(topic: Topic, { forecast }: Shop): Suggestion[] {
  const why = (to: Topic): Suggestion => ({ topic: to, text: t("Why is that?") });
  const lost: Suggestion = { topic: "worst", text: t("Which orders lost money?") };
  const area = (of: (typeof SPLIT_BY)[number]): Suggestion => ({ topic: `area:${of}`, text: t("In which area?") });
  if (topic === "why") return [why("more:why"), lost];
  if ((topic === "plan" || topic === "saving") && fixState(forecast) === "worth_trying") return [{ topic: "more:saving", text: t("How is that worked out?") }];
  if (topic === "worst") return [area("profit")];
  if (topic === "returned") return [area("returns")];
  const [kind, of] = topic.split(":") as [string, string?];
  const split = SPLIT_BY.find((k) => k === of);
  if (kind === "cost") return [why(`more:${of}` as Topic), ...(split ? [area(split)] : [])];
  if (kind === "more" && split) return [area(split)];
  if (kind === "area") return split === "profit" ? [lost] : [why(`more:${of}` as Topic)];
  return [];
}
