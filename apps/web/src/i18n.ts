// Every sentence on screen goes through here, with its numbers put in afterwards.
// The English sentence is its own key, so a missing translation can only fall back to English.
//   t()    a sentence written in this app, with {placeholders} for its values
//   tr()   a finished English sentence from the server. It's matched to a known one, and its values are copied over as they are
//   learn()  sentences an AI wrote, once the server has translated them and checked their numbers

import { useSyncExternalStore } from "react";
import { hi } from "./lang/hi";

export type Vars = Record<string, string | number>;
export type Dictionary = Record<string, string>;

/** Named in their own script, so everyone can find theirs. */
export const LANGUAGES = { en: "English", hi: "हिन्दी" } as const;
export type Lang = keyof typeof LANGUAGES;
/** What the seller reads while the language changes, in the language that's coming. */
export const SWITCHING: Record<Lang, { title: string; wait: string }> = {
  en: { title: "Changing the app to English", wait: "One moment…" },
  hi: { title: "ऐप की भाषा हिन्दी हो रही है", wait: "एक पल रुकिए…" },
};
const DICTIONARIES: Partial<Record<Lang, Dictionary>> = { hi };

const LANG_KEY = "marginloop.lang";
const isLang = (x: unknown): x is Lang => typeof x === "string" && x in LANGUAGES;

function firstChoice(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (isLang(saved)) return saved;
  } catch {
    /* storage is blocked */
  }
  const wanted = typeof navigator === "undefined" ? [] : (navigator.languages ?? []);
  return wanted.map((l) => l.slice(0, 2)).find(isLang) ?? "en";
}

let lang: Lang = firstChoice();
let version = 0;
const listeners = new Set<() => void>();
const learned = new Map<string, string>(); // "hi:English text" → its translation

function changed() {
  version++;
  if (typeof document !== "undefined") document.documentElement.lang = lang === "en" ? "en-IN" : lang;
  for (const l of listeners) l();
}

export const currentLang = () => lang;
export function setLang(next: Lang) {
  lang = next;
  try {
    localStorage.setItem(LANG_KEY, next);
  } catch {
    /* it lasts until the page closes */
  }
  changed();
}

/** Tells the screen that covers the app while its language changes. */
let onSwitch: (to: Lang) => void = () => {};
export const whenSwitching = (tell: (to: Lang) => void) => void (onSwitch = tell);
/** The seller chose another language. */
export function switchLang(next: Lang) {
  if (next === lang) return;
  onSwitch(next);
  setLang(next);
}

/** Redraws the caller when the language changes, or when a new translation arrives. */
export function useLang(): Lang {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return lang;
}

export function learn(items: { from: string; to: string | null }[], into: Lang = lang) {
  for (const { from, to } of items) if (to) learned.set(`${into}:${from}`, to);
  changed();
}

/** For dates. Digits stay 0 to 9, as on Indian bills, marketplaces and payment apps. */
export const locale = () => (lang === "en" ? "en-IN" : `${lang}-IN-u-nu-latn`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = /^(\d{1,2} )?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})$/;

/** "Sep 2026" in the chosen language. Anything else comes back unchanged. */
function month(text: string): string {
  const m = MONTH.exec(text);
  if (!m || lang === "en") return text;
  const name = new Date(2026, MONTHS.indexOf(m[2]!), 1).toLocaleDateString(locale(), { month: "long" });
  return `${m[1] ?? ""}${name} ${m[3]}`;
}

const fill = (text: string, vars: Vars) => text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? month(String(vars[name])) : whole));

/** t("You earn {amount} less", { amount: "₹60.80" }) */
export function t(text: string, vars: Vars = {}): string {
  return fill(DICTIONARIES[lang]?.[text] ?? text, vars);
}

/** Ends a sentence that is put together from parts. */
export const stop = () => (lang === "hi" ? "।" : ".");

/** The translated sentence before its values go in, for sentences that hold a link or a tappable word. */
export const template = (text: string): string => DICTIONARIES[lang]?.[text] ?? text;

/** Values that are names or the seller's own words. They're copied, never translated. */
const AS_IS = new Set(["file", "column", "value", "id", "product", "name"]);

/** Values with one possible shape, so even a short sentence around them can be recognised safely. */
const SHAPES: Record<string, string> = { n: "([\\d.,]+)", row: "([\\d.,]+)", file: "(.+?\\.(?:xlsx|csv))", why: "(.+)", month: "((?:\\d{1,2} )?[A-Z][a-z]{2} \\d{4})" };

interface Pattern {
  re: RegExp;
  names: string[];
  to: string;
}
const patterns = new Map<Lang, Pattern[]>();

function patternsFor(l: Lang): Pattern[] {
  let list = patterns.get(l);
  if (!list) {
    const letters = (s: string) => s.replace(/\{\w+\}/g, "").replace(/[^A-Za-z]/g, "").length;
    list = Object.entries(DICTIONARIES[l] ?? {})
      .filter(([from]) => from.includes("{") && (letters(from) >= 8 || [...from.matchAll(/\{(\w+)\}/g)].every((m) => m[1]! in SHAPES))) // others would match too much
      .sort(([a], [b]) => letters(b) - letters(a)) // the most exact sentence wins
      .map(([from, to]) => {
        const names: string[] = [];
        const re = from
          .split(/\{(\w+)\}/)
          .map((part, i) => (i % 2 ? (names.push(part), SHAPES[part] ?? "(.+?)") : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
          .join("");
        return { re: new RegExp(`^${re}$`, "s"), names, to };
      });
    patterns.set(l, list);
  }
  return list;
}

/** One known sentence, or null. */
function known(text: string, depth: number): string | null {
  const exact = learned.get(`${lang}:${text}`) ?? DICTIONARIES[lang]?.[text];
  if (exact !== undefined) return exact;
  const m = month(text);
  if (m !== text) return m;
  if (depth > 2) return null;
  for (const p of patternsFor(lang)) {
    const found = p.re.exec(text);
    if (!found) continue;
    const vars: Vars = {};
    let whole = true;
    p.names.forEach((name, i) => {
      const value = found[i + 1]!;
      const inside = AS_IS.has(name) ? { text: value, whole: true } : translate(value, depth + 1);
      // A value never runs into the next sentence, and a whole clause can't stay in English unnoticed.
      if (name === "why" ? !inside.whole : (name === "name" || !AS_IS.has(name)) && value.search(BREAK) >= 0) whole = false;
      vars[name] = inside.text;
    });
    if (whole) return fill(p.to, vars);
  }
  return null;
}

/** Where one sentence may end and the next begin. */
const BREAK = /(?<=[.?!])\s+(?=[A-Z0-9₹"“…])/g;

/** Translates a run of sentences. `whole` is false when some of it had to stay in English. */
function translate(text: string, depth: number): { text: string; whole: boolean } {
  const one = known(text, depth);
  if (one !== null) return { text: one, whole: true };
  const breaks = [...text.matchAll(BREAK)];
  // The longest known beginning first, because some known texts are several sentences long.
  for (const b of [...breaks].reverse()) {
    const start = known(text.slice(0, b.index), depth);
    if (start === null) continue;
    const rest = translate(text.slice(b.index + b[0].length), depth);
    return { text: `${start} ${rest.text}`, whole: rest.whole };
  }
  const first = breaks[0];
  if (!first) return { text, whole: false };
  return { text: `${text.slice(0, first.index)} ${translate(text.slice(first.index + first[0].length), depth).text}`, whole: false };
}

/** A finished sentence from the server, in the seller's language as far as it's known. */
export function tr(text: string, depth = 0): string {
  return lang === "en" || !text ? text : translate(text, depth).text;
}

/** False when part of the text would still show in English. */
export const isTranslated = (text: string): boolean => lang === "en" || !text || translate(text, 0).whole;
