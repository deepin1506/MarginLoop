// Puts sentences an AI wrote into the seller's language. The app's own sentences are translated in advance, in the web app.
// A translation is shown only when every number and code in a sentence is also in its translation, and nothing was added.

import { z } from "zod";
import type { GeminiJson } from "./llm/gemini-json";
import { LlmError } from "./llm/errors";

export const TRANSLATION_LANGUAGES = { hi: "Hindi" } as const;
export type TranslationLang = keyof typeof TRANSLATION_LANGUAGES;
export const isTranslationLang = (x: unknown): x is TranslationLang => typeof x === "string" && Object.hasOwn(TRANSLATION_LANGUAGES, x);

export interface Translated {
  from: string;
  /** Null when there's no translation that passed the check. The seller then reads the English. */
  to: string | null;
}

/** Same length and order as the sentences it was given. */
export type TranslateSentences = (sentences: string[], language: string, code?: TranslationLang) => Promise<string[]>;

const CODE = /[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*[-_][A-Za-z0-9]*[A-Z0-9][A-Za-z0-9]*/g;
const NUMBER = /([-−]\s?)?(₹\s?)?(\d[\d,]*(?:\.\d+)?)(\s?%)?/g;
/** The ten digits of each Indian script, as 0 to 9. */
const plainDigits = (s: string) => s.replace(/[०-९০-৯૦-૯௦-௯౦-౯]/g, (d) => String((d.codePointAt(0)! - 0x0966) % 0x80));
const isCode = (s: string) => /\d/.test(s) || s === s.toUpperCase();

/** Every number and code in a text, sorted, so two texts can be compared whatever their word order. */
export function factsIn(text: string): string[] {
  const facts: string[] = [];
  const rest = plainDigits(text).replace(CODE, (code) => (isCode(code) ? (facts.push(code), " ") : code));
  for (const [, minus, rupee, digits, percent] of rest.matchAll(NUMBER)) {
    facts.push(`${minus ? "-" : ""}${rupee ? "₹" : ""}${Number(digits!.replace(/,/g, ""))}${percent ? "%" : ""}`);
  }
  return facts.sort();
}

/** Words for "guaranteed" and "certain", which no draft may use in English either. */
const PROMISE = /गारंटी|गारन्टी|पक्क|निश्चित/;

export function faithful(from: string, to: string): boolean {
  if (!to.trim() || to.length > from.length * 3 + 40) return false;
  if (PROMISE.test(to) || /https?:|www\.|[<>`]/.test(to)) return false;
  return JSON.stringify(factsIn(from)) === JSON.stringify(factsIn(to));
}

/** The sentences at even places, and the spaces, line breaks and list marks between them at odd ones, so a list stays a list. */
const piecesOf = (text: string) => text.split(/((?<=[.?!])[ \t]+(?=[A-Z0-9₹"“])|\s*\n\s*(?:[-•*]\s+)?)/);
const sentencesOf = (text: string) => piecesOf(text).filter((p, i) => i % 2 === 0 && p.trim());
const MAX_KEPT = 500;

export class Translations {
  private readonly kept = new Map<string, string>();
  private readonly running = new Map<string, Promise<Translated[]>>();

  constructor(
    private readonly ask: TranslateSentences | undefined,
    private readonly onError: (err: unknown) => void = () => {},
  ) {}

  /** Asking twice for the same text, at the same time or later, uses Gemini once. */
  translate(texts: string[], lang: TranslationLang): Promise<Translated[]> {
    const key = JSON.stringify([lang, texts]);
    let job = this.running.get(key);
    if (!job) {
      job = this.run([...new Set(texts)], lang).finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    return job;
  }

  private async run(texts: string[], lang: TranslationLang): Promise<Translated[]> {
    const key = (sentence: string) => `${lang}:${sentence}`;
    const all = [...new Set(texts.flatMap(sentencesOf))];
    // A second try only for the sentences that failed the check.
    for (let i = 0; i < 2 && this.ask; i++) {
      const missing = all.filter((s) => !this.kept.has(key(s)));
      if (!missing.length) break;
      try {
        const answers = await this.ask(missing, TRANSLATION_LANGUAGES[lang], lang);
        if (answers.length !== missing.length) continue; // it can't be told which is which
        missing.forEach((s, n) => faithful(s, answers[n]!) && this.keep(key(s), answers[n]!.trim()));
      } catch (err) {
        this.onError(err);
        break; // Gemini calls already have their own retries
      }
    }
    return texts.map((from) => {
      const parts = piecesOf(from).map((p, i) => (i % 2 || !p.trim() ? p : this.kept.get(key(p))));
      return { from, to: parts.every((p) => p !== undefined) ? parts.join("") : null };
    });
  }

  private keep(key: string, text: string) {
    if (this.kept.size >= MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
    this.kept.set(key, text);
  }
}

const SCHEMA = {
  type: "object",
  properties: { translations: { type: "array", items: { type: "string" }, description: "One translation per sentence, in the same order." } },
  required: ["translations"],
} as const;
const Answer = z.object({ translations: z.array(z.string()) });

export function geminiSentences(gemini: GeminiJson, system: string): TranslateSentences {
  return async (sentences, language) => {
    const { raw } = await gemini.ask({
      system,
      prompt: `Translate these ${sentences.length} sentences into ${language}.\n\`\`\`json\n${JSON.stringify(sentences, null, 1)}\n\`\`\``,
      schema: SCHEMA,
    });
    const answer = Answer.safeParse(raw);
    if (!answer.success) throw new LlmError("bad_request", "Gemini's translation couldn't be read.");
    return answer.data.translations;
  };
}
