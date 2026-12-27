// Follows the complaint that TriageAgent prepares. Used by the result screen and by the helper.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "./api";
import { follow as watch, unfollow } from "./follow";
import type { Dispute, DisputeView } from "./types";

const working = (d: Dispute | null | undefined) => d?.state === "asking" || d?.state === "filing";
const MAX_MISSES = 6;
/** Tells the other place that shows the complaint to look again. */
const CHANGED_EVENT = "marginloop:dispute-changed";

/** `onFinished` runs when TriageAgent finishes something that was being waited for. */
export function useDispute(onFinished?: (d: Dispute | null) => void) {
  const [view, setView] = useState<DisputeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ask" | "approve" | "reject" | null>(null);
  const following = useRef<AbortController | null>(null);
  const me = useRef({});

  /** Reads the dispute, and keeps asking while TriageAgent works. Picks up again after a refresh. */
  const follow = useCallback(async (from?: DisputeView) => {
    following.current?.abort();
    const stop = (following.current = new AbortController());
    let v = from;
    let watched = false;
    if (v) setView(v);
    for (let misses = 0; !v || working(v.dispute); ) {
      try {
        watched ||= working(v?.dispute);
        v = await api.get<DisputeView>(`/api/dispute?waitMs=${v ? 20_000 : 0}`, stop.signal);
        misses = 0;
        if (stop.signal.aborted) return;
        setError(null);
        setView(v);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (!(e instanceof ApiError) || !e.passing || ++misses > MAX_MISSES) return setError(messageOf(e));
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** misses, 15_000)));
        if (stop.signal.aborted) return;
      }
    }
    if (watched) onFinished?.(v.dispute);
  }, [onFinished]);

  useEffect(() => {
    void follow();
    const look = (e: Event) => (e as CustomEvent).detail !== me.current && void follow();
    window.addEventListener(CHANGED_EVENT, look);
    return () => {
      window.removeEventListener(CHANGED_EVENT, look);
      following.current?.abort();
    };
  }, [follow]);

  const send = async (what: "ask" | "approve" | "reject", url: string, body?: unknown) => {
    setBusy(what);
    setError(null);
    if (what === "approve") watch("complaint"); // the answer to this one only comes once it's filed
    try {
      const started = await api.post<DisputeView>(url, body);
      void follow(started);
      if (what === "ask" && working(started.dispute)) watch("complaint");
      window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: me.current }));
    } catch (e) {
      if (what === "approve") unfollow();
      await follow(); // another tab may have decided already, so show where it really is
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };
  const retry = () => {
    setError(null);
    void follow();
  };
  return { view, error, busy, send, retry };
}
