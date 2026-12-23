import { useState } from "react";
import { api, ApiError } from "../api";
import { count, inr, inrSigned, pct } from "../format";
import type { Ticket, TrialVerification } from "../types";

const VERDICT = {
  met: { text: "Target met", cls: "ok", icon: "✓" },
  not_met: { text: "Target not met", cls: "bad", icon: "✕" },
  insufficient_data: { text: "Not enough settled orders yet", cls: "warn", icon: "…" },
} as const;

const ROWS = [
  { k: "shipping", label: "Forward shipping" },
  { k: "packaging", label: "Packaging" },
  { k: "returns", label: "Returns" },
] as const;

export function VerifySection({ ticket, onTicket }: { ticket: Ticket | null; onTicket: (t: Ticket) => void }) {
  const [v, setV] = useState<TrialVerification | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(10);

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ ticket: Ticket; verification: TrialVerification }>(`/api/tickets/${ticket!.ticketId}/verify`);
      setV(res.verification);
      onTicket(res.ticket);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" id="verify">
      <header className="section-head">
        <span className="step-num">4</span>
        <div>
          <h2>Did the trial actually help?</h2>
          <p className="muted">Loads the later settlement and compares settled trial orders with the forecast. Pending orders stay out.</p>
        </div>
      </header>

      {!ticket && <p className="muted">Approve the trial ticket first.</p>}
      {ticket && !v && (
        <button className="primary" onClick={verify} disabled={busy}>
          {busy ? "Loading settlement…" : "Load December settlement & verify"}
        </button>
      )}
      {error && <p className="badge bad">{error}</p>}

      {v && (
        <>
          <div className={`verdict ${VERDICT[v.verdict].cls}`}>
            <span className="verdict-icon" aria-hidden>{VERDICT[v.verdict].icon}</span>
            <div>
              <b>{VERDICT[v.verdict].text}</b>
              <div>{v.verdictReason}</div>
              <div className="small">
                Shipping + packaging alone: {inr(v.savingsExcludingReturns)} per order ({v.metExcludingReturns ? "meets" : "misses"} the target on its own) ·
                realised {pct(v.realizationRate)} of projection
              </div>
            </div>
          </div>

          <div className="tiles">
            <div className="tile"><div className="tile-label">Trial orders</div><div className="tile-value">{count(v.trialOrders)}</div><div className="tile-sub">{v.label}</div></div>
            <div className="tile"><div className="tile-label">Settled (compared)</div><div className="tile-value">{count(v.settledOrders)}</div><div className="tile-sub">as of {v.settlementAsOf}</div></div>
            <div className="tile"><div className="tile-label">Pending (excluded)</div><div className="tile-value">{count(v.pending.length)}</div><div className="tile-sub">awaiting settlement</div></div>
            <div className="tile"><div className="tile-label">Not in trial</div><div className="tile-value">{count(v.notInTrial.length)}</div><div className="tile-sub">multi-unit, old box</div></div>
          </div>

          <table className="data">
            <thead>
              <tr>
                <th>Per settled order</th>
                <th className="num">Old box (same orders)</th>
                <th className="num">Projected</th>
                <th className="num">Observed</th>
                <th className="num">Projected saving</th>
                <th className="num">Observed saving</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map(({ k, label }) => (
                <tr key={k}>
                  <td>{label}</td>
                  <td className="num">{k === "returns" ? `${inr(v.baselinePerOrder.returns)}*` : inr(v.counterfactualPerOrder[k])}</td>
                  <td className="num">{inr(v.projectedPerOrder[k])}</td>
                  <td className="num">{inr(v.observedPerOrder[k])}</td>
                  <td className="num">{inrSigned(v.projectedSavings[k])}</td>
                  <td className="num"><b>{inrSigned(v.observedSavings[k])}</b></td>
                </tr>
              ))}
              <tr className="total-row">
                <td>Total vs target ≥ {inr(v.target.minSavingsPerOrder, true)}</td>
                <td /><td /><td />
                <td className="num">{inrSigned(v.projectedSavings.total)}</td>
                <td className="num"><b>{inrSigned(v.observedSavings.total)}</b></td>
              </tr>
            </tbody>
          </table>
          <p className="muted small">
            Shipping and packaging are compared with the same settled orders priced in the old box, which removes zone-mix effects.
            *Returns are compared with the pre-trial rate per eligible order, because whether an order gets returned can't be replayed.
          </p>

          {v.cautions.length > 0 && (
            <ul className="cautions">
              {v.cautions.map((c) => <li key={c}>{c}</li>)}
            </ul>
          )}

          {v.exceptions.length > 0 && (
            <>
              <h3>Billed above the projected slab ({v.exceptions.length})</h3>
              <ul className="assumptions">
                {v.exceptions.map((e) => (
                  <li key={e.orderId}><span className="mono">{e.orderId}</span>: {e.note}</li>
                ))}
              </ul>
            </>
          )}

          <div className="two-col">
            <div>
              <h3>Still pending ({v.pending.length})</h3>
              <p className="muted small">Not counted in any figure above. Run verification again after these settle.</p>
              <table className="data orders compact">
                <thead><tr><th>Order</th><th>Date</th><th>Zone</th><th className="num">Days</th></tr></thead>
                <tbody>
                  {v.pending.map((p) => (
                    <tr key={p.orderId}><td className="mono">{p.orderId}</td><td>{p.orderDate}</td><td>{p.zone}</td><td className="num">{p.daysSinceOrder}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <h3>Settled trial orders ({v.rows.length})</h3>
              <table className="data orders compact">
                <thead><tr><th>Order</th><th>Zone</th><th>Outcome</th><th className="num">Shipping</th><th className="num">Returns</th></tr></thead>
                <tbody>
                  {v.rows.slice(0, limit).map((r) => (
                    <tr key={r.orderId} className={r.billedAboveProjection ? "flag" : ""}>
                      <td className="mono">{r.orderId}</td>
                      <td>{r.zone}</td>
                      <td>{r.status}</td>
                      <td className="num">{inr(r.observed.shipping, true)} <span className="muted">vs {inr(r.counterfactual.shipping, true)}</span></td>
                      <td className="num">{inr(r.observed.returns, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {v.rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 60)}>Show all</button>}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
