import { useEffect, useState } from "react";
import { api } from "./api";
import { AnalyzeSection } from "./components/AnalyzeSection";
import { ForecastSection } from "./components/ForecastSection";
import { TicketSection } from "./components/TicketSection";
import { VerifySection } from "./components/VerifySection";
import type { BoxForecast, Health, MarginAnalysis, Ticket } from "./types";

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [analysis, setAnalysis] = useState<MarginAnalysis | null>(null);
  const [forecast, setForecast] = useState<BoxForecast | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      api.get<Health>("/api/health"),
      api.get<MarginAnalysis>("/api/analysis"),
      api.get<BoxForecast>("/api/forecast"),
      api.get<{ tickets: Ticket[] }>("/api/tickets"),
    ])
      .then(([h, a, f, t]) => {
        setHealth(h);
        setAnalysis(a);
        setForecast(f);
        if (t.tickets[0]) setTicket(t.tickets[0]);
      })
      .catch((e) => setError(String(e.message ?? e)));
  }, []);

  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>◔</span> MarginLoop
        </div>
        <nav>
          <a href="#analyze">1 Analyze</a>
          <a href="#forecast">2 Forecast</a>
          <a href="#ticket">3 Ticket</a>
          <a href="#verify">4 Verify</a>
        </nav>
        {analysis && (
          <div className="seller">
            {analysis.seller.name} · {analysis.seller.city} <span className="pill">synthetic data</span>
          </div>
        )}
      </header>

      {error && <p className="badge bad">Couldn't load data: {error}. Is the API running on :8080?</p>}
      {!analysis && !error && <p className="muted">Loading…</p>}

      {analysis && <AnalyzeSection analysis={analysis} />}
      {forecast && <ForecastSection forecast={forecast} />}
      {analysis && <TicketSection health={health} ticket={ticket} onTicket={setTicket} />}
      {analysis && <VerifySection ticket={ticket} onTicket={setTicket} />}

      <footer className="muted small">
        {analysis?.seller.note} Store: {health?.store ?? "…"}. Calculations run in application code; Gemini only drafts ticket text.
      </footer>
    </div>
  );
}
