// Works out what a question is about, for questions the web app's own word list doesn't recognise.
// Gemini only picks a topic from this list. The web app writes the answer from figures MarginLoop calculated,
// so nothing Gemini says here can reach the seller as a number, or start anything.

import type { GeminiJson } from "../llm/gemini-json";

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
  none: "anything else, or not clear",
};

/** A question's topic. Always one of TOPICS. */
export type FindTopic = (question: string) => Promise<string>;

const SCHEMA = {
  type: "object",
  properties: { topic: { type: "string", enum: Object.keys(TOPICS) } },
  required: ["topic"],
} as const;

export function geminiTopic(gemini: GeminiJson, system: string): FindTopic {
  const list = Object.entries(TOPICS).map(([id, about]) => `- ${id}: ${about}`).join("\n");
  return async (question) => {
    const { raw } = await gemini.ask({
      system,
      prompt: `Topics:\n${list}\n\nThe seller's words, as JSON:\n${JSON.stringify(question)}`,
      schema: SCHEMA,
      deadline: Date.now() + 20_000, // someone is waiting for an answer
    });
    const topic = (raw as { topic?: unknown } | null)?.topic;
    return typeof topic === "string" && Object.hasOwn(TOPICS, topic) ? topic : "none";
  };
}
