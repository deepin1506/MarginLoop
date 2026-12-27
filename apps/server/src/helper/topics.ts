// Works out what a question is about, for questions the web app's own word list doesn't recognise.
// Gemini picks a topic from this list, and MarginLoop answers it from its own figures. Only for advice does Gemini
// write the words, and advice.ts checks them. Nothing Gemini says here can bring a number or start anything.

import type { GeminiJson } from "../llm/gemini-json";
import { problemsIn, usedIn, type Facts } from "./advice";
import type { SpeechLang } from "./speech";

/** The web app answers exactly these (apps/web/src/helper.ts). A test keeps the two lists the same. */
export const TOPICS: Record<string, string> = {
  why: "why the profit or earning per order fell or changed, or what the main problem is",
  plan: "the suggested fix or plan, or what they can do about the lower profit",
  saving: "how much money the change could save",
  approve: "agreeing to, starting, refusing or cancelling the plan, or whether they should agree",
  result: "whether the change worked or helped, after it was tried",
  next: "what to do now or next in the app",
  upload: "using their own order sheets or files",
  helpers: "who or what the AI helpers are",
  activity: "the list of what happened in the app, when, and who did it",
  complaint: "a complaint about delivery charges that are too high",
  privacy: "who can see their data or voice, and what is kept",
  use: "how to use the app, or what the helper can do",
  hello: "a greeting or thanks",
  "lang:hi": "showing the app in Hindi",
  "lang:en": "showing the app in English",
  "cost:discount": "how discounts changed their profit",
  "cost:returns": "how returned orders changed their profit",
  "cost:shipping": "how delivery or shipping cost changed their profit",
  "cost:packaging": "how packing cost changed their profit",
  "cost:commission": "how the marketplace's commission changed their profit",
  "cost:fixedFee": "how the marketplace's fixed fee changed their profit",
  "cost:cogs": "how the cost of buying or making the product changed their profit",
  "cost:listValue": "how the listed price changed their profit",
  "more:why": "more about the biggest reason why profit changed",
  "more:saving": "how the saving of the smaller box is worked out",
  "more:discount": "a closer look at the change in discounts, after a first answer about them",
  "more:returns": "a closer look at the change in returns, after a first answer about them",
  "more:shipping": "a closer look at the change in delivery cost, after a first answer about it",
  "more:packaging": "a closer look at the change in packing cost, after a first answer about it",
  "more:commission": "a closer look at the change in commission, after a first answer about it",
  "more:fixedFee": "a closer look at the change in the fixed fee, after a first answer about it",
  "more:cogs": "a closer look at the change in product cost, after a first answer about it",
  "more:listValue": "a closer look at the change in the listed price, after a first answer about it",
  "area:profit": "which delivery area (near or far) earns them the least or costs them the most",
  "area:shipping": "which delivery area costs the most to deliver to",
  "area:returns": "which delivery area loses the most on returns",
  "size:profit": "whether orders with one piece or with more pieces earn more",
  "size:shipping": "delivery cost of one-piece orders compared with bigger ones",
  "size:returns": "returns of one-piece orders compared with bigger ones",
  returned: "how many orders came back",
  worst: "which orders, or how many, lost money",
  order: "one particular order, by its number",
  "total:profit": "total profit of a whole month",
  "total:orders": "how many orders they had",
  "total:discount": "total money given as discounts in a month",
  "total:returns": "total money lost on returns in a month",
  "total:shipping": "total delivery cost of a month",
  "total:packaging": "total packing cost of a month",
  "total:commission": "total commission of a month",
  "total:fixedFee": "total fixed fees of a month",
  "total:cogs": "total product cost of a month",
  "total:listValue": "total listed value of everything sold in a month",
  bye: "ending the conversation",
  "word:profit_per_order": "what “profit per order” means",
  "word:paid_orders": "what “paid” or “settled” orders means",
  "word:discount": "what “discount” means",
  "word:returns": "what “returns” means",
  "word:shipping": "what “delivery cost” means",
  "word:packaging": "what “packing cost” means",
  "word:commission": "what “commission” means",
  "word:fixedFee": "what “fixed fee” means",
  "word:cogs": "what “product cost” means",
  "word:listValue": "what “listed price” means",
  "word:single_order": "what “single order” means",
  "word:goal": "what the goal or target means",
  "word:test": "what the two-week test is",
  "word:ticket": "what a ticket is",
  "word:helper": "what an AI helper is",
  advice: "an opinion or advice about their own shop, orders, prices or costs that no other topic answers",
  none: "anything else, or not clear",
};

export interface Asked {
  question: string;
  lang: SpeechLang;
  /** What was asked just before, oldest first, so "and what about returns?" makes sense. */
  before: { said: string; topic: string }[];
  facts: Facts;
}
export interface TopicFound {
  /** Always one of TOPICS. */
  topic: string;
  /** Only for advice: checked words, with blanks such as {profit_now}. */
  answer?: string;
  /** What to put in the blanks. */
  values?: Record<string, string>;
}
export type FindTopic = (asked: Asked) => Promise<TopicFound>;

const SCHEMA = {
  type: "object",
  properties: { topic: { type: "string", enum: Object.keys(TOPICS) }, answer: { type: "string" } },
  required: ["topic"],
} as const;
const WAIT_MS = 25_000; // someone is waiting for an answer
/** Another try is only worth it while the seller is still likely to be there. */
const TIME_FOR_ANOTHER_MS = 8_000;

export function geminiTopic(gemini: GeminiJson, system: string, now: () => number = Date.now): FindTopic {
  const list = Object.entries(TOPICS).map(([id, about]) => `- ${id}: ${about}`).join("\n");
  return async ({ question, lang, before, facts }) => {
    const blanks = Object.entries(facts).map(([key, f]) => `- {${key}}: ${f.about}: ${f.value}`).join("\n");
    const prompt = [
      `Topics:\n${list}`,
      `Blanks for advice, with what will stand in each:\n${blanks}`,
      `Language for advice: ${lang === "hi" ? "Hindi" : "English"}`,
      ...(before.length ? [`Asked just before, oldest first, as JSON:\n${JSON.stringify(before)}`] : []),
      `The seller's words, as JSON:\n${JSON.stringify(question)}`,
    ].join("\n\n");
    const deadline = now() + WAIT_MS;
    let wrong: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const { raw } = await gemini.ask({
        system,
        prompt: wrong.length ? `${prompt}\n\nYour last answer can't be shown. Fix this:\n${wrong.map((w) => `- ${w}`).join("\n")}` : prompt,
        schema: SCHEMA,
        deadline,
      });
      const { topic, answer } = (raw ?? {}) as { topic?: unknown; answer?: unknown };
      if (typeof topic !== "string" || !Object.hasOwn(TOPICS, topic)) return { topic: "none" };
      if (topic !== "advice") return { topic };
      wrong = problemsIn(answer, facts, lang);
      if (!wrong.length) return { topic, answer: (answer as string).trim(), values: usedIn(answer as string, facts) };
      if (deadline - now() < TIME_FOR_ANOTHER_MS) break;
    }
    return { topic: "none" };
  };
}
