import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "../api";
import { count, inr, inrSigned, pct } from "../format";
import { t } from "../i18n";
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

const longDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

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
          <p className="badge bad" role="alert">{error} <button className="link" onClick={() => void verify()}>{t("Try again")}</button></p>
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

      {error && <p className="badge bad" role="alert">{error}</p>}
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
