import { useEffect, useState } from "react";
import { api, messageOf } from "../api";
import { count, inr, inrSigned, pct } from "../format";
import type { GroupComparison, Ticket, TrialVerification } from "../types";
import { DisputeCard } from "./DisputeCard";
import { BusyButton } from "./loading";
import { useToast } from "./toast";
import { DataTable, PageHead, Stat } from "./ui";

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
  const [groups, setGroups] = useState<GroupComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(10);
  const [pendingLimit, setPendingLimit] = useState(10);
  const toast = useToast();
  const checked = ticket?.verification; // from an earlier visit or before a refresh

  const verify = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post<{ ticket: Ticket; verification: TrialVerification; comparison?: GroupComparison }>(`/api/tickets/${ticket!.ticketId}/verify`);
      setV(res.verification);
      setGroups(res.comparison ?? null);
      onTicket(res.ticket);
      if (!checked) toast.show({ id: "verify", tone: "ok", text: "Trial checked. The result is saved with your ticket." });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  // Checked before a refresh: bring the whole result back without another click.
  const again = checked ? ticket.ticketId : null;
  useEffect(() => {
    if (again && !v) void verify();
  }, [again]);

  return (
    <>
      <PageHead title="Did the trial actually help?">
        Compares settled trial orders in the later payout with the forecast. Pending orders stay out.
      </PageHead>

      {!v && (
        <section className="card empty">
          {ticket ? (
            <>
              <h2>{ticket.title}</h2>
              <p className="muted">
                {checked
                  ? `Checked on ${new Date(checked.verifiedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}. ${checked.verdictReason}`
                  : `The target: ${ticket.target.description}`}
              </p>
              <BusyButton className="primary" onClick={verify} busy={busy} busyLabel="Loading settlement…">
                {checked ? "Show the full result" : "Load December settlement & verify"}
              </BusyButton>
            </>
          ) : (
            <>
              <h2>There's no trial to check yet</h2>
              <p className="muted">Approve the trial ticket first. Then this screen compares the later payout with the forecast.</p>
              <a className="button primary" href="#ticket">Go to the ticket</a>
            </>
          )}
        </section>
      )}
      {error && <p className="badge bad" role="alert">{error}</p>}

      {v && (
        <>
          <section className="card">
            <div className={`verdict ${VERDICT[v.verdict].cls}`} role="status">
              <span className="verdict-icon" aria-hidden>{VERDICT[v.verdict].icon}</span>
              <div>
                <h2>{VERDICT[v.verdict].text}</h2>
                <p>{v.verdictReason}</p>
                <p className="small">
                  Shipping + packaging alone: {inr(v.savingsExcludingReturns)} per order ({v.metExcludingReturns ? "meets" : "misses"} the target on its own) ·
                  realised {pct(v.realizationRate)} of projection
                </p>
              </div>
            </div>
            <div className="stats">
              <Stat lead label="Observed saving per order" value={inr(v.observedSavings.total)} sub={`forecast was ${inr(v.projectedSavings.total)}`} />
              <Stat label="Settled (compared)" value={count(v.settledOrders)} sub={`of ${count(v.trialOrders)} trial orders`} />
              <Stat label="Pending (excluded)" value={count(v.pending.length)} sub={`as of ${v.settlementAsOf}`} />
              <Stat label="Not in trial" value={count(v.notInTrial.length)} sub="multi-unit, old box" />
            </div>
          </section>

          {groups && <GroupsCard c={groups} beforeAfter={v.observedSavings.total} />}

          <section className="card">
            <h2>Forecast against what happened</h2>
            <DataTable
              label="Projected and observed cost per settled order"
              rows={[...ROWS]}
              rowKey={(r) => r.k}
              columns={[
                { head: "Per settled order", cell: (r) => r.label },
                { head: "Old box (same orders)", num: true, cell: ({ k }) => (k === "returns" ? `${inr(v.baselinePerOrder.returns)}*` : inr(v.counterfactualPerOrder[k])) },
                { head: "Projected", num: true, cell: ({ k }) => inr(v.projectedPerOrder[k]) },
                { head: "Observed", num: true, cell: ({ k }) => inr(v.observedPerOrder[k]) },
                { head: "Projected saving", num: true, cell: ({ k }) => inrSigned(v.projectedSavings[k]) },
                { head: "Observed saving", num: true, cell: ({ k }) => <b>{inrSigned(v.observedSavings[k])}</b> },
              ]}
              total={[
                `Total vs target ≥ ${inr(v.target.minSavingsPerOrder, true)}`, null, null, null,
                inrSigned(v.projectedSavings.total),
                <b>{inrSigned(v.observedSavings.total)}</b>,
              ]}
            />
            <p className="muted small">
              Shipping and packaging are compared with the same settled orders priced in the old box, which removes zone-mix effects.
              *Returns are compared with the pre-trial rate per eligible order, because whether an order gets returned can't be replayed.
            </p>
          </section>

          {(v.cautions.length > 0 || v.exceptions.length > 0) && (
            <section className="card">
              <h2>Before you trust this result</h2>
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
            </section>
          )}

          {v.exceptions.length > 0 && <DisputeCard defaultApprover={ticket?.approvedBy ?? ""} />}

          <div className="two-col">
            <section className="card">
              <h2>Settled trial orders <span className="muted">{v.rows.length}</span></h2>
              <DataTable
                label="Settled trial orders"
                rows={v.rows.slice(0, limit)}
                rowKey={(r) => r.orderId}
                rowClass={(r) => (r.billedAboveProjection ? "flag" : "")}
                columns={[
                  { head: "Order", cell: (r) => <span className="mono">{r.orderId}</span> },
                  { head: "Zone", cell: (r) => r.zone },
                  { head: "Outcome", cell: (r) => r.status },
                  { head: "Shipping", num: true, cell: (r) => <>{inr(r.observed.shipping, true)} <span className="muted">vs {inr(r.counterfactual.shipping, true)}</span></> },
                  { head: "Returns", num: true, cell: (r) => inr(r.observed.returns, true) },
                ]}
              />
              {v.rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 60)}>Show all</button>}
            </section>
            <section className="card">
              <h2>Still pending <span className="muted">{v.pending.length}</span></h2>
              <p className="muted small">Not counted in any figure above. Run verification again after these settle.</p>
              <DataTable
                label="Pending trial orders"
                rows={v.pending.slice(0, pendingLimit)}
                rowKey={(p) => p.orderId}
                columns={[
                  { head: "Order", cell: (p) => <span className="mono">{p.orderId}</span> },
                  { head: "Date", cell: (p) => p.orderDate },
                  { head: "Zone", cell: (p) => p.zone },
                  { head: "Days", num: true, cell: (p) => p.daysSinceOrder },
                ]}
              />
              {v.pending.length > pendingLimit && <button className="link" onClick={() => setPendingLimit(v.pending.length)}>Show all</button>}
            </section>
          </div>
        </>
      )}
    </>
  );
}

const PART_VERDICT = {
  proven: { text: "Proven", cls: "ok" },
  worse: { text: "Costs more", cls: "bad" },
  too_early: { text: "Too early to tell", cls: "warn" },
} as const;

/** The trial beside orders that stayed in the old box on the same dates. */
function GroupsCard({ c, beforeAfter }: { c: GroupComparison; beforeAfter: number }) {
  // Infinity becomes null on its way here, when a group is too small for a range.
  const known = c.parts.filter((p) => p.low !== null && p.high !== null);
  const min = Math.min(0, ...known.map((p) => p.low));
  const max = Math.max(1, ...known.map((p) => p.high));
  const at = (x: number) => `${((x - min) / (max - min)) * 100}%`;
  return (
    <section className="card">
      <h2>Was it the new box, or just December?</h2>
      <p className="muted">
        During the trial, every second single-mug order stayed in the old box. Both groups shipped on the same dates, so the season can't explain a
        difference between them. The {inr(beforeAfter)} above is measured differently: its returns part compares December with October.
      </p>
      <ul className="ranges">
        {c.parts.map((p) => {
          const verdict = PART_VERDICT[p.verdict];
          const hasRange = p.low !== null && p.high !== null;
          return (
            <li key={p.key} className={p.verdict}>
              <div className="range-head">
                <b>{p.label}</b>
                <span className={`badge ${verdict.cls}`}>{verdict.text}</span>
              </div>
              <div className="range-saving">
                <b>{inrSigned(p.saving)}</b> <span className="muted small">{hasRange ? `likely ${inrSigned(p.low)} to ${inrSigned(p.high)}` : "not enough orders for a range"}</span>
              </div>
              {hasRange && (
                <div className="range-track" aria-hidden>
                  <span className="range-zero" style={{ left: at(0) }} />
                  <span className="range-bar" style={{ left: at(p.low), right: `calc(100% - ${at(p.high)})` }} />
                  <span className="range-dot" style={{ left: at(p.saving) }} />
                </div>
              )}
              <div className="muted small">Old box {inr(p.oldBox)} · new box {inr(p.newBox)} per settled order</div>
            </li>
          );
        })}
      </ul>
      <p className="muted small range-key">The dot is the saving per order, the bar its likely range, and the thin line is zero. A bar that crosses the line could be a saving or a loss. Returns, and
        the total that includes them, also need at least {c.minReturnedPerGroup} returned orders in each group before they count as proven.</p>
      <ul className="cautions">
        {c.findings.map((f) => <li key={f}>{f}</li>)}
      </ul>
      <p className="muted small">
        Settled orders compared: {count(c.oldGroup.settled)} of {count(c.oldGroup.orders)} in {c.oldGroup.boxCode}, {count(c.newGroup.settled)} of {count(c.newGroup.orders)} in{" "}
        {c.newGroup.boxCode}. The ranges are 95% ranges, and rough while few orders have come back.
      </p>
    </section>
  );
}
