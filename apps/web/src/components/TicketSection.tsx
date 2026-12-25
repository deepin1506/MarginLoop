// Review-before-create screen. Spec asked to follow TriageAgent's RunDetail.tsx for the approval UI;
// that repo was not reachable, so this follows the same pattern from scratch: show the draft, its
// evidence and the checks it passed, then let a human approve or reject.

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { inr } from "../format";
import { PageHead } from "./ui";
import type { AllowedFigure, ApproveResult, Health, Proposal, Ticket } from "../types";

interface Props {
  health: Health | null;
  ticket: Ticket | null;
  onTicket: (t: Ticket) => void;
  defaultApprover: string;
}

/** Gemini's own version, written while the seller reads the offline draft. */
type GeminiVersion = { state: "writing" } | { state: "ready"; proposal: Proposal } | { state: "failed"; why: string };

function toGeminiVersion(p: Proposal): GeminiVersion {
  if (p.status === "needs_revision") return { state: "failed", why: "Gemini's version didn't pass the checks, so it isn't shown. You can still use this draft." };
  if (p.drafter.kind !== "gemini") return { state: "failed", why: p.notice ?? "Gemini didn't answer, so this draft uses the offline template." };
  return { state: "ready", proposal: p };
}

function fmtFigure(f: AllowedFigure): string {
  if (f.unit === "inr") return inr(f.value);
  if (f.unit === "percent") return `${f.value}%`;
  return String(f.value);
}

export function TicketSection({ health, ticket, onTicket, defaultApprover }: Props) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [approver, setApprover] = useState(defaultApprover);
  const [approvals, setApprovals] = useState<ApproveResult[]>([]);
  const [gemini, setGemini] = useState<GeminiVersion | null>(null);
  const waitingFor = useRef(0); // goes up when an older Gemini answer no longer matters

  const stopWaiting = () => {
    waitingFor.current++;
    setGemini(null);
  };
  useEffect(() => () => void waitingFor.current++, []);

  const askGemini = () => {
    const id = ++waitingFor.current;
    const settle = (v: GeminiVersion) => id === waitingFor.current && setGemini(v);
    setGemini({ state: "writing" });
    api.post<Proposal>("/api/proposals").then(
      (p) => settle(toGeminiVersion(p)),
      (e: Error) => settle({ state: "failed", why: `${e.message} You can still use this draft.` }),
    );
  };

  const run = async <T,>(label: string, fn: () => Promise<T>) => {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError ? `${e.message}` : String(e));
    } finally {
      setBusy(null);
    }
  };

  const draft = () =>
    run("draft", async () => {
      setApprovals([]);
      stopWaiting();
      setProposal(await api.post<Proposal>("/api/proposals", { offline: true }));
      if (health?.drafter.kind === "gemini") askGemini();
    });

  const approve = () =>
    run("approve", async () => {
      const res = await api.post<ApproveResult>(`/api/proposals/${proposal!.proposalId}/approve`, {
        draftHash: proposal!.draftHash,
        approvedBy: approver.trim() || undefined,
      });
      setApprovals((a) => [...a, res]);
      setProposal((p) => (p ? { ...p, status: "approved", ticketId: res.ticket.ticketId } : p));
      stopWaiting();
      onTicket(res.ticket);
      window.scrollTo(0, 0); // the new ticket is at the top
    });

  const reject = () =>
    run("reject", async () => {
      setProposal(await api.post<Proposal>(`/api/proposals/${proposal!.proposalId}/reject`, { reason: "Seller declined" }));
      stopWaiting();
    });

  const drafterLabel = (d: { kind: string; model: string }) => (d.kind === "gemini" ? `Gemini · ${d.model}` : "Offline template");
  const figures = new Map(proposal?.evidence.allowedFigures.map((f) => [f.key, f]));
  const why = new Map(proposal?.evidence.sourceOrders.map((o) => [o.orderId, o.why]));

  const ticketCard = ticket && (
    <section className="ticket-card" aria-label="Ticket">
      <div>
        <span className="mono ticket-id">{ticket.ticketId}</span> <span className={`status status-${ticket.status}`}>{ticket.status.replace(/_/g, " ")}</span>
      </div>
      <div><b>{ticket.title}</b></div>
      <div className="muted small">
        Approved by {ticket.approvedBy} · {new Date(ticket.createdAt).toLocaleString("en-IN")} · from {ticket.proposalId}
      </div>
      {proposal?.status === "approved" && (
        <div className="actions">
          <button onClick={approve} disabled={!!busy}>Retry approval</button>
          <span className="muted small">Retrying returns the same ticket. It never creates a second one.</span>
        </div>
      )}
      {approvals.length > 0 && (
        <ol className="approval-log small">
          {approvals.map((r, i) => (
            <li key={i}>
              {r.created ? "Created" : "Returned existing"} <span className="mono">{r.ticket.ticketId}</span> · {r.note}
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  return (
    <>
      <PageHead title="Draft the trial ticket and approve it">
        Gemini writes the words. Every figure and order ID is checked against the computed evidence before you see it.
        {health && <> Drafter: {drafterLabel(health.drafter)}.</>}
      </PageHead>

      {ticketCard}

      {!proposal && (
        <section className="card empty">
          <h2>{ticket ? "Want to read another draft?" : "Nothing changes until you approve"}</h2>
          <p className="muted">
            {ticket
              ? "This trial already has its ticket. Approving another draft returns the same one."
              : "The draft explains the problem, the smaller-box trial and its risks. You read it, then approve or reject it."}
          </p>
          <button className={ticket ? undefined : "primary"} onClick={draft} disabled={!!busy}>
            {busy === "draft" ? "Drafting…" : "Draft trial proposal"}
          </button>
        </section>
      )}
      {error && <p className="badge bad" role="alert">{error}</p>}

      {proposal && (
        <section className="card review">
          <div className="review-meta">
            <span className={`status status-${proposal.status}`}>{proposal.status.replace("_", " ")}</span>
            <span className="muted small">
              {proposal.proposalId} · {drafterLabel(proposal.drafter)} · {proposal.attempts} attempt{proposal.attempts > 1 ? "s" : ""} · draft{" "}
              <span className="mono">{proposal.draftHash ?? "–"}</span>
            </span>
          </div>

          {proposal.notice && <p className="badge warn">{proposal.notice}</p>}

          {gemini?.state === "writing" && (
            <p className="badge info" role="status">Gemini is writing its own version. This can take a minute or two. You can approve this draft now, or wait.</p>
          )}
          {gemini?.state === "ready" && (
            <div className="badge ok gemini-ready" role="status">
              <span>Gemini's version is ready and passed the checks.</span>
              <button
                onClick={() => {
                  setProposal(gemini.proposal);
                  stopWaiting();
                }}
                disabled={!!busy}
              >
                Show Gemini's version
              </button>
            </div>
          )}
          {gemini?.state === "failed" && <p className="badge warn" role="status">{gemini.why}</p>}

          {proposal.status === "needs_revision" && (
            <div className="badge bad">
              <b>Draft failed validation, so it can't be approved.</b>
              <ul>
                {proposal.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </div>
          )}

          {proposal.draft && (
            <div className="review-grid">
              <article className="draft">
                <h2>{proposal.draft.title}</h2>
                <h3>Problem</h3>
                <p>{proposal.draft.problem}</p>
                <h3>Proposal</h3>
                <p>{proposal.draft.proposal}</p>
                <h3>Expected impact</h3>
                <p>{proposal.draft.expected_impact}</p>
                <h3>Risks</h3>
                <ul>
                  {proposal.draft.risks.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </article>

              <aside className="evidence">
                <h3>Success target (set by the system)</h3>
                <p className="target">{proposal.target.description}</p>

                <h3>Forecast</h3>
                <p>
                  {proposal.forecastSummary.fromBox} → {proposal.forecastSummary.toBox}: {inr(proposal.forecastSummary.savingsPerOrder.total)} per
                  order on {proposal.forecastSummary.eligibleOrders} eligible orders (shipping {inr(proposal.forecastSummary.savingsPerOrder.shipping)},
                  packaging {inr(proposal.forecastSummary.savingsPerOrder.packaging)}, returns {inr(proposal.forecastSummary.savingsPerOrder.returns)}).
                </p>

                <h3>Figures quoted ✓ match computed values</h3>
                <table className="data compact">
                  <tbody>
                    {proposal.draft.figures_used.map((f) => {
                      const a = figures.get(f.key);
                      return (
                        <tr key={f.key}>
                          <td>{a?.label ?? f.key}</td>
                          <td className="num">{a ? fmtFigure(a) : f.value}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <h3>Cited source orders ✓ from the evidence</h3>
                <ul className="order-cites">
                  {proposal.draft.cited_order_ids.map((id) => (
                    <li key={id}>
                      <span className="mono">{id}</span> <span className="muted small">{why.get(id)}</span>
                    </li>
                  ))}
                </ul>
              </aside>
            </div>
          )}

          {proposal.status === "awaiting_approval" && (
            <div className="actions">
              <label>
                Approved by <input value={approver} placeholder="Your name" onChange={(e) => setApprover(e.target.value)} />
              </label>
              <button className="primary" onClick={approve} disabled={!!busy}>
                {busy === "approve" ? "Creating ticket…" : "Approve & create ticket"}
              </button>
              <button onClick={reject} disabled={!!busy}>Reject</button>
              <button onClick={draft} disabled={!!busy || gemini?.state === "writing"}>Regenerate</button>
            </div>
          )}
          {proposal.status === "needs_revision" && (
            <div className="actions">
              <button className="primary" onClick={draft} disabled={!!busy}>{busy === "draft" ? "Drafting…" : "Regenerate"}</button>
            </div>
          )}
          {proposal.status === "rejected" && (
            <div className="actions">
              <span className="muted">Rejected. No ticket was created.</span>
              <button onClick={draft} disabled={!!busy}>Draft again</button>
            </div>
          )}
        </section>
      )}

    </>
  );
}
