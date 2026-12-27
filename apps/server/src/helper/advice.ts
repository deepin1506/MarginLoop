// Answers to open questions, such as "should I raise my price?". Gemini writes the words and leaves named blanks.
// MarginLoop fills the blanks with figures it calculated. An answer that brings its own number, makes a promise or
// says it did something is never shown.

import { COMPONENTS } from "@marginloop/core";
import type { Engine } from "../engine";
import type { SpeechLang } from "./speech";

/** What a blank stands for, and what the seller will read in its place. */
export type Facts = Record<string, { about: string; value: string }>;

export const inr = (n: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
export const count = (n: number) => new Intl.NumberFormat("en-IN").format(n);

export const NAMES: Record<string, string> = {
  listValue: "listed value of the items", discount: "discounts", commission: "marketplace commission", fixedFee: "marketplace fixed fee",
  shipping: "delivery cost", packaging: "packing cost", cogs: "product cost", returns: "money lost on returns",
};
export const AREAS: Record<string, string> = { local: "nearby", regional: "same region", national: "far away" };

export function factsFor(engine: Engine): Facts {
  const { base, cur, forecast: f } = engine;
  const facts: Facts = {};
  const add = (key: string, about: string, value: string) => void (facts[key] = { about, value });
  const change = cur.profitPerOrder - base.profitPerOrder;
  add("month_before", "the earlier month", base.label);
  add("month_now", "the later month", cur.label);
  add("profit_before", "average profit on one order in the earlier month", inr(base.profitPerOrder));
  add("profit_now", "average profit on one order in the later month", inr(cur.profitPerOrder));
  add("profit_change", `how much profit on one order ${change < 0 ? "FELL" : "ROSE"}`, inr(Math.abs(change)));
  add("orders_before", "paid orders in the earlier month", count(base.settledOrders));
  add("orders_now", "paid orders in the later month", count(cur.settledOrders));
  for (const p of [base, cur]) {
    if (!p.units) continue;
    const when = p === base ? ["before", "earlier"] : ["now", "later"];
    const paid = p.lines.reduce((a, l) => a + l.order.sellingPrice * l.order.qty, 0) / p.units;
    add(`price_${when[0]}`, `average selling price of one piece in the ${when[1]} month, after discount`, inr(paid));
  }
  for (const c of COMPONENTS) {
    const name = NAMES[c.key]!;
    add(`${c.key}_before`, `${name} on one order, earlier month`, inr(base.perOrder[c.key]));
    add(`${c.key}_now`, `${name} on one order, later month`, inr(cur.perOrder[c.key]));
  }
  for (const zone of ["local", "regional", "national"]) {
    const lines = cur.lines.filter((l) => l.order.zone === zone);
    if (lines.length) add(`profit_${zone}`, `average profit on one order sent ${AREAS[zone]} in the later month`, inr(lines.reduce((a, l) => a + l.profit, 0) / lines.length));
  }
  add("returned_before", "orders that came back, earlier month", count(base.lines.filter((l) => l.settlement.status === "returned").length));
  add("returned_now", "orders that came back, later month", count(cur.lines.filter((l) => l.settlement.status === "returned").length));
  add("losing_orders", "orders in the later month that lost money", count(cur.lines.filter((l) => l.profit < -0.005).length));
  // The same limits as the plan itself, so advice never points to a change MarginLoop wouldn't suggest.
  if (f.eligibleOrders >= 3 && f.target.minSavingsPerOrder >= 1) add("saving_per_order", "forecast saving on each single order from a smaller box, not tested yet", inr(f.savingsPerOrder.total));
  return facts;
}

export const MAX_ADVICE = 700;
const BLANK = /\{(\w+)\}/g;
const edges = (words: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${words.normalize("NFC")})(?![\\p{L}\\p{M}])`, "iu");
const REFUSED: [string, RegExp][] = [
  ["Don't write any digit. Use a blank from the list for every number", /\p{N}/u],
  ["Don't write numbers as words or percentages", edges("two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakh|lakhs|crore|crores|percent|per cent|half|double|twice|triple|dozen|प्रतिशत|फीसदी|फ़ीसदी|सौ|हजार|हज़ार|लाख|करोड़|आधा|आधी|आधे|दोगुना|दोगुनी|दुगना|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|बीस|तीस|पचास")],
  ["Don't write a currency. The blanks already hold it", /[₹$%]|(?<!\p{L})(?:rs|inr|rupees?|paise)(?!\p{L})|रुपए|रुपये|रुपया|रूपये/iu],
  ["Don't promise a result", edges("guarantee|guaranteed|definitely|certainly|surely|risk[- ]free|will (?:save|earn|increase|improve|fix)|गारंटी|पक्का|निश्चित")],
  ["Don't write links, addresses or formatting", /https?:|www\.|@|[<>[\]*#`]/i],
];
/** Advice never speaks as "I". */
const NO_I: [string, RegExp] = ["Don't say that you did or will do something. You can only advise", /\bI(?:['’](?:ve|ll|m)| have| will| am| can| did)\b|(?<!\p{L})मैंने(?!\p{L})|(?<!\p{L})मैं(?![\p{L}\p{M}])/iu];
/** In a conversation "I can't tell you that" is fine. "I approved it" and "I'll send it" aren't. */
const NO_DEEDS: [string, RegExp] = [
  "Don't say that you did, can do or will do something for the seller. You can only look things up, explain and suggest",
  /\bI(?:['’](?:ve|ll|m)| have| will| can| am| just)?\s+(?:already |just |now )*(?:approv|start|sen[dt]|fil(?:e|ed|ing)\b|chang|cancel|submit|pay|paid|order|contact|call|book)|मैं(?:ने|\s)[^.?!।]{0,60}(?:भेज|शुरू कर|मंज़ूर|दर्ज कर|रद्द कर|बदल)\S*\s*(?:दि|दू|रह|कर|सकत)/iu,
];

/** Everything wrong with an answer, in words Gemini can act on. Empty when it may be shown. `talking` is for the agent, which may say "I". */
export function problemsIn(answer: unknown, facts: Facts, lang: SpeechLang, talking = false): string[] {
  if (typeof answer !== "string" || answer.trim().length < 15) return ["Write an answer of one to three sentences"];
  const text = answer.trim();
  const problems = text.length > MAX_ADVICE ? ["Write a shorter answer"] : [];
  for (const [, key] of text.matchAll(BLANK)) if (!Object.hasOwn(facts, key!)) problems.push(`There is no blank called {${key}}`);
  const words = text.normalize("NFC").replace(BLANK, " ").replace(/two[- ]weeks? test/gi, " ");
  for (const [why, re] of [...REFUSED, talking ? NO_DEEDS : NO_I]) if (re.test(words)) problems.push(why);
  if (/[{}]/.test(words)) problems.push("Write each blank exactly as in the list, such as {profit_now}");
  const hindi = (words.match(/\p{Script=Devanagari}/gu) ?? []).length;
  const latin = (words.match(/[a-z]/gi) ?? []).length;
  if (lang === "hi" ? hindi <= latin : hindi > 0) problems.push(`Write the answer in ${lang === "hi" ? "Hindi, in Devanagari letters" : "English"}`);
  return problems;
}

/** Only the figures that the answer uses. */
export const usedIn = (answer: string, facts: Facts): Record<string, string> => Object.fromEntries([...answer.matchAll(BLANK)].map(([, key]) => [key!, facts[key!]!.value]));
