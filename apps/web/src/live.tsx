// What's happening, kept fresh on every screen without a refresh: finished things, and what the helpers are doing right now.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, CHANGED_EVENT, messageOf } from "./api";
import { t } from "./i18n";
import type { ActivityEntry, Working } from "./types";

/** Short requests instead of one that stays open, because Cloud Run charges for as long as a request is open. */
const SOON_MS = 1500;
const LATER_MS = 5000;

export type WorkingNow = Working & { startedAt: number };

interface Live {
  /** Newest first. Null until the first answer. */
  entries: ActivityEntry[] | null;
  working: WorkingNow[];
  /** Lines that came in while the page was open. */
  fresh: ReadonlySet<string>;
  /** Lines that came in since the seller last looked at the list. */
  unseen: number;
  error: string | null;
  retry: () => void;
}

const Context = createContext<Live>({ entries: null, working: [], fresh: new Set(), unseen: 0, error: null, retry: () => {} });
export const useLive = () => useContext(Context);

/** `watching`: the list itself is on the screen. */
export function LiveProvider({ watching, children }: { watching: boolean; children: ReactNode }) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [working, setWorking] = useState<WorkingNow[]>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [seen, setSeen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const known = useRef<ActivityEntry[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const busy = useRef(false);
  const again = useRef(false);
  const here = useRef(true);
  const soon = useRef(watching);
  soon.current = watching || working.length > 0;

  const look = useCallback(async () => {
    clearTimeout(timer.current);
    if (busy.current) return void (again.current = true); // something changed while the last look was on its way
    if (document.hidden) return; // coming back looks again
    busy.current = true;
    try {
      const newest = known.current?.[0]?.id;
      const x = await api.get<{ entries: ActivityEntry[] | null; working?: Working[] }>(`/api/activity${newest ? `?after=${encodeURIComponent(newest)}` : ""}`);
      if (!here.current) return;
      if (x.entries) {
        const before = known.current && new Set(known.current.map((e) => e.id));
        if (before) setFresh((all) => new Set([...all, ...x.entries!.filter((e) => !before.has(e.id)).map((e) => e.id)]));
        else setSeen(x.entries[0]?.id ?? "");
        known.current = x.entries;
        setEntries(x.entries);
      }
      const now = Date.now();
      const running = (x.working ?? []).map((w) => ({ ...w, startedAt: now - w.elapsedMs }));
      soon.current ||= running.length > 0;
      setWorking((old) => (old.length || running.length ? running : old));
      setError(null);
    } catch (e) {
      if (here.current) setError(e instanceof ApiError && e.status === 404 ? "MarginLoop was updated but not restarted. Restart it to see this." : messageOf(e));
    } finally {
      busy.current = false;
      if (here.current) {
        const delay = again.current ? 0 : soon.current ? SOON_MS : LATER_MS;
        again.current = false;
        timer.current = setTimeout(() => void look(), delay);
      }
    }
  }, []);

  useEffect(() => {
    here.current = true;
    void look();
    const now = () => void look();
    window.addEventListener(CHANGED_EVENT, now);
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    return () => {
      here.current = false;
      clearTimeout(timer.current);
      window.removeEventListener(CHANGED_EVENT, now);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
  }, [look]);
  useEffect(() => {
    if (!watching) return;
    void look();
  }, [watching, look]);
  const newest = entries?.[0]?.id;
  useEffect(() => {
    if (watching && newest) setSeen(newest);
  }, [watching, newest]);

  const at = entries && seen !== null ? entries.findIndex((e) => e.id === seen) : 0;
  return <Context value={{ entries, working, fresh, unseen: at < 0 ? (entries?.length ?? 0) : at, error, retry: look }}>{children}</Context>;
}

/** "12 seconds", counting up. */
export function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="elapsed">{t("{n} s", { n: Math.max(0, Math.round((Date.now() - since) / 1000)) })}</span>;
}
