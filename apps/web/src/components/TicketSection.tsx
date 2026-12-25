// Review-before-create screen. Spec asked to follow TriageAgent's RunDetail.tsx for the approval UI;
// that repo was not reachable, so this follows the same pattern from scratch: show the draft, its
// evidence and the checks it passed, then let a human approve or reject.

import { useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf, savedDraft } from "../api";
import { inr } from "../format";
import { waitForDraft } from "../gemini-draft";
import { BusyButton, RowBones, Spinner } from "./loading";
import { useToast } from "./toast";
import { PageHead } from "./ui";
import type { AllowedFigure, ApproveResult, Health, Proposal, Ticket } from "../types";

interface Props {
  health: Health | null;
  ticket: Ticket | null;
  onTicket: (t: Ticket) => void;
  defaultApprover: string;
}

/** Gemini's own version, written while the seller reads the offline draft. */
type GeminiVersion = { state: "writing"; startedAt: number; reconnecting: boolean } | { state: "ready"; proposal: Proposal } | { state: "failed"; why: string };

function toGeminiVersion(p: Proposal): GeminiVersion {
  const wording = p.issues.filter((i) => i.startsWith("wording: ")).map((i) => i.slice("wording: ".length));
  if (p.status === "needs_revision" && wording.length) return { state: "failed", why: `The second AI check stopped Gemini's version. ${wording.join(" ")} You can still use this draft.` };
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
  const [approver, setApprover] = useState(defaultApprover);
  const [approvals, setApprovals] = useState<ApproveResult[]>([]);
  const [gemini, setGemini] = useState<GeminiVersion | null>(null);
  const [restoring, setRestoring] = useState(() => savedDraft.get() !== null);
  const waiting = useRef<AbortController | null>(null); // cancelled when an older Gemini answer no longer matters
  const toast = useToast();

  const stopWaiting = () => {
    waiting.current?.abort();
    setGemini(null);
  };

  /** Follows a draft Gemini is writing, or picks it up again after a refresh. */
  const follow = async (proposalId: string, start: (signal: AbortSignal) => Promise<string>) => {
    waiting.current?.abort();
    const stop = (waiting.current = new AbortController());
    const settle = (v: GeminiVersion) => {
      if (stop.signal.aborted) return;
      setGemini(v);
      if (v.state === "writing" || location.hash === "#ticket") return;
      // The seller is on another screen, so tell them there.
      const action = { label: "Go to the ticket", run: () => void (location.hash = "ticket") };
      toast.show(v.state === "ready" ? { id: "gemini", tone: "ok", text: "Gemini's version of your ticket is ready.", action } : { id: "gemini", tone: "warn", text: "Gemini's version didn't work out. The first draft is still there.", action });
    };
    settle({ state: "writing", startedAt: Date.now(), reconnecting: false });
    try {
      const draftId = await start(stop.signal);
      if (stop.signal.aborted) return;
      savedDraft.set({ proposalId, draftId });
      const p = await waitForDraft(draftId, stop.signal, ({ elapsedMs, reconnecting }) => {
        if (stop.signal.aborted) return;
        setGemini((g) => ({ state: "writing", reconnecting, startedAt: elapsedMs !== undefined ? Date.now() - elapsedMs : g?.state === "writing" ? g.startedAt : Date.now() }));
      });
      settle(toGeminiVersion(p));
    } catch (e) {
      if (!stop.signal.aborted) savedDraft.set({ proposalId });
      settle({ state: "failed", why: `${messageOf(e)} You can still use this draft.` });
    }
  };
  const askGemini = (proposalId: string) =>
    follow(proposalId, async (signal) => (await api.post<{ draftId: string }>("/api/drafts", {}, signal)).draftId);

  // After a refresh, or after signing in again, the draft comes back and so does the wait for Gemini.
  useEffect(() => {
    const saved = savedDraft.get();
    if (!saved) return;
    const stop = new AbortController();
    const restore = async () => {
      setRestoring(true);
      try {
        const p = await api.get<Proposal>(`/api/proposals/${saved.proposalId}`, stop.signal);
        if (stop.signal.aborted) return;
        if (p.status !== "awaiting_approval") return savedDraft.set(null);
        setProposal(p);
        if (saved.draftId) void follow(saved.proposalId, async () => saved.draftId!);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (e instanceof ApiError && e.passing) {
          toast.show({ id: "restore", tone: "bad", text: `Your draft didn't load. ${e.message}`, action: { label: "Try again", run: () => void restore() } });
        } else savedDraft.set(null); // it's gone, so start fresh
      } finally {
        if (!stop.signal.aborted) setRestoring(false);
      }
    };
    void restore();
    return () => {
      stop.abort();
      waiting.current?.abort();
    };
  }, []);
  useEffect(() => () => waiting.current?.abort(), []);

  const run = async (label: string, fn: () => Promise<void>, hint = "") => {
    setBusy(label);
    toast.dismiss("ticket");
    try {
      await fn();
    } catch (e) {
      // A message at the bottom, because the buttons can be far from the top of a long draft.
      const again = e instanceof ApiError && e.passing;
      toast.show({ id: "ticket", tone: "bad", text: `${messageOf(e)}${again ? hint : ""}`, action: again ? { label: "Try again", run: () => void run(label, fn, hint) } : undefined });
    } finally {
      setBusy(null);
    }
  };

  const draft = () =>
    run("draft", async () => {
      const p = await api.post<Proposal>("/api/proposals", { offline: true });
      setApprovals([]);
      stopWaiting();
      setProposal(p);
      savedDraft.set({ proposalId: p.proposalId });
      if (health?.drafter.kind === "gemini") void askGemini(p.proposalId);
    });

  const approve = () =>
    run(
      "approve",
      async () => {
        const res = await api.post<ApproveResult>(`/api/proposals/${proposal!.proposalId}/approve`, {
          draftHash: proposal!.draftHash,
          approvedBy: approver.trim() || undefined,
        });
        setApprovals((a) => [...a, res]);
        setProposal((p) => (p ? { ...p, status: "approved", ticketId: res.ticket.ticketId } : p));
        stopWaiting();
        savedDraft.set(null);
        onTicket(res.ticket);
        toast.show({ id: "ticket", tone: res.created ? "ok" : "info", text: res.created ? `Ticket ${res.ticket.ticketId} created.` : `This trial already has ticket ${res.ticket.ticketId}, so no new one was made.` });
        window.scrollTo(0, 0); // the new ticket is at the top
      },
      " Trying again is safe: it can't create a second ticket.",
    );

  const reject = () =>
    run("reject", async () => {
      setProposal(await api.post<Proposal>(`/api/proposals/${proposal!.proposalId}/reject`, { reason: "Seller declined" }));
      stopWaiting();
      savedDraft.set(null);
      toast.show({ id: "ticket", tone: "info", text: "Draft rejected. No ticket was created." });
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
          <BusyButton onClick={approve} busy={busy === "approve"} busyLabel="Checking…" disabled={!!busy}>Retry approval</BusyButton>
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

      {!proposal && restoring && (
        <section className="card">
          <p className="muted waiting" role="status"><Spinner /> Bringing your draft back…</p>
          <RowBones rows={6} />
        </section>
      )}
      {!proposal && !restoring && (
        <section className="card empty">
          <h2>{ticket ? "Want to read another draft?" : "Nothing changes until you approve"}</h2>
          <p className="muted">
            {ticket
              ? "This trial already has its ticket. Approving another draft returns the same one."
              : "The draft explains the problem, the smaller-box trial and its risks. You read it, then approve or reject it."}
          </p>
          <BusyButton className={ticket ? undefined : "primary"} onClick={draft} busy={busy === "draft"} busyLabel="Drafting…" disabled={!!busy}>
            Draft trial proposal
          </BusyButton>
        </section>
      )}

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

          {gemini?.state === "writing" && <GeminiWriting startedAt={gemini.startedAt} reconnecting={gemini.reconnecting} />}
          {gemini?.state === "ready" && (
            <div className="badge ok gemini-ready" role="status">
              <span>Gemini's version is ready and passed the checks.</span>
              <button
                onClick={() => {
                  setProposal(gemini.proposal);
                  savedDraft.set({ proposalId: gemini.proposal.proposalId });
                  stopWaiting();
                }}
                disabled={!!busy}
              >
                Show Gemini's version
              </button>
            </div>
          )}
          {gemini?.state === "failed" && (
            <div className="badge warn" role="status">
              {gemini.why} <button className="link" onClick={() => void askGemini(proposal.proposalId)} disabled={!!busy}>Ask Gemini again</button>
            </div>
          )}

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
                <WordingResult proposal={proposal} />

                <h3>Success target (set by the system)</h3>
                <p className="target">{proposal.target.description}</p>

                {proposal.evidence.trialDesign && (
                  <>
                    <h3>How the trial runs (set by the system)</h3>
                    <p>{proposal.evidence.trialDesign}</p>
                  </>
                )}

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
              <BusyButton className="primary" onClick={approve} busy={busy === "approve"} busyLabel="Creating ticket…" disabled={!!busy}>
                Approve & create ticket
              </BusyButton>
              <BusyButton onClick={reject} busy={busy === "reject"} busyLabel="Rejecting…" disabled={!!busy}>Reject</BusyButton>
              <BusyButton onClick={draft} busy={busy === "draft"} busyLabel="Drafting…" disabled={!!busy || gemini?.state === "writing"}>Regenerate</BusyButton>
            </div>
          )}
          {proposal.status === "needs_revision" && (
            <div className="actions">
              <BusyButton className="primary" onClick={draft} busy={busy === "draft"} busyLabel="Drafting…">Regenerate</BusyButton>
            </div>
          )}
          {proposal.status === "rejected" && (
            <div className="actions">
              <span className="muted">Rejected. No ticket was created.</span>
              <BusyButton onClick={draft} busy={busy === "draft"} busyLabel="Drafting…">Draft again</BusyButton>
            </div>
          )}
        </section>
      )}

    </>
  );
}

/** What the second AI said about the wording. Shown for every draft, so a check that didn't run is never mistaken for a pass. */
function WordingResult({ proposal }: { proposal: Proposal }) {
  const check = proposal.wordingCheck;
  if (check?.state !== "checked") {
    return (
      <>
        <h3>Second AI check: wording</h3>
        <p className="muted small">
          {check
            ? `This check didn't run, so read the wording closely. ${check.why}`
            : proposal.drafter.kind === "gemini"
              ? "This check is turned off, so read the wording closely."
              : "Not needed here. This draft is a fixed template, not written by AI."}
        </p>
      </>
    );
  }
  return (
    <>
      <h3>Second AI check: wording</h3>
      <ul className="wording-check">
        {check.findings.map((f) => (
          <li key={f.key} className={f.verdict === "ok" ? "ok" : "look"}>
            {f.verdict === "ok" ? f.text : <><b>Read this part closely.</b> Possible problem: {f.text}</>}
          </li>
        ))}
      </ul>
      <p className="muted small">
        Checked by {check.model}. It can make mistakes, so the decision is still yours.
      </p>
    </>
  );
}

/** The clock is only for looking at. Screen readers hear the sentence once. */
function GeminiWriting({ startedAt, reconnecting }: { startedAt: number; reconnecting: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  const slow = seconds >= 60;
  return (
    <div className="badge info gemini-writing">
      <Spinner />
      <p role="status">
        {reconnecting
          ? "The connection dropped. Gemini's version is still on its way, and we're reconnecting."
          : slow
            ? "Gemini is busy, so its version is taking longer than usual. It can take up to 3 minutes."
            : "Gemini is writing its own version. This can take a minute or two."}{" "}
        You can approve this draft now, or wait.
      </p>
      <span className="clock" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
  );
}
