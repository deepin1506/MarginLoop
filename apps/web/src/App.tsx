import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, currentDataset, messageOf } from "./api";
import { AgentsSection } from "./components/AgentsSection";
import { AnalyzeSection } from "./components/AnalyzeSection";
import { ForecastSection } from "./components/ForecastSection";
import { ScreenSkeleton } from "./components/loading";
import { useSignOut } from "./components/SignInGate";
import { TicketSection } from "./components/TicketSection";
import { useToast } from "./components/toast";
import { Brand, StepIcon, type PageId, type StepId } from "./components/ui";
import { UploadPanel } from "./components/UploadPanel";
import { VerifySection } from "./components/VerifySection";
import { inr } from "./format";
import type { BoxForecast, DatasetInfo, Health, MarginAnalysis, Ticket } from "./types";

interface Loaded {
  health: Health;
  info: DatasetInfo;
  analysis: MarginAnalysis;
  forecast: BoxForecast;
}

const STEP_IDS: StepId[] = ["analyze", "forecast", "ticket", "verify"];
const LABELS: Record<StepId, string> = { analyze: "Analyze", forecast: "Forecast", ticket: "Ticket", verify: "Verify" };
const NEXT: Record<StepId, string> = { analyze: "", forecast: "See what a smaller box saves", ticket: "Draft the trial ticket", verify: "Check if the trial helped" };

const VERIFY_NOTE: Record<Ticket["status"], string> = {
  open: "Ready to check",
  trial_met: "Target met",
  trial_not_met: "Target not met",
  awaiting_settlements: "Waiting for payouts",
};

/** The page in the address, so the back button and links work. */
function usePage(steps: StepId[]): PageId {
  const [hash, setHash] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const onChange = () => setHash(location.hash.slice(1));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash === "agents" ? hash : (steps.find((s) => s === hash) ?? "analyze");
}

export function App() {
  const [data, setData] = useState<Loaded | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const signOut = useSignOut();
  const toast = useToast();
  const latest = useRef(0); // so a slow answer for the old data can't replace the new data

  const load = useCallback(async (): Promise<boolean> => {
    const turn = ++latest.current;
    setData(null);
    setTicket(null);
    setError(null);
    try {
      const [health, info, analysis, forecast, t] = await Promise.all([
        api.get<Health>("/api/health"),
        api.get<DatasetInfo>("/api/dataset"),
        api.get<MarginAnalysis>("/api/analysis"),
        api.get<BoxForecast>("/api/forecast"),
        api.get<{ tickets: Ticket[] }>("/api/tickets"),
      ]);
      if (turn !== latest.current) return false;
      setTicket(t.tickets[0] ?? null);
      setData({ health, info, analysis, forecast });
      return true;
    } catch (e) {
      if (turn !== latest.current) return false;
      if (e instanceof ApiError && e.status === 410 && currentDataset.get()) {
        currentDataset.set(null);
        setNotice("Your upload is no longer available, so this is the demo seller again. Uploads aren't saved.");
        return load();
      }
      setError(messageOf(e));
      return false;
    }
  }, []);
  useEffect(() => {
    void load();
    return () => void latest.current++;
  }, [load]);

  // A failed load tries again by itself once the connection is back.
  useEffect(() => {
    if (!error) return;
    const again = () => void load();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [error, load]);

  const show = (datasetId: string | null) => {
    currentDataset.set(datasetId);
    setNotice(null);
    for (const id of ["gemini", "ticket", "verify", "dispute", "explain"]) toast.dismiss(id); // they were about the other data
    setUploading(false);
    location.hash = "analyze";
    window.scrollTo(0, 0);
    void load().then((ok) => ok && toast.show({ id: "dataset", tone: "ok", text: datasetId ? "Your sheets are in. These are your numbers." : "You're looking at the demo seller again." }));
  };

  const isUpload = data ? data.info.kind === "upload" : currentDataset.get() !== null;
  const steps = isUpload ? STEP_IDS.filter((s) => s !== "verify") : STEP_IDS;
  const step = usePage(steps);

  // A new step starts at its top, with focus on its title.
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>(`#step-${step} h1`)?.focus({ preventScroll: true });
  }, [step]);

  const seller = data?.analysis.seller;
  const change = data?.analysis.waterfall.totalDelta ?? 0;
  const notes: Record<StepId, string> = {
    analyze: data ? `${inr(Math.abs(change))} ${change < 0 ? "less" : "more"} per order` : "",
    forecast: data ? `${inr(data.forecast.savingsPerOrder.total)} saving per order` : "",
    ticket: !data ? "" : ticket ? ticket.ticketId : "No ticket yet",
    verify: !data ? "" : ticket ? VERIFY_NOTE[ticket.status] : "After approval",
  };
  const done = (s: StepId) => (s === "ticket" && !!ticket) || (s === "verify" && ticket?.status === "trial_met");
  const at = steps.findIndex((s) => s === step); // -1 on the Agents screen, which isn't a step
  const next = at < 0 ? undefined : steps[at + 1];
  const back = at < 0 ? undefined : steps[at - 1];

  return (
    <div className={`shell${uploading ? " is-uploading" : ""}${isUpload ? " is-upload" : ""}`}>
      <header className="rail">
        <Brand />
        {!uploading && (
          <nav className="steps" aria-label="Steps">
            {steps.map((s) => (
              <a key={s} href={`#${s}`} aria-current={s === step ? "step" : undefined}>
                <StepIcon id={s} />
                <span>
                  {LABELS[s]}
                  {done(s) && <i className="done" role="img" aria-label="done">✓</i>}
                  <small>{notes[s] || (error ? "" : <span className="bone" />)}</small>
                </span>
              </a>
            ))}
            <a className="agents-link" href="#agents" aria-current={step === "agents" ? "page" : undefined}>
              <StepIcon id="agents" />
              <span>
                Agents
                <small>Who works with you</small>
              </span>
            </a>
          </nav>
        )}
        {seller && (
          <div className="seller">
            <div>
              <b>{seller.name}</b>
              <small>{[seller.city, seller.synthetic ? "Sample data" : "Not saved"].filter(Boolean).join(" · ")}</small>
            </div>
            {!uploading && (
              <div className="seller-actions">
                {isUpload && <button onClick={() => show(null)}>Back to demo</button>}
                <button
                  onClick={() => {
                    setUploading(true);
                    window.scrollTo(0, 0);
                  }}
                >
                  {isUpload ? "Upload again" : "Use your own sheets"}
                </button>
              </div>
            )}
          </div>
        )}
        {!seller && <div className="seller" />}
        {signOut && <button className="link sign-out" onClick={signOut}>Sign out</button>}
      </header>

      <main className="main">
        {notice && <p className="badge warn" role="status">{notice}</p>}
        {error && (
          <div className="badge bad" role="alert">
            Your numbers didn't load. {error} <button className="link" onClick={() => void load()}>Try again</button>
          </div>
        )}
        {!data && !error && <ScreenSkeleton />}

        {uploading && <UploadPanel onDone={show} onCancel={() => setUploading(false)} />}

        {/* Every step stays mounted, so a draft or a waiting Gemini answer survives switching screens. */}
        {data && (
          <div hidden={uploading}>
            <div id="step-analyze" hidden={step !== "analyze"}>
              <AnalyzeSection analysis={data.analysis} canAsk={!isUpload}>{isUpload && <ToldCard info={data.info} />}</AnalyzeSection>
            </div>
            <div id="step-forecast" hidden={step !== "forecast"}>
              <ForecastSection forecast={data.forecast} isUpload={isUpload} />
            </div>
            <div id="step-ticket" hidden={step !== "ticket"}>
              <TicketSection health={data.health} ticket={ticket} onTicket={setTicket} defaultApprover={isUpload ? "" : "Kavita (owner)"} />
            </div>
            {!isUpload && (
              <div id="step-verify" hidden={step !== "verify"}>
                <VerifySection ticket={ticket} onTicket={setTicket} />
              </div>
            )}

            <div id="step-agents" hidden={step !== "agents"}>
              <AgentsSection active={step === "agents" && !uploading} />
            </div>

            <div className="pager">
              {back && <a className="button" href={`#${back}`}>Back to {LABELS[back].toLowerCase()}</a>}
              {next && (next !== "verify" || ticket) && <a className="button primary next" href={`#${next}`}>{NEXT[next]}</a>}
            </div>
            <footer className="muted small">
              {data.analysis.seller.note} Calculations run in application code. Gemini only writes text and suggests columns.
            </footer>
          </div>
        )}
      </main>
    </div>
  );
}

/** The seller's own answers sit beside the results, so nobody mistakes them for marketplace data. */
function ToldCard({ info }: { info: DatasetInfo }) {
  return (
    <section className="card told">
      <div>
        <h2>What you told us</h2>
        <dl>
          {info.told.map((t) => (
            <div key={t.label}>
              <dt>{t.label}</dt>
              <dd>{t.value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <h2>How your sheets were read</h2>
        <ul>
          <li>From {info.files.join(" and ")}.</li>
          {info.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      </div>
    </section>
  );
}
