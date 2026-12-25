// Who works with MarginLoop: the AI helpers inside it, and separate agents it reaches over A2A.
// Only what the server has really read or seen is shown. A planned agent says so.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageOf } from "../api";
import type { AgentsInfo, LastJob } from "../types";
import { BusyButton, RowBones, Spinner } from "./loading";
import { PageHead } from "./ui";

type Remote = AgentsInfo["agents"][number];

const HELPERS: Record<AgentsInfo["helpers"][number]["id"], { name: string; job: string; without: string }> = {
  writer: { name: "Ticket writer", job: "Writes the trial ticket. Can't change a figure or approve anything.", without: "Offline template, no AI" },
  checker: { name: "Wording checker", job: "Reads each AI draft for claims the numbers don't support, and can stop it.", without: "Off" },
  columns: { name: "Column finder", job: "Suggests which column is which in your sheets. You confirm each one.", without: "By column name, no AI" },
};

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

const Last = ({ last, none }: { last: LastJob | null; none: string }) =>
  last ? <>{last.text}. <span className="muted">{when(last.at)}</span></> : <span className="muted">{none}</span>;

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
      if (quick.agents.some((a) => a.status !== "not_set_up")) {
        setChecking(true);
        setInfo(await api.post<AgentsInfo>("/api/agents/check"));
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

  const triage = info?.agents.find((a) => a.id === "triageagent");
  return (
    <>
      <PageHead title="The agents that work with you">
        Some are part of MarginLoop. Others are separate agents that it asks for help. None of them can approve anything for you.
      </PageHead>
      {error && <p className="badge bad" role="alert">{error} <button className="link" onClick={() => void refresh()}>Try again</button></p>}

      <section className="card">
        <div className="card-head">
          <h2>Separate agents</h2>
          {triage && triage.status !== "not_set_up" && <BusyButton onClick={() => void refresh()} busy={checking} busyLabel="Checking…">Check again</BusyButton>}
        </div>
        <p className="muted">MarginLoop talks to these over A2A (Agent2Agent), an open standard. Each agent describes itself on a card that MarginLoop reads from the agent.</p>
        {!info && !error && <RowBones rows={4} />}
        <div className="agent-cards">
          {triage && <TriageCard a={triage} checking={checking} />}
          {info && (
            <article className="agent planned">
              <header>
                <h3>Drilldown</h3>
                <span className="badge info">Not connected yet</span>
              </header>
              <p>Planned: ask your own questions about these numbers. There is no card to show until it's connected.</p>
            </article>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Inside MarginLoop</h2>
        {!info && !error && <RowBones rows={3} />}
        <ul className="helpers">
          {info?.helpers.map((h) => (
            <li key={h.id}>
              <div>
                <h3>{HELPERS[h.id].name}</h3>
                <p>{HELPERS[h.id].job}</p>
              </div>
              <dl className="facts">
                <div><dt>Runs on</dt><dd>{h.on && h.model ? h.model : HELPERS[h.id].without}</dd></div>
                <div><dt>Last job</dt><dd><Last last={h.last} none="None since MarginLoop last started" /></dd></div>
              </dl>
            </li>
          ))}
        </ul>
        <p className="muted small">The numbers don't come from any agent. MarginLoop's own code calculates them.</p>
      </section>
    </>
  );
}

function TriageCard({ a, checking }: { a: Remote; checking: boolean }) {
  const connected = a.status === "connected";
  return (
    <article className="agent">
      <header>
        <h3>{a.card?.name ?? "TriageAgent"}</h3>
        {checking ? (
          <span className="badge info" role="status"><Spinner /> Checking</span>
        ) : (
          <span className={`badge ${connected ? "ok" : a.status === "not_set_up" ? "info" : "warn"}`} role="status">
            {connected ? "✓ Connected" : a.status === "not_set_up" ? "Not connected yet" : "Not connected"}
          </span>
        )}
      </header>
      {checking && !a.card && <p className="muted">Waiting for its card. If it was asleep, waking up takes about half a minute.</p>}
      {!checking && a.why && <p className="badge warn">{a.why}</p>}
      {a.status === "not_set_up" && <p>Prepares shipping disputes for you to approve. MarginLoop needs its address and key first.</p>}
      {a.card && (
        <>
          <p>{a.card.description}</p>
          {a.card.skills.map((s) => (
            <div className="skill" key={s.id}>
              <b>{s.name}</b>
              <p>{s.description}</p>
            </div>
          ))}
        </>
      )}
      <dl className="facts">
        <div><dt>Last job for you</dt><dd><Last last={a.last} none="Nothing yet" /></dd></div>
        {a.host && <div><dt>Address</dt><dd className="mono">{a.host}</dd></div>}
        {a.card && <div><dt>Version</dt><dd>{a.card.version}, A2A {a.card.protocolVersion}</dd></div>}
        {a.checkedAt && !checking && <div><dt>Checked</dt><dd>{when(a.checkedAt)}</dd></div>}
      </dl>
    </article>
  );
}
