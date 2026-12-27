// What happened in this shop, newest first: when, and who did it. The server writes the list as things happen.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageOf } from "../api";
import { dayName, timeOfDay } from "../format";
import { t, tr } from "../i18n";
import type { ActivityEntry } from "../types";
import { RowBones } from "./loading";
import { isSavedDemo } from "../saved";
import { Icon, PageHead, type IconName, type PageId } from "./ui";

const WHO: Record<ActivityEntry["who"], { name: string; icon: IconName }> = {
  seller: { name: "You", icon: "person" },
  marginloop: { name: "MarginLoop", icon: "verify" },
  gemini: { name: "Gemini", icon: "bulb" },
  triageagent: { name: "TriageAgent", icon: "receipt" },
  drilldown: { name: "Drilldown", icon: "analyze" },
};
const TONE: Record<ActivityEntry["tone"], string> = { done: "Done", note: "Good to know", problem: "Didn't work" };
const OPEN: Record<Exclude<PageId, "activity">, string> = { analyze: "See the problem", plan: "See the plan", verify: "See the result", agents: "See your helpers" };

type Show = "all" | "seller" | "helpers" | "problem";
const SHOW: [Show, string][] = [["all", "Everything"], ["seller", "You"], ["helpers", "Helpers"], ["problem", "Didn't work"]];
const fits = (e: ActivityEntry, show: Show) => show === "all" || (show === "problem" ? e.tone === "problem" : show === "seller" ? e.who === "seller" : e.who !== "seller" && e.who !== "marginloop");

const LOOK_AGAIN_MS = 4000;
const FIRST = 30;

export function ActivitySection({ active, isUpload }: { active: boolean; isUpload: boolean }) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [most, setMost] = useState(FIRST);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      setEntries((await api.get<{ entries: ActivityEntry[] }>("/api/activity")).entries);
      setError(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      busy.current = false;
    }
  }, []);
  // Something may be running right now, so the list keeps itself fresh while it's open.
  useEffect(() => {
    if (!active) return;
    void load();
    const timer = setInterval(() => !document.hidden && void load(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [active, load]);

  const fitting = (entries ?? []).filter((e) => fits(e, show));
  const days: [string, ActivityEntry[]][] = [];
  for (const e of fitting.slice(0, most)) {
    const day = dayName(e.at);
    if (days.at(-1)?.[0] === day) days.at(-1)![1].push(e);
    else days.push([day, [e]]);
  }

  return (
    <>
      <PageHead title={t("What happened")}>
        {isUpload ? t("Everything done with your sheets, and by whom. It goes when you close this tab.") : isSavedDemo() ? t("Everything done in this demo, and by whom. It goes when the demo stops.") : t("Everything done in this shop, and by whom. It stays here after you close the app.")}
      </PageHead>
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={() => void load()}>{t("Try again")}</button></p>}
      <div className="log-filter" role="group" aria-label={t("Show")}>
        {SHOW.map(([id, name]) => (
          <button key={id} aria-pressed={show === id} onClick={() => { setShow(id); setMost(FIRST); }}>{t(name)}</button>
        ))}
      </div>
      {!entries && !error && <section className="card"><RowBones rows={5} /></section>}
      {entries && !fitting.length && (
        <section className="card empty">
          <h2>{show === "problem" ? t("Nothing went wrong") : t("Nothing here yet")}</h2>
          <p>{show === "problem" ? t("If something doesn't work, you will see it here, with the reason.") : t("When you or a helper does something, you will see it here.")}</p>
        </section>
      )}
      {days.map(([day, list]) => (
        <section className="card log" key={day}>
          <h2>{day}</h2>
          <ol>
            {list.map((e) => (
              <li key={e.id} className={e.tone}>
                <span className="log-mark"><Icon name={e.tone === "problem" ? "alert" : WHO[e.who].icon} /></span>
                <div>
                  <p className="log-who">
                    <b>{t(WHO[e.who].name)}</b>
                    <time dateTime={e.at}>{timeOfDay(e.at)}</time>
                    {e.tone === "problem" ? <span className="badge bad">{t(TONE.problem)}</span> : <span className="sr-only">{t(TONE[e.tone])}</span>}
                  </p>
                  <p>{tr(e.text)}</p>
                </div>
                {e.page && !(isUpload && e.page === "verify") && <a className="button" href={`#${e.page}`} aria-label={t(OPEN[e.page])}>{t("Open")}</a>}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {fitting.length > most && <button onClick={() => setMost(most + FIRST)}>{t("Show more ({n} left)", { n: fitting.length - most })}</button>}
      <p className="muted small">{t("What you say or type to the helper isn't written here.")}</p>
    </>
  );
}
