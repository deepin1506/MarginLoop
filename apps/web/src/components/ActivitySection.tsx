// What happens in this shop: the three agents, then one card per job with each step, who does it, and when.
// The server puts the cards together from its records (jobs.ts), and live.tsx keeps them fresh.

import { Fragment, useState } from "react";
import { clockTime, dayName, timeOfDay } from "../format";
import { t, tr } from "../i18n";
import { Elapsed, useLive } from "../live";
import type { ActivityEntry, Board, Job, JobStep } from "../types";
import { RowBones, Spinner } from "./loading";
import { isSavedDemo, SavedMark } from "../saved";
import { InMyLanguage } from "./language";
import { Icon, PageHead, type IconName } from "./ui";

const FIRST = 30;

const WHO: Record<ActivityEntry["who"], { name: string; icon: IconName }> = {
  seller: { name: "You", icon: "person" },
  marginloop: { name: "MarginLoop", icon: "verify" },
  gemini: { name: "Gemini", icon: "bulb" },
  triageagent: { name: "TriageAgent", icon: "receipt" },
  drilldown: { name: "Drilldown", icon: "analyze" },
};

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

const TEAM = {
  marginloop: { name: "MarginLoop", icon: "verify", job: "Does the maths and checks every number" },
  drilldown: { name: "Drilldown", icon: "analyze", job: "Finds out why a number changed" },
  triageagent: { name: "TriageAgent", icon: "receipt", job: "Writes and files your complaints" },
} as const satisfies Record<string, { name: string; icon: IconName; job: string }>;
const TEAM_STATE: Record<Board["team"][number]["state"], string> = { awake: "Awake", resting: "Resting. It wakes up when you ask.", saved: "Saved answers", off: "Not connected yet" };

/** The three agents, and which of them is at work. Gemini's writing counts for the agent that asked for it. */
function Team({ board }: { board: Board }) {
  const { working } = useLive();
  const busy = (id: keyof typeof TEAM) => (id === "marginloop" ? working.some((w) => w.who === "gemini" || w.who === "marginloop") : working.some((w) => w.who === id));
  const others = new Map(board.team.map((a) => [a.id, a]));
  return (
    <ul className="team" aria-label={t("Your three agents")}>
      {(Object.keys(TEAM) as (keyof typeof TEAM)[]).map((id) => {
        const other = id === "marginloop" ? undefined : others.get(id);
        if (id !== "marginloop" && !other) return null; // uploaded sheets never go to them
        const works = busy(id);
        return (
          <li key={id} className={works ? "busy" : undefined}>
            <span className="log-mark"><Icon name={TEAM[id].icon} /></span>
            <div>
              <b>{t(TEAM[id].name)}</b>
              <p className="muted">{t(TEAM[id].job)}</p>
              <p className={`team-state ${works ? "now" : (other?.state ?? "awake")}`}>{works ? <Spinner /> : <i aria-hidden />} {works ? t("Working now") : other ? t(TEAM_STATE[other.state]) : t("Ready")}</p>
              {other?.url && <a href={other.url} target="_blank" rel="noopener noreferrer">{t("Open {name}", { name: TEAM[id].name })} <span aria-hidden>↗</span></a>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const JOB_ICON: Record<Job["kind"], IconName> = { question: "help", complaint: "rupee", plan: "box" };
const JOB_OPEN: Record<Job["page"], string> = { analyze: "See the answer", plan: "See the plan", verify: "See the result" };

/** Who the job went through, in order: You → MarginLoop → Drilldown → Gemini → … */
function Path({ steps }: { steps: JobStep[] }) {
  const reached = steps.filter((s) => s.state !== "next");
  const names = reached.filter((s, i) => s.who !== reached[i - 1]?.who);
  return (
    <p className="job-path">
      {names.map((s, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden>→</span>}
          <span className="who">{t(WHO[s.who].name)}</span>
        </Fragment>
      ))}
    </p>
  );
}

function JobCard({ job, open }: { job: Job; open: boolean }) {
  const { ahead } = useLive();
  const at = job.steps.findIndex((s) => s.state === "now");
  const seconds = Math.max(1, Math.round((Date.parse(job.updatedAt) - Date.parse(job.startedAt)) / 1000));
  const active = job.state === "running" || job.state === "waiting";
  const steps = (
    <ol className="job-steps">
      {job.steps.map((s, i) => (
        <li key={i} className={`${s.state}${s.state === "now" && s.who === "seller" ? " yours" : ""}`} aria-current={s.state === "now" ? "step" : undefined}>
          <span className="job-dot">{s.state === "now" && s.who !== "seller" ? <Spinner /> : <span aria-hidden>{s.state === "done" ? "✓" : s.state === "problem" ? "✕" : s.state === "now" ? "!" : ""}</span>}</span>
          <span className="who">{t(WHO[s.who].name)}</span>
          <span className="job-what">{tr(s.text)}{s.note && <small>{tr(s.note)}</small>}</span>
          {s.state === "now" && s.who !== "seller" && s.at ? <Elapsed since={Date.parse(s.at) + ahead} /> : s.at && s.state !== "now" ? <time dateTime={s.at}>{clockTime(s.at)}</time> : <span />}
        </li>
      ))}
    </ol>
  );
  return (
    <section className={`card job is-${job.state}`} aria-label={tr(job.title)}>
      <header>
        <span className="log-mark"><Icon name={JOB_ICON[job.kind]} /></span>
        <div>
          <h2>{tr(job.title)}</h2>
          <p className="muted small">{dayName(job.startedAt)}, {timeOfDay(job.startedAt)}</p>
        </div>
        <span className={`badge ${{ running: "info", waiting: "warn", done: "ok", stopped: "info", problem: "bad" }[job.state]}`} role="status">
          {job.state === "running" ? t("Step {n} of {all}", { n: at + 1, all: job.steps.length })
            : job.state === "waiting" ? t("Waiting for you")
            : job.state === "stopped" ? t("You said no")
            : job.state === "problem" ? t("Didn't work")
            : job.kind === "question" && seconds < 600 ? t("Done in {n} s", { n: seconds }) : t("Done")}
        </span>
      </header>
      <Path steps={job.steps} />
      {active && steps}
      {job.answer && (
        <InMyLanguage of={{ kind: "explanation", id: job.answer.of }} texts={[job.answer.text]} note={t("Drilldown answered in English. This says the same thing.")}>
          {(english) => <blockquote className="agent-quote"><p>{english ? job.answer!.text : tr(job.answer!.text)}</p></blockquote>}
        </InMyLanguage>
      )}
      {job.result && <p className="job-result">{tr(job.result)} {job.kind === "question" && <SavedMark of="drilldown" />}{job.kind === "complaint" && <SavedMark of="triageagent" />}</p>}
      {!active && <details open={open || job.state === "problem"}><summary>{t("See each step")}</summary>{steps}</details>}
      <footer>
        {job.state !== "running" && <a className={`button${job.state === "waiting" ? " primary" : ""}`} href={`#${job.page}`}>{job.state === "waiting" ? t("Read it and decide") : t(JOB_OPEN[job.page])}</a>}
        {job.link && <a className="button" href={job.link.url} target="_blank" rel="noopener noreferrer">{job.kind === "question" ? t("See the charts in {name}", { name: job.link.agent }) : t("Watch it in {name}", { name: job.link.agent })} <span aria-hidden>↗</span></a>}
      </footer>
    </section>
  );
}

export function ActivitySection({ isUpload }: { isUpload: boolean }) {
  const { entries, board, error, retry } = useLive();
  const [most, setMost] = useState(FIRST);
  const jobs = board?.jobs ?? [];
  const list = entries ?? [];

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
      {!board && !error && <section className="card"><RowBones rows={5} /></section>}
      <div className={`board${jobs.length ? " has-jobs" : ""}`}>
      {board && <Team board={board} />}
      {board && !jobs.length && (
        <section className="card empty">
          <h2>{t("Nothing here yet")}</h2>
          <p>{t("Ask why a number changed, or read the plan. Each job then gets its own card here, and you can watch it step by step.")}</p>
          <a className="button primary" href="#analyze">{t("See the problem")}</a>
        </section>
      )}
      {jobs.map((job, i) => <JobCard key={job.id} job={job} open={i === 0} />)}
      </div>
      {list.length > 0 && (
        <details className="card log">
          <summary>{t("The full record, line by line ({n})", { n: list.length })}</summary>
          <ol>
            {list.slice(0, most).map((e) => (
              <li key={e.id} className={e.tone}>
                <time dateTime={e.at}>{dayName(e.at)}, {timeOfDay(e.at)}</time>
                <span className="who">{t(WHO[e.who].name)}</span>
                <span>{e.tone === "problem" && <b className="neg">{t("Didn't work")}: </b>}{tr(e.text)}</span>
              </li>
            ))}
          </ol>
          {list.length > most && <button onClick={() => setMost(most + FIRST)}>{t("Show more ({n} left)", { n: list.length - most })}</button>}
          <p className="muted small">{t("What you say or type to the helper isn't written here.")}</p>
        </details>
      )}
    </>
  );
}
