// What happened in this shop, newest first: when, and who did it. The server writes the list as things happen.

import { useState } from "react";
import { dayName, timeOfDay } from "../format";
import { t, tr } from "../i18n";
import { Elapsed, useLive } from "../live";
import type { ActivityEntry } from "../types";
import { RowBones, Spinner } from "./loading";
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

const FIRST = 30;

/** What the helpers are doing right now, with each step as it happens. */
export function WorkingNowCard() {
  const { working } = useLive();
  if (!working.length) return null;
  return (
    <section className="card working-now" role="status">
      <h2>{t("Working right now")}</h2>
      <ul>
        {working.map((w) => (
          <li key={w.id}>
            <span className="log-mark"><Icon name={WHO[w.who].icon} /></span>
            <div>
              <p className="log-who"><b>{t(WHO[w.who].name)}</b> <Elapsed since={w.startedAt} /></p>
              <p><Spinner /> {tr(w.text)}</p>
              {w.steps && w.steps.length > 0 && <ol className="so-far">{w.steps.map((step, i) => <li key={i}>{tr(step)}</li>)}</ol>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** For the screens where the list itself isn't open. */
export function WorkingStrip() {
  const { working } = useLive();
  const w = working[0];
  return w ? <a className="working-strip" href="#activity"><Spinner /> <span>{tr(w.text)}</span></a> : null;
}

/** The menu's line under "Activity". */
export function ActivityNote() {
  const { working, unseen } = useLive();
  const w = working[0];
  return <small>{w ? <><i className="live-dot" /> {t("{who} is working", { who: WHO[w.who].name })}</> : unseen > 0 ? <b className="unseen">{t("{n} new", { n: unseen })}</b> : t("What happened")}</small>;
}

export function ActivitySection({ isUpload }: { isUpload: boolean }) {
  const { entries, error, fresh, retry } = useLive();
  const [show, setShow] = useState<Show>("all");
  const [most, setMost] = useState(FIRST);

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
      {error ? (
        <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={retry}>{t("Try again")}</button></p>
      ) : (
        <p className="live-now"><i className="live-dot" /> <b>{t("Live")}</b> {t("New things show up here by themselves.")}</p>
      )}
      <WorkingNowCard />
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
              <li key={e.id} className={`${e.tone}${fresh.has(e.id) ? " fresh" : ""}`}>
                <span className="log-mark"><Icon name={e.tone === "problem" ? "alert" : WHO[e.who].icon} /></span>
                <div>
                  <p className="log-who">
                    <b>{t(WHO[e.who].name)}</b>
                    <time dateTime={e.at}>{timeOfDay(e.at)}</time>
                    {fresh.has(e.id) && <span className="badge info">{t("New")}</span>}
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
