// The helper's brain: answers from the figures MarginLoop already calculated. What a question is about is found in lang/heard.ts.
// It works without Gemini and without internet. It can open a screen or read something out. It can't say yes to a plan.

import { fixState } from "./fix";
import { inr } from "./format";
import { stop, t, type Lang } from "./i18n";
import type { BoxForecast, ComponentKey, MarginAnalysis, Ticket } from "./types";
import { COMPONENT_WORDS, WORDS, type WordId } from "./words";
import type { PageId } from "./components/ui";

type CostTopic = `cost:${ComponentKey}`;
type WordTopic = `word:${WordId}`;
export type Topic =
  | "why" | "plan" | "saving" | "approve" | "result" | "next" | "upload" | "helpers" | "complaint" | "privacy" | "use" | "hello" | "none"
  | `lang:${Lang}` | CostTopic | WordTopic;

const PLAIN: Topic[] = ["why", "plan", "saving", "approve", "result", "next", "upload", "helpers", "complaint", "privacy", "use", "hello", "none", "lang:hi", "lang:en"];
export const ALL_TOPICS: Topic[] = [
  ...PLAIN,
  ...(Object.keys(COMPONENT_WORDS) as ComponentKey[]).map((k): Topic => `cost:${k}`),
  ...(Object.keys(WORDS) as WordId[]).map((k): Topic => `word:${k}`),
];
export const isTopic = (x: unknown): x is Topic => ALL_TOPICS.includes(x as Topic);

/** The screen that shows more about a topic. */
export function pageOf(topic: Topic): PageId | undefined {
  if (topic === "why" || topic.startsWith("cost:")) return "analyze";
  if (topic === "plan" || topic === "saving" || topic === "approve") return "plan";
  if (topic === "result" || topic === "complaint") return "verify";
  if (topic === "helpers") return "agents";
  return undefined;
}

export interface Shop {
  analysis: MarginAnalysis;
  forecast: BoxForecast;
  ticket: Ticket | null;
  isUpload: boolean;
  /** Answers are read aloud by a voice from Microsoft, not by the device. */
  naturalVoice?: boolean;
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
}

const biggest = (a: MarginAnalysis, fell: boolean) => (fell ? a.drivers : [...a.drivers].reverse()).filter((d) => (fell ? d.delta < -0.005 : d.delta > 0.005)).slice(0, 3);

/** The change to try, or why there is none. */
function fixLine(f: BoxForecast): string {
  const state = fixState(f);
  if (state === "too_few") return t("There are too few single orders to test a smaller box yet. Try again with more orders.");
  if (state === "no_saving") return t("A smaller box wouldn't save enough on these orders, so there is no change to suggest right now.");
  return t("Send {single} in a smaller box. It could save you about {saving} on each of them.", { single: t("single orders"), saving: inr(f.savingsPerOrder.total) });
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
  switch (topic) {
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
    case "privacy":
      return { lines: [t("Your sheets aren't saved. They go when you close this tab."), t("When you talk to me, Google turns your voice into text. MarginLoop doesn't keep the recording."), t("Gemini, made by Google, sees the numbers it needs to write your plan."), t("Google may use what Gemini sees and hears to improve its products."), ...(shop.naturalVoice ? [t("When something is read aloud, Microsoft's voice service gets those words. It says it doesn't keep them.")] : [])] };
    case "use":
      return { lines: [t("Ask me about your numbers in your own words. I can also open a screen for you."), t("I can't say yes to a plan for you."), t("Try one of these questions:")], suggest: true };
    case "hello":
      return { lines: [t("Hello! Ask me anything about your numbers.")], suggest: true };
    case "lang:hi":
      return { lines: [t("The app is in Hindi now.")] };
    case "lang:en":
      return { lines: [t("The app is in English now.")] };
    default:
      return { lines: [t("Sorry, I didn't understand that."), t("Try one of these questions:")], suggest: true };
  }
}

/** The questions most sellers have, one tap each. */
export function suggestions({ ticket, isUpload, forecast }: Shop): { topic: Topic; text: string }[] {
  return [
    { topic: "why", text: t("Why did my profit change?") },
    { topic: "next", text: t("What should I do now?") },
    ...(fixState(forecast) === "worth_trying" ? [{ topic: "saving" as const, text: t("How much can I save?") }] : []),
    ...(ticket && !isUpload ? [{ topic: "result" as const, text: t("Did the smaller box help?") }] : []),
    { topic: "upload", text: t("How do I see my own numbers?") },
    { topic: "privacy", text: t("Is my data safe?") },
  ];
}
