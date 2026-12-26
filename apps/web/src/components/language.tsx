// The language chooser, sentences that hold a link or a tappable word, and AI-written text in the seller's language.

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { currentLang, isTranslated, LANGUAGES, learn, setLang, t, template, useLang, type Lang } from "../i18n";
import { Spinner } from "./loading";

/** say("This is the average for {paid}.", { paid: <Term …/> }). The translation decides where each part goes. */
export function say(text: string, parts: Record<string, ReactNode>): ReactNode {
  return template(text)
    .split(/\{(\w+)\}/)
    .map((piece, i) => <Fragment key={i}>{i % 2 ? parts[piece] : piece}</Fragment>);
}

export function LanguagePicker() {
  const lang = useLang();
  return (
    <label className="language">
      <svg className="icon" viewBox="0 0 24 24" aria-hidden><path d="M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM3.8 9.5h16.4M3.8 14.5h16.4M12 3.5c-5 5-5 12 0 17M12 3.5c5 5 5 12 0 17" /></svg>
      <span className="sr-only">Language · भाषा</span>
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
        {Object.entries(LANGUAGES).map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>)}
      </select>
    </label>
  );
}

/** Big buttons for the first visit, before the seller has read anything. */
export function LanguageButtons() {
  const lang = useLang();
  return (
    <div className="language-buttons" role="group" aria-label="Language · भाषा">
      {Object.entries(LANGUAGES).map(([id, name]) => (
        <button key={id} lang={id} aria-pressed={lang === id} onClick={() => setLang(id as Lang)}>{name}</button>
      ))}
    </div>
  );
}

export type AiText = { kind: "proposal" | "ticket" | "explanation"; id: string } | { kind: "dispute"; id: "" };
type State = "ready" | "asking" | "failed";

/** Gets a translation for text an AI wrote. The app's own sentences need none, so they never wait. */
export function useAiText(of: AiText | null, texts: string[]): { state: State; retry: () => void } {
  const lang = useLang();
  const [tries, setTries] = useState(0);
  const missing = of !== null && !texts.every(isTranslated);
  const key = of && missing ? JSON.stringify([lang, of.kind, of.id, texts]) : null;
  const [failed, setFailed] = useState<string | null>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!key || !of) return void (asked.current = null);
    if (asked.current === `${key}${tries}`) return;
    asked.current = `${key}${tries}`;
    setFailed(null);
    api.post<{ items: { from: string; to: string | null }[] }>("/api/translations", { lang: currentLang(), ...of }).then(
      ({ items }) => {
        learn(items, lang);
        if (!items.length || items.some((i) => !i.to)) setFailed(key);
      },
      () => setFailed(key),
    );
  }, [key, tries]);
  return { state: !key ? "ready" : failed === key ? "failed" : "asking", retry: () => setTries((n) => n + 1) };
}

/**
 * What the seller reads and what gets saved can be in two languages, so this says which is which.
 * `children` draws the text, in English when it's asked to.
 */
export function InMyLanguage({ of, texts, note, children }: { of: AiText | null; texts: string[]; note: string; children: (english: boolean) => ReactNode }) {
  const lang = useLang();
  const [original, setOriginal] = useState(false);
  const { state, retry } = useAiText(of, texts);
  if (lang === "en") return children(true);
  // Never half and half: a sentence in the wrong language in the middle of a plan is easy to miss.
  const english = original || state !== "ready";
  return (
    <>
      {state === "asking" && <p className="muted waiting" role="status"><Spinner /> {t("Putting this into your language…")}</p>}
      {state === "failed" && (
        <p className="badge warn" role="status">
          {t("This text isn't available in your language right now, so it's in English.")} <button className="link" onClick={retry}>{t("Try again")}</button>
        </p>
      )}
      <div lang={english ? "en" : undefined}>{children(english)}</div>
      {state === "ready" && (
        <p className="original muted small">
          {!original && note} <button className="link" onClick={() => setOriginal(!original)}>{original ? t("Back to my language") : t("Read it in English")}</button>
        </p>
      )}
    </>
  );
}
