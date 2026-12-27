// Asks Drilldown a question and follows it until there's an answer. Used by the card on the problem screen and by the helper.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "./api";
import { follow as watch } from "./follow";
import type { ExplanationsView } from "./types";

const MAX_MISSES = 6;
/** Short, so each new step shows up soon after it happens. */
const WAIT_MS = 1500;
/** Tells every other place that shows Drilldown's answers to look again. */
const ASKED_EVENT = "marginloop:asked-drilldown";

const busy = (v: ExplanationsView | undefined) => v?.questions.some((q) => q.explanation?.state === "asking") ?? false;

/** `onFinished` runs when an answer arrives that was being waited for. */
export function useExplain(onFinished?: () => void) {
  const [view, setView] = useState<ExplanationsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const following = useRef<AbortController | null>(null);
  const me = useRef({});

  /** Reads where every question stands, and keeps reading while Drilldown works. Picks up again after a refresh. */
  const follow = useCallback(async (from?: ExplanationsView) => {
    following.current?.abort();
    const stop = (following.current = new AbortController());
    let v = from;
    if (v) setView(v);
    let watched = busy(v);
    for (let misses = 0; !v || busy(v); ) {
      try {
        v = await api.get<ExplanationsView>(`/api/explain?waitMs=${v ? WAIT_MS : 0}`, stop.signal);
        if (stop.signal.aborted) return;
        misses = 0;
        watched ||= busy(v);
        setError(null);
        setView(v);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (!(e instanceof ApiError) || !e.passing || ++misses > MAX_MISSES) return setError(messageOf(e));
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** misses, 15_000)));
        if (stop.signal.aborted) return;
      }
    }
    if (watched) onFinished?.();
  }, [onFinished]);

  useEffect(() => {
    void follow();
    const look = (e: Event) => (e as CustomEvent).detail !== me.current && void follow();
    window.addEventListener(ASKED_EVENT, look);
    return () => {
      window.removeEventListener(ASKED_EVENT, look);
      following.current?.abort();
    };
  }, [follow]);

  const ask = async (question: string, again = false) => {
    setSending(question);
    setError(null);
    try {
      const started = await api.post<ExplanationsView>("/api/explain", { question, again });
      void follow(started);
      if (busy(started)) watch("question");
      window.dispatchEvent(new CustomEvent(ASKED_EVENT, { detail: me.current }));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSending(null);
    }
  };
  const retry = () => {
    setError(null);
    void follow();
  };
  return { view, error, sending, ask, retry };
}
