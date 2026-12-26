import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "../api";
import { count, inr, inrSigned, longDate, pct } from "../format";
import { t, tr } from "../i18n";
import type { GroupComparison, Ticket, TrialVerification } from "../types";
import { DisputeCard } from "./DisputeCard";
import { Term } from "./Help";
import { RowBones, Spinner } from "./loading";
import { DataTable, Icon, More, NextBar, PageHead, Progress, Stat, type IconName } from "./ui";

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

interface Answer {
  tone: "ok" | "warn" | "bad";
  title: string;
  text: string;
  saved: number;
  savedOn: string;
}

/**
 * The verdict in one line. It leads with delivery and packing, because those are compared order by order.
 * Returns only count towards a plain "yes" when delivery and packing reach the goal without them.
 */
function answerOf(v: TrialVerification): Answer {
  const goal = inr(v.target.minSavingsPerOrder, true);
  const sure = { saved: v.savingsExcludingReturns, savedOn: t("saved on delivery and packing, for each order") };
  const all = { saved: v.observedSavings.total, savedOn: t("saved on each order, with returns counted") };
  if (v.verdict === "insufficient_data") return { tone: "warn", title: t("It's too early to say"), text: t("Only {n} orders are paid so far. We need at least {min}.", { n: count(v.settledOrders), min: v.target.minSettledOrders }), ...all };
  if (v.verdict === "not_met") return { tone: "bad", title: t("No, it didn't save enough"), text: t("The goal was {goal} an order.", { goal }), ...all };
  if (v.metExcludingReturns) return { tone: "ok", title: t("Yes, the smaller box worked"), text: t("The goal was {goal} an order.", { goal }), ...sure };
  return { tone: "warn", title: t("It looks good, but wait a little"), text: t("The goal was {goal} an order. It was reached only because fewer items came back, and that can change.", { goal }), ...all };
}

export function VerifySection({ active, ticket, onTicket }: { active: boolean; ticket: Ticket | null; onTicket: (t: Ticket) => void }) {
  const [v, setV] = useState<TrialVerification | null>(null);
  const [groups, setGroups] = useState<GroupComparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const asking = useRef(false);

  const verify = async () => {
    if (asking.current) return;
    asking.current = true;
    setError(null);
    try {
      const res = await api.post<{ ticket: Ticket; verification: TrialVerification; comparison?: GroupComparison }>(`/api/tickets/${ticket!.ticketId}/verify`);
      setV(res.verification);
      setGroups(res.comparison ?? null);
      onTicket(res.ticket);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      asking.current = false;
    }
  };

  // Opening this screen is enough to see the result.
  const id = ticket?.ticketId;
  useEffect(() => {
    if (active && id && !v) void verify();
  }, [active, id]);

  if (!ticket) {
    return (
      <>
        <Progress at={4} done={2} />
        <PageHead title={t("Nothing to check yet")}>{t("First say yes to the plan. Then this screen tells you if it saved you money.")}</PageHead>
        <NextBar text={t("Read the plan first")}><a className="button primary" href="#plan">{t("See the plan")}</a></NextBar>
      </>
    );
  }
  if (!v) {
    return (
      <>
        <Progress at={4} done={3} />
        <PageHead title={t("Did the smaller box help?")} />
        {error ? (
          <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={() => void verify()}>{t("Try again")}</button></p>
        ) : (
          <section className="card">
            <p className="muted waiting" role="status"><Spinner /> {t("Checking your payments…")}</p>
            <RowBones rows={5} />
          </section>
        )}
      </>
    );
  }

  const a = answerOf(v);
  const returns = groups?.parts.find((p) => p.key === "returns");
  const returnsProven = returns?.verdict === "proven";
  const paid = t("This counts the {n} test orders you've been paid for.", { n: count(v.settledOrders) });
  const lines: { key: string; icon: IconName; tone: string; text: ReactNode }[] = [
    // The headline already gives this amount when it's the one that decided the answer.
    ...(a.saved === v.savingsExcludingReturns ? [] : [{ key: "part", icon: "truck" as const, tone: "", text: t("Delivery and packing alone saved {amount} an order.", { amount: inr(v.savingsExcludingReturns) }) }]),
    {
      key: "returns",
      icon: returnsProven ? "verify" : "clock",
      tone: returnsProven ? "ok" : "warn",
      text: returnsProven
        ? t("Returns cost {amount} less on each order.", { amount: inr(v.observedSavings.returns) })
        : <><Term id="returns">{t("Returns")}</Term>: {t(v.observedSavings.returns >= 0 ? "{amount} less an order, but only {n} items came back. It's too early to thank the new box." : "{amount} more an order, but only {n} items came back. It's too early to blame the new box.", { amount: inr(Math.abs(v.observedSavings.returns)), n: v.returnedSettledOrders })}</>,
    },
    ...(v.pending.length ? [{ key: "pending", icon: "clock" as const, tone: "warn", text: t("{n} more orders are waiting for payment. They aren't counted yet.", { n: count(v.pending.length) }) }] : []),
  ];

  return (
    <>
      <Progress at={4} done={3} />
      <PageHead title={t("Did the smaller box help?")}>
        {t("This is a sample shop, so we jumped ahead to {date} to show you the result.", { date: longDate(v.settlementAsOf) })}
      </PageHead>

      <section className={`card simple answer ${a.tone}`}>
        <div className="answer-head" role="status">
          <span className="answer-icon"><Icon name={a.tone === "ok" ? "verify" : a.tone === "warn" ? "clock" : "alert"} /></span>
          <div>
            <h2>{a.title}</h2>
            <p className="answer-saved"><b className={a.saved < 0 ? "neg" : "pos"}>{inr(a.saved)}</b> {a.savedOn}</p>
            <p>{a.text} {paid}</p>
          </div>
        </div>
        <ul className="answer-lines">
          {lines.map((l) => <li key={l.key} className={l.tone}><Icon name={l.icon} /><span>{l.text}</span></li>)}
        </ul>
      </section>

      {error && <p className="badge bad" role="alert">{tr(error)}</p>}
      {v.exceptions.length > 0 && <DisputeCard defaultApprover={ticket.approvedBy} />}

      <More open={more} onOpen={setMore} hint={t("The fair comparison, the limits of this result and every order")}>
        <VerifyDetails v={v} groups={groups} />
      </More>
    </>
  );
}

/** The full working behind the answer. */
function VerifyDetails({ v, groups }: { v: TrialVerification; groups: GroupComparison | null }) {
  const [limit, setLimit] = useState(10);
  const [pendingLimit, setPendingLimit] = useState(10);
  return (
    <>
          <section className="card">
            <div className={`verdict ${VERDICT[v.verdict].cls}`}>
              <span className="verdict-icon" aria-hidden>{VERDICT[v.verdict].icon}</span>
              <div>
                <h2>{t(VERDICT[v.verdict].text)}</h2>
                <p>{tr(v.verdictReason)}</p>
                <p className="small">
                  {t(v.metExcludingReturns ? "Shipping and packaging alone: {amount} per order. That meets the target on its own." : "Shipping and packaging alone: {amount} per order. That misses the target on its own.", { amount: inr(v.savingsExcludingReturns) })}{" "}
                  {t("The saving is {percent} of the forecast.", { percent: pct(v.realizationRate) })}
                </p>
              </div>
            </div>
            <div className="stats">
              <Stat lead label={t("Observed saving per order")} value={inr(v.observedSavings.total)} sub={t("forecast was {amount}", { amount: inr(v.projectedSavings.total) })} />
              <Stat label={t("Settled (compared)")} value={count(v.settledOrders)} sub={t("of {n} trial orders", { n: count(v.trialOrders) })} />
              <Stat label={t("Pending (excluded)")} value={count(v.pending.length)} sub={t("as of {date}", { date: longDate(v.settlementAsOf) })} />
              <Stat label={t("Not in trial")} value={count(v.notInTrial.length)} sub={t("multi-unit, old box")} />
            </div>
          </section>

          {groups && <GroupsCard c={groups} beforeAfter={v.observedSavings.total} />}

          <section className="card">
            <h2>{t("Forecast against what happened")}</h2>
            <DataTable
              label={t("Projected and observed cost per settled order")}
              rows={[...ROWS]}
              rowKey={(r) => r.k}
              columns={[
                { head: t("Per settled order"), cell: (r) => t(r.label) },
                { head: t("Old box (same orders)"), num: true, cell: ({ k }) => (k === "returns" ? `${inr(v.baselinePerOrder.returns)}*` : inr(v.counterfactualPerOrder[k])) },
                { head: t("Projected"), num: true, cell: ({ k }) => inr(v.projectedPerOrder[k]) },
                { head: t("Observed"), num: true, cell: ({ k }) => inr(v.observedPerOrder[k]) },
                { head: t("Projected saving"), num: true, cell: ({ k }) => inrSigned(v.projectedSavings[k]) },
                { head: t("Observed saving"), num: true, cell: ({ k }) => <b>{inrSigned(v.observedSavings[k])}</b> },
              ]}
              total={[
                t("Total vs target ≥ {amount}", { amount: inr(v.target.minSavingsPerOrder, true) }), null, null, null,
                inrSigned(v.projectedSavings.total),
                <b>{inrSigned(v.observedSavings.total)}</b>,
              ]}
            />
            <p className="muted small">
              {t("Shipping and packaging are compared with the same settled orders priced in the old box, which removes zone-mix effects.")}{" "}
              {t("*Returns are compared with the pre-trial rate per eligible order, because whether an order gets returned can't be replayed.")}
            </p>
          </section>

          {(v.cautions.length > 0 || v.exceptions.length > 0) && (
            <section className="card">
              <h2>{t("Before you trust this result")}</h2>
              {v.cautions.length > 0 && (
                <ul className="cautions">
                  {v.cautions.map((c) => <li key={c}>{tr(c)}</li>)}
                </ul>
              )}
              {v.exceptions.length > 0 && (
                <>
                  <h3>{t("Billed above the projected slab")} ({v.exceptions.length})</h3>
                  <ul className="assumptions">
                    {v.exceptions.map((e) => (
                      <li key={e.orderId}><span className="mono">{e.orderId}</span>: {tr(e.note)}</li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}

          <div className="two-col">
            <section className="card">
              <h2>{t("Settled trial orders")} <span className="muted">{v.rows.length}</span></h2>
              <DataTable
                label={t("Settled trial orders")}
                rows={v.rows.slice(0, limit)}
                rowKey={(r) => r.orderId}
                rowClass={(r) => (r.billedAboveProjection ? "flag" : "")}
                columns={[
                  { head: t("Order"), cell: (r) => <span className="mono">{r.orderId}</span> },
                  { head: t("Zone"), cell: (r) => tr(r.zone) },
                  { head: t("Outcome"), cell: (r) => tr(r.status) },
                  { head: t("Shipping"), num: true, cell: (r) => <>{inr(r.observed.shipping, true)} <span className="muted">{t("vs {amount}", { amount: inr(r.counterfactual.shipping, true) })}</span></> },
                  { head: t("Returns"), num: true, cell: (r) => inr(r.observed.returns, true) },
                ]}
              />
              {v.rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 60)}>{t("Show all")}</button>}
            </section>
            <section className="card">
              <h2>{t("Still pending")} <span className="muted">{v.pending.length}</span></h2>
              <p className="muted small">{t("Not counted in any figure above. Look again after these settle.")}</p>
              <DataTable
                label={t("Pending trial orders")}
                rows={v.pending.slice(0, pendingLimit)}
                rowKey={(p) => p.orderId}
                columns={[
                  { head: t("Order"), cell: (p) => <span className="mono">{p.orderId}</span> },
                  { head: t("Date"), cell: (p) => p.orderDate },
                  { head: t("Zone"), cell: (p) => tr(p.zone) },
                  { head: t("Days"), num: true, cell: (p) => p.daysSinceOrder },
                ]}
              />
              {v.pending.length > pendingLimit && <button className="link" onClick={() => setPendingLimit(v.pending.length)}>{t("Show all")}</button>}
            </section>
          </div>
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
      <h2>{t("Was it the new box, or just December?")}</h2>
      <p className="muted">
        {t("During the trial, every second single-mug order stayed in the old box. Both groups shipped on the same dates, so the season can't explain a difference between them.")}{" "}
        {t("The {amount} above is measured differently: its returns part compares December with October.", { amount: inr(beforeAfter) })}
      </p>
      <ul className="ranges">
        {c.parts.map((p) => {
          const verdict = PART_VERDICT[p.verdict];
          const hasRange = p.low !== null && p.high !== null;
          return (
            <li key={p.key} className={p.verdict}>
              <div className="range-head">
                <b>{tr(p.label)}</b>
                <span className={`badge ${verdict.cls}`}>{t(verdict.text)}</span>
              </div>
              <div className="range-saving">
                <b>{inrSigned(p.saving)}</b> <span className="muted small">{hasRange ? t("likely {low} to {high}", { low: inrSigned(p.low), high: inrSigned(p.high) }) : t("not enough orders for a range")}</span>
              </div>
              {hasRange && (
                <div className="range-track" aria-hidden>
                  <span className="range-zero" style={{ left: at(0) }} />
                  <span className="range-bar" style={{ left: at(p.low), right: `calc(100% - ${at(p.high)})` }} />
                  <span className="range-dot" style={{ left: at(p.saving) }} />
                </div>
              )}
              <div className="muted small">{t("Old box {old} · new box {new} per settled order", { old: inr(p.oldBox), new: inr(p.newBox) })}</div>
            </li>
          );
        })}
      </ul>
      <p className="muted small range-key">
        {t("The dot is the saving per order, the bar its likely range, and the thin line is zero. A bar that crosses the line could be a saving or a loss.")}{" "}
        {t("Returns, and the total that includes them, also need at least {n} returned orders in each group before they count as proven.", { n: c.minReturnedPerGroup })}
      </p>
      <ul className="cautions">
        {c.findings.map((f) => <li key={f}>{tr(f)}</li>)}
      </ul>
      <p className="muted small">
        {t("Settled orders compared: {a} of {b} in {old}, {c} of {d} in {new}.", { a: count(c.oldGroup.settled), b: count(c.oldGroup.orders), old: c.oldGroup.boxCode, c: count(c.newGroup.settled), d: count(c.newGroup.orders), new: c.newGroup.boxCode })}{" "}
        {t("The ranges are 95% ranges, and rough while few orders have come back.")}
      </p>
    </section>
  );
}
