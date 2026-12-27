// Review-before-create screen. Spec asked to follow TriageAgent's RunDetail.tsx for the approval UI;
// that repo was not reachable, so this follows the same pattern from scratch: show the draft, its
// evidence and the checks it passed, then let a human approve or reject.

import { useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf, savedDraft } from "../api";
import { fixState } from "../fix";
import { dateTime, inr } from "../format";
import { t, tr } from "../i18n";
import { SavedMark } from "../saved";
import { waitForDraft } from "../gemini-draft";
import { InMyLanguage, say, type AiText } from "./language";
import { Listen } from "./Listen";
import { BusyButton, RowBones, Spinner } from "./loading";
import { useToast } from "./toast";
import { ForecastDetails } from "./ForecastDetails";
import { Term } from "./Help";
import { AmountList, More, NextBar, PageHead, Progress } from "./ui";
import { COMPONENT_WORDS } from "../words";
import type { AllowedFigure, ApproveResult, BoxForecast, Health, Proposal, Ticket, TicketDraft } from "../types";

interface Props {
  active: boolean;
  forecast: BoxForecast;
  isUpload: boolean;
  health: Health | null;
  ticket: Ticket | null;
  onTicket: (t: Ticket) => void;
  defaultApprover: string;
}

/** Gemini's own version, written while the seller reads the offline draft. */
type GeminiVersion = { state: "writing"; startedAt: number; reconnecting: boolean } | { state: "ready"; proposal: Proposal } | { state: "failed"; why: string };

function toGeminiVersion(p: Proposal): GeminiVersion {
  const wording = p.issues.filter((i) => i.startsWith("wording: ")).map((i) => i.slice("wording: ".length));
  if (p.status === "needs_revision" && wording.length) return { state: "failed", why: `The second AI check stopped Gemini's version. ${wording.join(" ")} You can still use this plan.` };
  if (p.status === "needs_revision") return { state: "failed", why: "Gemini's version didn't pass the checks, so it isn't shown. You can still use this plan." };
  if (p.drafter.kind !== "gemini") return { state: "failed", why: p.notice ?? "Gemini didn't answer, so this plan uses fixed wording." };
  return { state: "ready", proposal: p };
}

function fmtFigure(f: AllowedFigure): string {
  if (f.unit === "inr") return inr(f.value);
  if (f.unit === "percent") return `${f.value}%`;
  return String(f.value);
}

/** The plan: what to change, what it could save, and the exact words the seller says yes to. */
export function PlanSection({ active, forecast: f, isUpload, health, ticket, onTicket, defaultApprover }: Props) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [approver, setApprover] = useState(defaultApprover);
  const [approvals, setApprovals] = useState<ApproveResult[]>([]);
  const [gemini, setGemini] = useState<GeminiVersion | null>(null);
  const [restoring, setRestoring] = useState(() => savedDraft.get() !== null);
  const [problem, setProblem] = useState<{ text: string; retry?: () => void } | null>(null);
  const [more, setMore] = useState(false);
  const fix = fixState(f);
  const worthTrying = fix === "worth_trying";
  const prepared = useRef(false); // the first draft is made once by itself, never over and over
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
      if (v.state === "writing" || location.hash === "#plan") return;
      // The seller is on another screen, so tell them there.
      const action = { label: t("Go to the plan"), run: () => void (location.hash = "plan") };
      toast.show(v.state === "ready" ? { id: "gemini", tone: "ok", text: t("Gemini's version of your plan is ready."), action } : { id: "gemini", tone: "warn", text: t("Gemini's version didn't work out. The first plan is still there."), action });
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
      settle({ state: "failed", why: `${messageOf(e)} You can still use this plan.` });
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
      setProblem(null);
      try {
        const p = await api.get<Proposal>(`/api/proposals/${saved.proposalId}`, stop.signal);
        if (stop.signal.aborted) return;
        if (p.status !== "awaiting_approval") return savedDraft.set(null);
        setProposal(p);
        if (saved.draftId) void follow(saved.proposalId, async () => saved.draftId!);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (e instanceof ApiError && e.passing) {
          prepared.current = true; // the saved plan still exists, so don't replace it
          setProblem({ text: `Your plan didn't load. ${e.message}`, retry: () => void restore() });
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

  const deciding = useRef(false); // a fast double tap arrives before the buttons are switched off
  const run = async (label: string, fn: () => Promise<void>, hint = "") => {
    if (deciding.current) return;
    deciding.current = true;
    setBusy(label);
    toast.dismiss("ticket");
    try {
      await fn();
    } catch (e) {
      // A message at the bottom, because the buttons can be far from the top of a long draft.
      const again = e instanceof ApiError && e.passing;
      toast.show({ id: "ticket", tone: "bad", text: `${tr(messageOf(e))}${again ? hint : ""}`, action: again ? { label: t("Try again"), run: () => void run(label, fn, hint) } : undefined });
    } finally {
      deciding.current = false;
      setBusy(null);
    }
  };

  const draft = async () => {
    prepared.current = true;
    setBusy("draft");
    setProblem(null);
    try {
      const p = await api.post<Proposal>("/api/proposals", { offline: true });
      setApprovals([]);
      stopWaiting();
      setProposal(p);
      savedDraft.set({ proposalId: p.proposalId });
      if (health?.drafter.kind === "gemini") void askGemini(p.proposalId);
    } catch (e) {
      setProblem({ text: messageOf(e), retry: e instanceof ApiError && e.passing ? () => void draft() : undefined });
    } finally {
      setBusy(null);
    }
  };

  // Opening this screen is enough to get a plan. Saying yes to it is still the seller's own step.
  useEffect(() => {
    if (active && worthTrying && !ticket && !proposal && !restoring && !prepared.current) void draft();
  }, [active, ticket, proposal, restoring]);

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
        toast.show({ id: "ticket", tone: res.created ? "ok" : "info", text: res.created ? t("Saved. Your plan is number {id}.", { id: res.ticket.ticketId }) : t("This plan was already saved as {id}, so no new one was made.", { id: res.ticket.ticketId }) });
        if (isUpload) window.scrollTo(0, 0);
        else if (location.hash === "#plan" && proposal?.status !== "approved") location.hash = "verify"; // straight on to the result
      },
      ` ${t("Trying again is safe: it can't save the plan twice.")}`,
    );

  const reject = () =>
    run("reject", async () => {
      setProposal(await api.post<Proposal>(`/api/proposals/${proposal!.proposalId}/reject`, { reason: "Seller declined" }));
      stopWaiting();
      savedDraft.set(null);
    });

  const drafterLabel = (d: { kind: string; model: string }) => (d.kind === "gemini" ? `Gemini · ${d.model}` : t("Fixed wording, no AI"));

  const saving = inr(f.savingsPerOrder.total);
  const box = { l: f.toBox.lengthCm, w: f.toBox.widthCm, h: f.toBox.heightCm };
  const waitingForYes = proposal?.status === "awaiting_approval";
  // Once saved, the ticket's own words are shown, even if the seller has read other drafts since.
  const shown: TicketDraft | null = waitingForYes ? proposal.draft : ticket ? ticket.draft : (proposal?.draft ?? null);
  const parts = (["shipping", "packaging", "returns"] as const).filter((key) => Math.abs(f.savingsPerOrder[key]) >= 0.005).map((key) => {
    const amount = f.savingsPerOrder[key];
    return { key, icon: COMPONENT_WORDS[key].icon, label: <Term id={key}>{t(COMPONENT_WORDS[key][amount < 0 ? "down" : "up"])}</Term>, amount, good: amount >= 0 };
  });

  return (
    <>
      <Progress at={ticket || proposal?.status === "approved" ? 4 : waitingForYes ? 3 : 2} done={ticket ? 3 : 2} steps={isUpload ? 3 : 4} />
      <PageHead title={worthTrying ? t("Use a smaller box and save about {saving} an order", { saving }) : fix === "too_few" ? t("Too few orders to test a smaller box") : t("A smaller box wouldn't save enough")}>
        {!worthTrying ? t("So there is no plan for these orders. Nothing changes in your shop.") : <>{say("This is for {single}.", { single: <Term id="single_order">{t("single orders")}</Term> })} {t("The new box is {l} × {w} × {h} cm.", box)}</>}
      </PageHead>

      {ticket && (
        <section className="ticket-card" aria-label={t("Your saved plan")}>
          <b>✓ {t("You said yes to this plan")}</b>
          <span className="muted">
            <Term id="ticket">{t("Ticket")}</Term> <span className="ticket-id">{ticket.ticketId}</span> · {ticket.approvedBy} · {dateTime(ticket.createdAt)}
          </span>
        </section>
      )}

      {problem && (
        <div className="badge bad" role="alert">
          {tr(problem.text)} {problem.retry && <button className="link" onClick={problem.retry}>{t("Try again")}</button>}
        </div>
      )}
      {worthTrying && !shown && !problem && proposal?.status !== "needs_revision" && (
        <section className="card">
          <p className="muted waiting" role="status"><Spinner /> {restoring ? t("Bringing your plan back…") : t("Preparing your plan…")}</p>
          <RowBones rows={6} />
        </section>
      )}
      {proposal?.status === "needs_revision" && (
        <div className="badge bad">
          <b>{t("This plan didn't pass our checks, so you can't say yes to it.")}</b>
          <ul>{proposal.issues.map((i) => <li key={i}>{tr(i)}</li>)}</ul>
        </div>
      )}
      {proposal?.status === "rejected" && <p className="badge info" role="status">{t("You said no. Nothing was saved, and nothing changes in your shop.")}</p>}

      {shown && (ticket || proposal?.status !== "rejected") && (
        <section className="card review">
          <h2>{ticket && !waitingForYes ? t("The plan you said yes to") : t("Your plan")} {(shown === ticket?.draft ? ticket.drafter : proposal?.drafter)?.kind === "gemini" && <SavedMark of="plan" />}</h2>
          {proposal?.notice && <p className="badge warn">{tr(proposal.notice)}</p>}

          {gemini?.state === "writing" && <GeminiWriting startedAt={gemini.startedAt} reconnecting={gemini.reconnecting} />}
          {gemini?.state === "ready" && (
            <div className="badge ok gemini-ready" role="status">
              <span>{t("Gemini wrote its own version, and it passed the checks.")} <SavedMark of="plan" /></span>
              <button
                onClick={() => {
                  setProposal(gemini.proposal);
                  savedDraft.set({ proposalId: gemini.proposal.proposalId });
                  stopWaiting();
                }}
                disabled={!!busy}
              >
                {t("Show Gemini's version")}
              </button>
            </div>
          )}
          {gemini?.state === "failed" && proposal && (
            <div className="badge warn" role="status">
              {tr(gemini.why)} <button className="link" onClick={() => void askGemini(proposal.proposalId)} disabled={!!busy}>{t("Ask Gemini again")}</button>
            </div>
          )}

          <PlanText draft={shown} of={shown === ticket?.draft ? { kind: "ticket", id: ticket.ticketId } : proposal && { kind: "proposal", id: proposal.proposalId }} saved={shown === ticket?.draft} />
          {proposal && (waitingForYes || proposal.proposalId === ticket?.proposalId) && <Checked proposal={proposal} />}
          {waitingForYes && !ticket && (
            <label className="your-name">
              {t("Your name")} <input value={approver} placeholder={t("Your name")} maxLength={80} onChange={(e) => setApprover(e.target.value)} />
            </label>
          )}
        </section>
      )}

      {worthTrying && (
        <section className="card simple">
          <h2>{t("Where the saving comes from")}</h2>
          <AmountList rows={parts} />
          {f.calibration.matched !== f.calibration.checked && (
            <p className="badge warn">{t("Treat this as a rough guess. Our sample delivery rates don't match the charges in your sheet.")}</p>
          )}
          {isUpload && <p className="badge warn">{t("Check first that your product fits in this box. It's one of MarginLoop's sample boxes.")}</p>}
        </section>
      )}

      <More open={more} onOpen={setMore} hint={t("How the saving was worked out, and the proof behind the plan")}>
        {proposal?.draft && <Proof proposal={proposal} drafter={drafterLabel(proposal.drafter)} />}
        <ForecastDetails forecast={f} />
        {ticket && (
          <section className="card">
            <h2>{t("One plan, one ticket")}</h2>
            <p className="muted">{t("Saying yes twice can't save the plan twice. You always get the same ticket back.")}</p>
            <div className="actions">
              {proposal?.status === "approved" && <BusyButton onClick={approve} busy={busy === "approve"} busyLabel={t("Checking…")} disabled={!!busy}>{t("Say yes again")}</BusyButton>}
              {proposal?.status !== "awaiting_approval" && <BusyButton onClick={() => void draft()} busy={busy === "draft"} busyLabel={t("Preparing…")} disabled={!!busy}>{t("Write another plan")}</BusyButton>}
            </div>
            {approvals.length > 0 && (
              <ol className="approval-log small">
                {approvals.map((r, i) => (
                  <li key={i}>{r.created ? t("Saved as") : t("Returned the same ticket")} <span className="mono">{r.ticket.ticketId}</span></li>
                ))}
              </ol>
            )}
          </section>
        )}
      </More>

      {waitingForYes ? (
        <NextBar text={t("Do you want to try this for two weeks?")}>
          <BusyButton className="primary yes" onClick={approve} busy={busy === "approve"} busyLabel={t("Saving…")} disabled={!!busy}>{t("Yes, start this plan")}</BusyButton>
          <BusyButton onClick={reject} busy={busy === "reject"} busyLabel={t("Wait…")} disabled={!!busy}>{t("No")}</BusyButton>
        </NextBar>
      ) : ticket && !isUpload ? (
        <NextBar text={t("See if the smaller box saved you money")}><a className="button primary" href="#verify">{t("See the result")}</a></NextBar>
      ) : proposal?.status === "rejected" || proposal?.status === "needs_revision" ? (
        <NextBar text={t("Changed your mind?")}><BusyButton className="primary" onClick={() => void draft()} busy={busy === "draft"} busyLabel={t("Preparing…")}>{t("Make a new plan")}</BusyButton></NextBar>
      ) : null}
    </>
  );
}

/** The exact text that gets saved. Nothing is left out or reworded here, because the seller's yes is for these words. */
function PlanText({ draft, of, saved }: { draft: TicketDraft; of: AiText | null; saved: boolean }) {
  const texts = [draft.title, draft.problem, draft.proposal, draft.expected_impact, ...draft.risks];
  return (
    <InMyLanguage of={of} texts={texts} note={saved ? t("The saved plan is in English. This says the same thing.") : t("The plan is saved in English. This says the same thing.")}>
      {(english) => {
        const own = english ? (text: string) => text : (text: string) => tr(text);
        return (
          <article className="draft">
            <Listen id="page-plan" text={[own(draft.title), t("The problem"), own(draft.problem), t("What you will do"), own(draft.proposal), t("What you could gain"), own(draft.expected_impact), t("Be careful about"), ...draft.risks.map(own)].join("\n")} />
            <h3 className="draft-title">{own(draft.title)}</h3>
            <h3>{t("The problem")}</h3>
            <p>{own(draft.problem)}</p>
            <h3>{t("What you will do")}</h3>
            <p>{own(draft.proposal)}</p>
            <h3>{t("What you could gain")}</h3>
            <p>{own(draft.expected_impact)}</p>
            <h3>{t("Be careful about")}</h3>
            <ul>{draft.risks.map((r) => <li key={r}>{own(r)}</li>)}</ul>
          </article>
        );
      }}
    </InMyLanguage>
  );
}

/** One line on who checked the plan. A check that didn't run, or that found something, is never tucked away in the details. */
function Checked({ proposal }: { proposal: Proposal }) {
  const check = proposal.wordingCheck;
  if (proposal.drafter.kind !== "gemini") return <p className="checked ok">✓ {t("The numbers in this plan match your orders.")}</p>;
  if (check?.state !== "checked") return <p className="badge warn">{t("The numbers match your orders, but the second check of the wording didn't run. Read the plan closely.")}</p>;
  const doubts = check.findings.filter((x) => x.verdict !== "ok");
  if (doubts.length) {
    return (
      <div className="badge warn">
        <b>{t("Read this part closely.")}</b>
        <ul>{doubts.map((x) => <li key={x.key}>{tr(x.text)}</li>)}</ul>
      </div>
    );
  }
  return <p className="checked ok">✓ {t("Written by Gemini. The numbers match your orders, and a second AI checked the wording.")}</p>;
}

/** Everything behind the plan: who wrote it, the figures it quotes and the orders it's based on. */
function Proof({ proposal, drafter }: { proposal: Proposal; drafter: string }) {
  const figures = new Map(proposal.evidence.allowedFigures.map((f) => [f.key, f]));
  const why = new Map(proposal.evidence.sourceOrders.map((o) => [o.orderId, o.why]));
  const s = proposal.forecastSummary;
  return (
    <section className="card">
      <h2>{t("The proof behind the plan")}</h2>
      <p className="muted small">
        {proposal.proposalId} · {drafter} · {t("tries: {n}", { n: proposal.attempts })} · {t("draft code")} <span className="mono">{proposal.draftHash ?? "–"}</span>
      </p>
      <div className="proof">
        <div>
          <h3>{t("Success target (set by the system)")}</h3>
          <p className="target">{tr(proposal.target.description)}</p>
          {proposal.evidence.trialDesign && (
            <>
              <h3>{t("How the trial runs (set by the system)")}</h3>
              <p>{tr(proposal.evidence.trialDesign)}</p>
            </>
          )}
          <h3>{t("Forecast")}</h3>
          <p>
            {s.fromBox} → {s.toBox}:{" "}
            {t("{total} per order on {n} eligible orders (shipping {shipping}, packaging {packaging}, returns {returns}).", {
              total: inr(s.savingsPerOrder.total),
              n: s.eligibleOrders,
              shipping: inr(s.savingsPerOrder.shipping),
              packaging: inr(s.savingsPerOrder.packaging),
              returns: inr(s.savingsPerOrder.returns),
            })}
          </p>
          <WordingResult proposal={proposal} />
        </div>
        <div>
          <h3>{t("Figures quoted ✓ match computed values")}</h3>
          <table className="data compact">
            <tbody>
              {proposal.draft!.figures_used.map((x) => {
                const a = figures.get(x.key);
                return (
                  <tr key={x.key}>
                    <td>{a ? tr(a.label) : x.key}</td>
                    <td className="num">{a ? fmtFigure(a) : x.value}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <h3>{t("Cited source orders ✓ from the evidence")}</h3>
          <ul className="order-cites">
            {proposal.draft!.cited_order_ids.map((id) => (
              <li key={id}><span className="mono">{id}</span> <span className="muted small">{tr(why.get(id) ?? "")}</span></li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

/** What the second AI said about the wording. Shown for every draft, so a check that didn't run is never mistaken for a pass. */
function WordingResult({ proposal }: { proposal: Proposal }) {
  const check = proposal.wordingCheck;
  if (check?.state !== "checked") {
    return (
      <>
        <h3>{t("Second AI check: wording")}</h3>
        <p className="muted small">
          {check
            ? `${t("This check didn't run, so read the wording closely.")} ${tr(check.why)}`
            : proposal.drafter.kind === "gemini"
              ? t("This check is turned off, so read the wording closely.")
              : t("Not needed here. This draft is a fixed template, not written by AI.")}
        </p>
      </>
    );
  }
  return (
    <>
      <h3>{t("Second AI check: wording")}</h3>
      <ul className="wording-check">
        {check.findings.map((f) => (
          <li key={f.key} className={f.verdict === "ok" ? "ok" : "look"}>
            {f.verdict === "ok" ? tr(f.text) : <><b>{t("Read this part closely.")}</b> {tr(f.text)}</>}
          </li>
        ))}
      </ul>
      <p className="muted small">
        {t("Checked by {model}. It can make mistakes, so the decision is still yours.", { model: check.model })}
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
          ? t("The connection dropped. Gemini's version is still on its way, and we're reconnecting.")
          : slow
            ? t("Gemini is busy, so its version is taking longer than usual. It can take up to 3 minutes.")
            : t("Gemini is writing its own version. This can take a minute or two.")}{" "}
        {t("You can say yes to this one now, or wait.")}
      </p>
      <span className="clock" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
  );
}
