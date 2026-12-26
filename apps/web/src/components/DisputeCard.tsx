// Asks TriageAgent, a separate agent, to dispute overcharged shipping. The seller sees its exact ticket and decides.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "../api";
import { dateTime, inr } from "../format";
import { stop, t, tr } from "../i18n";
import type { Dispute, DisputeView } from "../types";
import { InMyLanguage } from "./language";
import { BusyButton, RowBones, Spinner } from "./loading";
import { useToast } from "./toast";
import { DataTable } from "./ui";

const working = (d: Dispute | null | undefined) => d?.state === "asking" || d?.state === "filing";
const MAX_MISSES = 6;

export function DisputeCard({ defaultApprover }: { defaultApprover: string }) {
  const [view, setView] = useState<DisputeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ask" | "approve" | "reject" | null>(null);
  const [approver, setApprover] = useState(defaultApprover);
  const following = useRef<AbortController | null>(null);
  const toast = useToast();

  /** Reads the dispute, and keeps asking while TriageAgent works. Picks up again after a refresh. */
  const follow = useCallback(async (from?: DisputeView) => {
    following.current?.abort();
    const stop = (following.current = new AbortController());
    let v = from;
    let watched = false;
    if (v) setView(v);
    for (let misses = 0; !v || working(v.dispute); ) {
      try {
        watched ||= working(v?.dispute);
        v = await api.get<DisputeView>(`/api/dispute?waitMs=${v ? 20_000 : 0}`, stop.signal);
        misses = 0;
        if (stop.signal.aborted) return;
        setError(null);
        setView(v);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (!(e instanceof ApiError) || !e.passing || ++misses > MAX_MISSES) return setError(messageOf(e));
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** misses, 15_000)));
        if (stop.signal.aborted) return;
      }
    }
    if (watched && location.hash !== "#verify") {
      const ready = v.dispute?.state === "awaiting_approval";
      const text = ready ? t("TriageAgent's dispute is ready for you to read.") : v.dispute?.state === "filed" ? t("TriageAgent filed your dispute.") : t("TriageAgent couldn't finish the dispute.");
      toast.show({ id: "dispute", tone: ready || v.dispute?.state === "filed" ? "ok" : "warn", text, action: { label: t("Go to it"), run: () => void (location.hash = "verify") } });
    }
  }, [toast]);

  useEffect(() => {
    void follow();
    return () => following.current?.abort();
  }, [follow]);

  const send = async (what: "ask" | "approve" | "reject", url: string, body?: unknown) => {
    setBusy(what);
    setError(null);
    try {
      void follow(await api.post<DisputeView>(url, body));
    } catch (e) {
      await follow(); // another tab may have decided already, so show where it really is
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  };
  const ask = () => send("ask", "/api/dispute");
  const decide = (approved: boolean) =>
    send(approved ? "approve" : "reject", "/api/dispute/decision", { approved, proposalHash: view?.dispute?.proposal?.proposal_hash, approvedBy: approver });

  const d = view?.dispute ?? null;
  const request = d?.request ?? view?.request;
  if (view && !request) return null;

  const askButton = (label: string) =>
    view?.connected ? (
      <BusyButton className="primary" onClick={ask} busy={busy === "ask"} busyLabel={t("Asking…")} disabled={!!busy}>{label}</BusyButton>
    ) : (
      <p className="badge warn">{t("TriageAgent isn't connected, so it can't prepare this.")} <a href="#agents">{t("See your helpers")}</a></p>
    );

  return (
    <section className="card dispute">
      <h2>{request ? t("You may have paid {amount} too much for delivery", { amount: inr(request.total_overcharged) }) : t("Checking your delivery charges…")}</h2>
      {!view && !error && <RowBones rows={3} />}
      {request && (
        <>
          <p>
            {request.orders.length === 1 ? t("One order was charged more than our rate list.") : t("{n} orders were charged more than our rate list.", { n: request.orders.length })}{" "}
            {t("TriageAgent, an AI helper, can write the complaint for you. Nothing is filed until you say yes.")}
          </p>
          <details>
            <summary>{t("See the orders that are sent to TriageAgent")}</summary>
          <DataTable
            label={t("Orders billed above the rate table")}
            rows={request.orders}
            rowKey={(o) => o.order_id}
            columns={[
              { head: t("Order"), cell: (o) => <span className="mono">{o.order_id}</span> },
              { head: t("Date"), cell: (o) => o.order_date },
              { head: t("Zone"), cell: (o) => tr(o.zone) },
              { head: t("Billed"), num: true, cell: (o) => inr(o.billed) },
              { head: t("Expected"), num: true, cell: (o) => inr(o.expected) },
              { head: t("Overcharged"), num: true, cell: (o) => inr(o.overcharged) },
            ]}
            total={[t("Total"), null, null, null, null, <b>{inr(request.total_overcharged)}</b>]}
          />
          </details>
        </>
      )}
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={() => { setError(null); void follow(); }}>{t("Check again")}</button></p>}

      {view && !d && <div className="dispute-next">{askButton(t("Write my complaint"))}</div>}

      {d?.state === "asking" && <Working text={t("TriageAgent is preparing your dispute.")} since={d.updatedAt} />}
      {d?.state === "filing" && <Working text={t("Approved. TriageAgent is filing the ticket.")} since={d.updatedAt} />}

      {d?.state === "awaiting_approval" && d.proposal && (
        <div className="dispute-review">
          <h3>{t("Read the complaint first")}</h3>
          <TicketText p={d.proposal} />
          <p className="small">{t("Every order and amount matches what MarginLoop sent. The wording is TriageAgent's, so read it before you approve.")}</p>
          <p className="muted small">{t("This goes into TriageAgent's practice ticket system, not to a real marketplace.")}</p>
          <div className="actions">
            <label>
              {t("Your name")} <input value={approver} maxLength={80} onChange={(e) => setApprover(e.target.value)} />
            </label>
            <BusyButton className="primary" onClick={() => decide(true)} busy={busy === "approve"} busyLabel={t("Filing…")} disabled={!!busy || !approver.trim()}>{t("Yes, file it")}</BusyButton>
            <BusyButton onClick={() => decide(false)} busy={busy === "reject"} busyLabel={t("Wait…")} disabled={!!busy}>{t("No")}</BusyButton>
          </div>
        </div>
      )}

      {d?.state === "filed" && d.ticket && (
        <>
          <div className="badge ok" role="status">
            <b>{t("Filed as {id} in TriageAgent's practice system.", { id: d.ticket.number })}</b>{" "}
            {t(d.ticket.assigned ? "It's with {team}." : "It hasn't been passed to {team} yet.", { team: d.ticket.team })} {t("Approved by {name}.", { name: d.approvedBy ?? "" })}{" "}
            {t("No real marketplace was contacted.")}
          </div>
          {d.proposal && (
            <details>
              <summary>{t("Read the complaint")}</summary>
              <TicketText p={d.proposal} />
            </details>
          )}
        </>
      )}
      {d?.state === "rejected" && (
        <div className="dispute-next">
          <p className="badge info" role="status">{t("You rejected this dispute. Nothing was filed.")}</p>
          {askButton(t("Ask for a new one"))}
        </div>
      )}
      {d?.state === "failed" && (
        <div className="dispute-next">
          <p className="badge warn" role="alert">{tr(d.error ?? "")}</p>
          {askButton(t("Try again"))}
        </div>
      )}
      {d?.state === "unconfirmed" && (
        <div className="dispute-next">
          <p className="badge warn" role="alert">{tr(d.error ?? "")}</p>
          {askButton(t("Check whether it was filed"))}
        </div>
      )}

      {d?.history && d.history.length > 1 && (
        <details>
          <summary>{t("What happened so far")}</summary>
          <ol className="history">
            {d.history.map((h, i) => (
              <li key={i}>
                <time className="muted" dateTime={h.at}>{dateTime(h.at)}</time>
                <span>{tr(h.text)}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
      {d?.link && (
        <p className="dispute-link">
          <a href={d.link} target="_blank" rel="noopener noreferrer">{t("See this dispute in TriageAgent")}</a> <span className="muted small">{t("Opens its own site. If it's asleep, it takes about half a minute.")}</span>
        </p>
      )}
    </section>
  );
}

function TicketText({ p }: { p: NonNullable<Dispute["proposal"]> }) {
  return (
    <InMyLanguage of={{ kind: "dispute", id: "" }} texts={[p.ticket.short_description, p.ticket.description, p.why_this_team]} note={t("The complaint itself is in English. This says the same thing.")}>
      {(english) => {
        const own = english ? (text: string) => text : (text: string) => tr(text);
        return (
          <>
            <blockquote className="agent-quote">
              <b>{own(p.ticket.short_description)}</b>
              <p>{own(p.ticket.description)}</p>
            </blockquote>
            <dl className="facts">
              <div><dt>{t("Goes to")}</dt><dd>{p.team}{stop()} {own(p.why_this_team)}</dd></div>
              {p.citations.length > 0 && <div><dt>{t("Help articles used")}</dt><dd>{[...new Set(p.citations.map((c) => c.title))].join(", ")}</dd></div>}
            </dl>
          </>
        );
      }}
    </InMyLanguage>
  );
}

function Working({ text, since }: { text: string; since: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000));
  return (
    <div className="badge info gemini-writing">
      <Spinner />
      <p role="status">{text}{seconds > 12 && ` ${t("If it was asleep, waking up takes about half a minute.")}`} {t("You can leave this screen.")}</p>
      <span className="clock" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
  );
}
