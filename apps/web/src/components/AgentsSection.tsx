// Who works with MarginLoop: the AI helpers inside it, and separate agents it reaches over A2A.
// Only what the server has really read or seen is shown.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageOf } from "../api";
import type { AgentsInfo, LastJob } from "../types";
import { dateTime } from "../format";
import { stop, currentLang, t, tr } from "../i18n";
import { useLive } from "../live";
import { SavedMark } from "../saved";
import { WorkingNowCard } from "./ActivitySection";
import { BusyButton, RowBones, Spinner } from "./loading";
import { PageHead } from "./ui";

type Remote = AgentsInfo["agents"][number];

const HELPERS: Record<AgentsInfo["helpers"][number]["id"], { name: string; job: string; without: string }> = {
  writer: { name: "Ticket writer", job: "Writes the trial ticket. Can't change a figure or approve anything.", without: "Offline template, no AI" },
  checker: { name: "Wording checker", job: "Reads each AI draft for claims the numbers don't support, and can stop it.", without: "Off" },
  columns: { name: "Column finder", job: "Suggests which column is which in your sheets. You confirm each one.", without: "By column name, no AI" },
};

const REMOTE: Record<Remote["id"], { name: string; job: string; waking: string }> = {
  triageagent: { name: "TriageAgent", job: "Prepares shipping disputes for you to approve.", waking: "Waiting for its card. If it was asleep, waking up takes about half a minute." },
  drilldown: { name: "Drilldown", job: "Explains why a number moved, using only totals.", waking: "Waiting for its card. If it was asleep, waking up takes about a minute." },
};

const Last = ({ last, none }: { last: LastJob | null; none: string }) =>
  last ? <>{tr(last.text)}{stop()} <span className="muted">{dateTime(last.at)}</span></> : <span className="muted">{none}</span>;

export function AgentsSection({ active }: { active: boolean }) {
  const [info, setInfo] = useState<AgentsInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setError(null);
    try {
      const quick = await api.get<AgentsInfo>("/api/agents");
      setInfo(quick);
      if (quick.agents.some((a) => !["not_set_up", "saved"].includes(a.status))) {
        setChecking(true);
        let checked = await api.post<AgentsInfo>("/api/agents/check");
        // One request can't wait for the slowest start, so an agent that didn't answer gets one more.
        if (checked.agents.some((a) => a.status === "unreachable")) checked = await api.post<AgentsInfo>("/api/agents/check");
        setInfo(checked);
      }
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setChecking(false);
      running.current = false;
    }
  }, []);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refresh]);
  // When a helper starts or finishes something, "Last job" follows. This doesn't wake the agents.
  const { entries, working } = useLive();
  const news = `${entries?.[0]?.id} ${working.map((w) => w.id)}`;
  useEffect(() => {
    if (active && info && !running.current) api.get<AgentsInfo>("/api/agents").then(setInfo, () => {});
  }, [news]);

  return (
    <>
      <PageHead title={t("Your AI helpers")}>
        {t("Each one does a small job for you. None of them can say yes for you.")}
      </PageHead>
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={() => void refresh()}>{t("Try again")}</button></p>}

      <WorkingNowCard />
      <section className="card">
        <div className="card-head">
          <h2>{t("Helpers from outside")}</h2>
          {info?.agents.some((a) => !["not_set_up", "saved"].includes(a.status)) && <BusyButton onClick={() => void refresh()} busy={checking} busyLabel={t("Checking…")}>{t("Check again")}</BusyButton>}
        </div>
        <p className="muted">{t("MarginLoop talks to these over A2A (Agent2Agent), an open standard. Each agent describes itself on a card that MarginLoop reads from the agent.")}</p>
        {!info && !error && <RowBones rows={4} />}
        <div className="agent-cards">
          {info?.agents.map((a) => <RemoteCard key={a.id} a={a} checking={checking && a.status !== "not_set_up" && a.status !== "saved"} />)}
        </div>
      </section>

      <section className="card">
        <h2>{t("Helpers inside MarginLoop")}</h2>
        {!info && !error && <RowBones rows={3} />}
        <ul className="helpers">
          {info?.helpers.map((h) => (
            <li key={h.id}>
              <div>
                <h3>{t(HELPERS[h.id].name)}</h3>
                <p>{t(HELPERS[h.id].job)}</p>
              </div>
              <dl className="facts">
                <div><dt>{t("Runs on")}</dt><dd>{h.on && h.model ? h.model : t(HELPERS[h.id].without)} {h.on && h.model && h.id !== "columns" && <SavedMark of="plan" />}</dd></div>
                <div><dt>{t("Last job")}</dt><dd><Last last={h.last} none={t("None since MarginLoop last started")} /></dd></div>
              </dl>
            </li>
          ))}
        </ul>
        <p className="muted small">{t("The numbers don't come from any agent. MarginLoop's own code calculates them.")}</p>
      </section>
    </>
  );
}

function RemoteCard({ a, checking }: { a: Remote; checking: boolean }) {
  const connected = a.status === "connected";
  const idle = a.status === "not_set_up" || a.status === "saved";
  return (
    <article className="agent">
      <header>
        <h3>{a.card?.name ?? REMOTE[a.id].name}</h3>
        {checking ? (
          <span className="badge info" role="status"><Spinner /> {t("Checking…")}</span>
        ) : (
          <span className={`badge ${connected ? "ok" : idle ? "info" : "warn"}`} role="status">
            {connected ? `✓ ${t("Connected")}` : a.status === "saved" ? t("Saved answers") : a.status === "not_set_up" ? t("Not connected yet") : t("Not connected")}
          </span>
        )}
      </header>
      {checking && !a.card && <p className="muted">{t(REMOTE[a.id].waking)}</p>}
      {!checking && a.why && <p className="badge warn">{tr(a.why)}</p>}
      {(idle || currentLang() !== "en") && <p>{t(REMOTE[a.id].job)} {a.status === "not_set_up" && t("MarginLoop needs its address and key first.")} {a.status === "saved" && <SavedMark of={a.id} />}</p>}
      {a.card && (
        <div lang="en">
          <p>{a.card.description}</p>
          {a.card.skills.map((s) => (
            <div className="skill" key={s.id}>
              <b>{s.name}</b>
              <p>{s.description}</p>
            </div>
          ))}
        </div>
      )}
      <dl className="facts">
        <div><dt>{t("Last job for you")}</dt><dd><Last last={a.last} none={t("Nothing yet")} /></dd></div>
        {a.host && <div><dt>{t("Address")}</dt><dd className="mono">{a.host}</dd></div>}
        {a.card && <div><dt>{t("Version")}</dt><dd>{a.card.version}, A2A {a.card.protocolVersion}</dd></div>}
        {a.checkedAt && !checking && <div><dt>{t("Checked")}</dt><dd>{dateTime(a.checkedAt)}</dd></div>}
      </dl>
    </article>
  );
}
