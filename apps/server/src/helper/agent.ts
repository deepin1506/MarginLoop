// The chat's agent. Gemini reads the question, decides what to look up, looks at what came back, and goes on until it
// can answer. It can also ask the seller something back, bring in Drilldown or TriageAgent, and remember what it's told.
//
// It's free in what it says and in which steps it takes, but not in the facts: every figure is a blank that MarginLoop
// fills in, and nothing it can choose approves, sends or changes anything (see tools.ts).

import type { JsonAsker } from "../llm/quick-gemini";
import { factsFor, problemsIn, usedIn, type Facts } from "./advice";
import { noteOf, type ChatMemory } from "./memory";
import type { SpeechLang } from "./speech";
import { isMostlyDamaged, runTool, stepOf, TOOLS, type AgentShop } from "./tools";

/** What the chat can put under the answer. Each one is a screen or a card the web app already has. */
export const SHOW = ["none", "problem", "plan", "result", "activity", "helpers", "upload", "complaint", "drilldown"] as const;
export type Show = (typeof SHOW)[number];

export interface AgentAsked {
  question: string;
  lang: SpeechLang;
  /** This conversation so far, oldest first. An answer still has its blanks. */
  before: { said: string; answer: string }[];
  shop: AgentShop;
  memory: ChatMemory;
  /** Told about each step as it starts, for the seller to read. */
  onStep?: (text: string) => void;
}

export interface AgentAnswer {
  answer: string;
  values: Record<string, string>;
  /** What it did, in order. */
  steps: string[];
  show: Show;
  /** What Drilldown should look into, when `show` is "drilldown". */
  dig?: string;
  /** Questions the seller may want to ask next. */
  next: string[];
  /** Something to remember, already checked. */
  note: string | null;
  forget: string[];
}
/** Null when Gemini found no words that may be shown. */
export type Agent = (asked: AgentAsked) => Promise<AgentAnswer | null>;

const WAIT_MS = 40_000; // someone is waiting for an answer
/** Another step is only worth it while the seller is still likely to be there. */
const TIME_FOR_ANOTHER_MS = 6_000;
const MAX_TURNS = 5;
const MAX_LOOKS = 4;
const MAX_NEXT = 60;
export const REWRITING = "Checking the words again";

const SCHEMA = {
  type: "object",
  properties: {
    look: { type: "array", items: { type: "string", enum: Object.keys(TOOLS) } },
    order_number: { type: "string" },
    answer: { type: "string" },
    show: { type: "string", enum: [...SHOW] },
    dig: { type: "string" },
    next: { type: "array", items: { type: "string" } },
    remember: { type: "string" },
    forget: { type: "array", items: { type: "string" } },
  },
} as const;

/** Sentences that say what would happen, or that it didn't, are fine. */
const NOT_YET = /\b(?:if|once|until|after|when|before|not|never|nothing|no)\b|n['’]t\b|अगर|यदि|जब|बाद|नहीं|पहले/i;
const PLAN_STARTED = /\b(?:plan|test|trial)\b[^.?!।]{0,30}\b(?:has|have|is|was|been)\s+(?:now |already |been )*(?:started|approved|running)\b|(?:प्लान|टेस्ट)[^.?!।]{0,30}(?:शुरू हो (?:गय|चुक)|मंज़ूर हो)/i;
const COMPLAINT_SENT = /\b(?:complaint|dispute)\b[^.?!।]{0,30}\b(?:has|have|is|was|been)\s+(?:now |already |been )*(?:filed|sent|submitted)\b|शिकायत[^.?!।]{0,30}(?:दर्ज हो (?:गई|चुकी)|भेज दी)/i;

/** Words that claim something happened that didn't. */
export function untrueIn(answer: string, shop: Pick<AgentShop, "ticket" | "complaint">): string[] {
  const says = (re: RegExp) => answer.split(/(?<=[.?!।])\s*/).some((s) => re.test(s) && !NOT_YET.test(s));
  return [
    ...(!shop.ticket && says(PLAN_STARTED) ? ["The seller hasn't said yes to the plan, so don't say it started"] : []),
    ...(shop.complaint?.state !== "filed" && says(COMPLAINT_SENT) ? ["The complaint wasn't filed, so don't say it was"] : []),
  ];
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
const digits = (s: string) => s.match(/\d+/g) ?? [];

/** Questions for the seller to tap. Only plain words in their language, so nothing unchecked gets on the screen. */
function nextOf(x: unknown, lang: SpeechLang): string[] {
  const plain = (s: string) => s.length >= 8 && s.length <= MAX_NEXT && !/[\p{N}{}<>₹$%@/]/u.test(s) && /\p{Script=Devanagari}/u.test(s) === (lang === "hi");
  return [...new Set(strings(x).map((s) => s.trim()).filter(plain))].slice(0, 2);
}

function standing({ ticket, isUpload, drilldown, engine }: AgentShop): string {
  return [
    isUpload ? "The seller is looking at their own uploaded sheets." : `The seller is looking at a sample shop. It sells: ${engine.ds.sku.title}.`,
    ticket ? "They said yes to the plan." : "They haven't said yes to the plan.",
    // Always told, because Gemini may answer about the smaller box without looking anything up.
    ...(engine.checks.returnJumps.some(isMostlyDamaged) ? ["Returns jumped in one delivery area, and most of those orders came back damaged. A smaller box leaves less room for padding, so when the smaller box or broken items come up, look up checks and suggest checking the padding first."] : []),
    drilldown.length ? `Drilldown, another AI agent, can look deeper into: ${drilldown.join(", ")}.` : "Drilldown can't be asked now.",
  ].join(" ");
}

export function geminiAgent(gemini: JsonAsker, system: string, now: () => number = Date.now): Agent {
  const tools = Object.entries(TOOLS).map(([id, about]) => `- ${id}: ${about}`).join("\n");
  return async ({ question, lang, before, shop, memory, onStep }) => {
    const facts: Facts = factsFor(shop.engine);
    const found: string[] = [];
    const steps: string[] = [];
    const looked = new Set<string>();
    let wrong: string[] = [];
    const step = (text: string) => {
      if (steps.at(-1) === text) return;
      steps.push(text);
      onStep?.(text);
    };
    const deadline = now() + WAIT_MS;
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const last = turn === MAX_TURNS - 1 || deadline - now() < 2 * TIME_FOR_ANOTHER_MS;
      const prompt = [
        `Lookups:\n${tools}`,
        `Where things stand: ${standing(shop)}`,
        `Language for answer, next and remember: ${lang === "hi" ? "Hindi" : "English"}`,
        ...(memory.notes.length ? [`What the seller told you on earlier visits, as JSON:\n${JSON.stringify(memory.notes.map((n) => n.text))}`] : []),
        ...(memory.asked.length ? [`What was asked in this shop before, oldest first, as JSON:\n${JSON.stringify(memory.asked.map((x) => ({ on: x.at.slice(0, 10), said: x.said })))}`] : []),
        ...(before.length ? [`This conversation so far, as JSON. Blanks in it may need a new lookup:\n${JSON.stringify(before)}`] : []),
        `Blanks you can use, with what will stand in each:\n${Object.entries(facts).map(([key, f]) => `- {${key}}: ${f.about}: ${f.value}`).join("\n")}`,
        ...(found.length ? [`What your lookups found:\n${found.join("\n")}`] : []),
        `The seller's words, as JSON:\n${JSON.stringify(question)}`,
        ...(wrong.length ? [`Your last answer can't be used. Fix this:\n${wrong.map((w) => `- ${w}`).join("\n")}`] : []),
        ...(last ? ["Answer now, with what you have. Leave look empty."] : []),
      ].join("\n\n");
      const { raw } = await gemini.ask({ system, prompt, schema: SCHEMA, deadline });
      const x = (raw ?? {}) as Record<string, unknown>;

      // An order's number has to be one that was said or looked up, never one that was made up.
      const number = typeof x.order_number === "string" ? x.order_number.slice(0, 60) : "";
      const known = new Set(digits([question, ...before.map((b) => b.said), ...Object.values(facts).map((f) => f.value)].join(" ")).map(Number));
      const wanted = last ? [] : [...new Set(strings(x.look))].filter((id) => Object.hasOwn(TOOLS, id) && !looked.has(id === "order" ? `order:${number}` : id)).slice(0, MAX_LOOKS);
      let ran = 0;
      wrong = [];
      for (const id of wanted) {
        if (id === "order" && !(digits(number).length && digits(number).every((n) => known.has(Number(n))))) {
          wrong.push("Only look up an order whose number the seller said. If they didn't, ask for it");
          continue;
        }
        looked.add(id === "order" ? `order:${number}` : id);
        step(stepOf(id));
        const res = runTool(id, number, shop);
        if (!res) continue;
        Object.assign(facts, res.facts);
        found.push(`- ${id}: ${res.say}`);
        ran++;
      }
      if (ran || wrong.length) continue;

      wrong = [...problemsIn(x.answer, facts, lang, true), ...(typeof x.answer === "string" ? untrueIn(x.answer, shop) : [])];
      if (!wrong.length) {
        const answer = (x.answer as string).trim();
        const dig = shop.drilldown.find((id) => id === x.dig);
        const show = SHOW.find((s) => s === x.show) ?? "none";
        return {
          answer,
          values: usedIn(answer, facts),
          steps: steps.filter((s) => s !== REWRITING),
          show: (show === "drilldown" && !dig) || (show === "complaint" && !shop.complaint) ? "none" : show,
          ...(show === "drilldown" && dig && { dig }),
          next: nextOf(x.next, lang),
          note: noteOf(x.remember, question),
          forget: strings(x.forget).filter((f) => memory.notes.some((n) => n.text === f)),
        };
      }
      if (last || deadline - now() < TIME_FOR_ANOTHER_MS) break;
      step(REWRITING);
    }
    return null;
  };
}
