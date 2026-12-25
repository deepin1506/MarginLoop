import { useCallback, useEffect, useState } from "react";
import { api, ApiError, currentDataset } from "./api";
import { AnalyzeSection } from "./components/AnalyzeSection";
import { ForecastSection } from "./components/ForecastSection";
import { TicketSection } from "./components/TicketSection";
import { UploadPanel } from "./components/UploadPanel";
import { VerifySection } from "./components/VerifySection";
import type { BoxForecast, DatasetInfo, Health, MarginAnalysis, Ticket } from "./types";

interface Loaded {
  health: Health;
  info: DatasetInfo;
  analysis: MarginAnalysis;
  forecast: BoxForecast;
}

export function App() {
  const [data, setData] = useState<Loaded | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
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
      setTicket(t.tickets[0] ?? null);
      setData({ health, info, analysis, forecast });
    } catch (e) {
      if (e instanceof ApiError && e.status === 410 && currentDataset.get()) {
        currentDataset.set(null);
        setNotice("Your upload is no longer available, so this is the demo seller again. Uploads aren't saved.");
        return load();
      }
      setError((e as Error).message ?? String(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const show = (datasetId: string | null) => {
    currentDataset.set(datasetId);
    setNotice(null);
    setUploading(false);
    window.scrollTo(0, 0);
    void load();
  };

  const isUpload = data?.info.kind === "upload";
  const seller = data?.analysis.seller;

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>◔</span> MarginLoop
        </div>
        {!uploading && (
          <nav>
            <a href="#analyze">1 Analyze</a>
            <a href="#forecast">2 Forecast</a>
            <a href="#ticket">3 Ticket</a>
            {!isUpload && <a href="#verify">4 Verify</a>}
          </nav>
        )}
        {seller && !uploading && (
          <div className="seller">
            <span>
              {[seller.name, seller.city].filter(Boolean).join(" · ")} <span className="pill">{seller.synthetic ? "synthetic data" : "not saved"}</span>
            </span>
            {isUpload && <button onClick={() => show(null)}>Back to demo</button>}
            <button onClick={() => setUploading(true)}>{isUpload ? "Upload again" : "Use your own sheets"}</button>
          </div>
        )}
      </header>

      {notice && <p className="badge warn" role="status">{notice}</p>}
      {error && <p className="badge bad" role="alert">Couldn't load data: {error}</p>}
      {!data && !error && <p className="muted">Loading…</p>}

      {uploading && <UploadPanel onDone={show} onCancel={() => setUploading(false)} />}

      {data && !uploading && (
        <>
          {isUpload && <ToldCard info={data.info} />}
          <AnalyzeSection analysis={data.analysis} />
          <ForecastSection forecast={data.forecast} isUpload={isUpload} />
          <TicketSection health={data.health} ticket={ticket} onTicket={setTicket} defaultApprover={isUpload ? "" : "Kavita (owner)"} />
          {!isUpload && <VerifySection ticket={ticket} onTicket={setTicket} />}
          <footer className="muted small">
            {data.analysis.seller.note} {!isUpload && <>Store: {data.health.store}. </>}
            Calculations run in application code. Gemini only drafts ticket text and suggests columns.
          </footer>
        </>
      )}
    </div>
  );
}

/** The seller's own answers sit beside the results, so nobody mistakes them for marketplace data. */
function ToldCard({ info }: { info: DatasetInfo }) {
  return (
    <section className="card told">
      <div>
        <h3>What you told us</h3>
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
        <h3>How your sheets were read</h3>
        <ul>
          <li>From {info.files.join(" and ")}.</li>
          {info.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      </div>
    </section>
  );
}
