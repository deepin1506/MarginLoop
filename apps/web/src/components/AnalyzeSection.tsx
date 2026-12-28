import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "../api";
import { fixState } from "../fix";
import { biggest, replyTo } from "../helper";
import { count, inr, inrSigned, pct } from "../format";
import { stop, t, tr } from "../i18n";
import type { BoxForecast, ComponentKey, DimensionKey, MarginAnalysis, SourceOrderRow, Ticket } from "../types";
import { COMPONENT_WORDS } from "../words";
import { ChecksCard } from "./ChecksCard";
import { ExplainCard } from "./ExplainCard";
import { Term } from "./Help";
import { say } from "./language";
import { Listen } from "./Listen";
import { RowBones } from "./loading";
import { AmountList, DataTable, Icon, More, NextBar, PageHead, Progress, Stat } from "./ui";
import { WaterfallChart } from "./WaterfallChart";

const DIM_LABELS: Record<DimensionKey, string> = { zone: "Shipping zone", qty: "Units per order", status: "Order outcome", box: "Box" };

interface Props {
  analysis: MarginAnalysis;
  forecast: BoxForecast;
  ticket: Ticket | null;
  isUpload: boolean;
  /** Go under the details, such as what the seller told us about an upload. */
  children?: ReactNode;
  /** The way to the seller's own sheets, or back to the sample shop. */
  shop: ReactNode;
}

/** The problem: how much less each order earns, the biggest reasons, and one thing to do about it. */
export function AnalyzeSection({ analysis: a, forecast: f, ticket, isUpload, children, shop }: Props) {
  const [open, setOpen] = useState(false);
  const [look, setLook] = useState<{ component: ComponentKey; by: DimensionKey } | null>(null);
  const seen = useCallback(() => setLook(null), []);

  const change = a.current.profitPerOrder - a.baseline.profitPerOrder;
  const fell = change < 0;
  const reasons = biggest(a, fell);
  const amount = inr(Math.abs(change));
  const now = count(a.current.settledOrders);
  const before = count(a.baseline.settledOrders);
  const max = Math.max(a.baseline.profitPerOrder, a.current.profitPerOrder, 0.01);
  const fix = fixState(f);
  const worthTrying = fix === "worth_trying";
  const saving = inr(f.savingsPerOrder.total);
  const shopNow = { analysis: a, forecast: f, ticket, isUpload };
  const aloud = [...replyTo("why", shopNow).lines, t("What you can do") + stop(), replyTo("plan", { ...shopNow, ticket: null }).lines[0]].join("\n");

  return (
    <>
      <Progress at={1} done={ticket ? (ticket.verification ? 4 : 3) : 0} steps={isUpload ? 3 : 4} />
      <PageHead action={<Listen id="page-analyze" text={aloud} />} title={t(fell ? "You earn {amount} less on each order" : "You earn {amount} more on each order", { amount })}>
        {tr(a.sku.title === a.sku.sku ? a.sku.sku : a.sku.title)}{stop()} {say("This is the average for {paid}.", { paid: <Term id="paid_orders">{t("orders you've been paid for")}</Term> })}
      </PageHead>

      <section className="card simple">
        <div className="then-now">
          {[a.baseline, a.current].map((p, i) => (
            <div key={p.id} className={i === 0 ? "then" : fell ? "now bad" : "now good"}>
              <span>{tr(p.label)}</span>
              <b>{inr(p.profitPerOrder)}</b>
              <span className="amount-bar" aria-hidden><i style={{ width: `${(Math.max(p.profitPerOrder, 0) / max) * 100}%` }} /></span>
            </div>
          ))}
        </div>
        <p className="plain">
          {a.current.settledOrders > a.baseline.settledOrders
            ? t(fell ? "You sold more ({now} orders, up from {before}), but kept less from each one." : "You sold more ({now} orders, up from {before}), and kept more from each one.", { now, before })
            : t("Paid orders: {before} in {first}, {now} in {second}.", { now, before, first: a.baseline.label, second: a.current.label })}
        </p>
        {reasons.length > 0 && (
          <>
            <h2>{t(fell ? "Why? The biggest reasons" : "What helped most")}</h2>
            <AmountList
              rows={reasons.map((d) => ({
                key: d.key,
                icon: COMPONENT_WORDS[d.key].icon,
                label: <Term id={d.key}>{t(COMPONENT_WORDS[d.key][fell ? "down" : "up"])}</Term>,
                amount: d.delta,
                good: !fell,
              }))}
            />
          </>
        )}
      </section>

      <section className="card fix">
        <span className="fix-icon"><Icon name="bulb" /></span>
        <div>
          <h2>{t("What you can do")}</h2>
          <p>
            {worthTrying
              ? say("Send {single} in a smaller box. It could save you about {saving} on each of them.", { single: <Term id="single_order">{t("single orders")}</Term>, saving })
              : fix === "too_few"
                ? t("There are too few single orders to test a smaller box yet. Try again with more orders.")
                : t("A smaller box wouldn't save enough on these orders, so there is no change to suggest right now.")}
          </p>
        </div>
      </section>

      <ChecksCard
        shopKey={`${a.seller.sellerId}:${a.baseline.id}:${a.current.id}`}
        beforeLabel={a.baseline.label}
        nowLabel={a.current.label}
        suggestingSmallerBox={worthTrying && !ticket}
      />

      {!isUpload && (
        <ExplainCard
          onLook={(component, by) => {
            setOpen(true);
            setLook({ component, by });
          }}
        />
      )}

      <More open={open} onOpen={setOpen} hint={t("Charts, tables and every order behind these numbers")}>
        {children}
        <AnalyzeDetails analysis={a} look={look} onLooked={seen} />
      </More>
      {shop}

      {ticket && !isUpload ? (
        <NextBar text={t("See if the smaller box saved you money")}><a className="button primary" href="#verify">{t("See the result")}</a></NextBar>
      ) : ticket ? (
        <NextBar text={t("You said yes to this plan")}><a className="button primary" href="#plan">{t("Read the plan")}</a></NextBar>
      ) : worthTrying ? (
        <NextBar text={t("Read the plan to save about {saving} an order", { saving })}><a className="button primary" href="#plan">{t("See the plan")}</a></NextBar>
      ) : null}
    </>
  );
}

/** The full working behind the simple screen. */
function AnalyzeDetails({ analysis, look, onLooked }: { analysis: MarginAnalysis; look: { component: ComponentKey; by: DimensionKey } | null; onLooked: () => void }) {
  const a = analysis;
  const worst = a.drivers[0]!;
  const [selected, setSelected] = useState<ComponentKey>(worst.key);
  const [dimension, setDimension] = useState<DimensionKey>("zone");
  const [segment, setSegment] = useState<string | null>(null);
  const [period, setPeriod] = useState<string>(a.current.id);
  const [orders, setOrders] = useState<SourceOrderRow[] | null>(null);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [limit, setLimit] = useState(8);

  const split = useRef<HTMLHeadingElement>(null);
  // Drilldown pointed at a split, so show that one.
  useEffect(() => {
    if (!look) return;
    setSelected(look.component);
    setDimension(look.by);
    setSegment(null);
    setLimit(8);
    split.current?.focus({ preventScroll: true });
    split.current?.scrollIntoView({ block: "center" });
    onLooked();
  }, [look, onLooked]);

  const step = a.waterfall.steps.find((s) => s.key === selected)!;
  const breakdown = a.breakdowns[selected][dimension];

  useEffect(() => {
    const q = new URLSearchParams({ component: selected, period });
    if (segment) {
      q.set("dimension", dimension);
      q.set("segment", segment);
    }
    setOrders(null);
    setOrdersError(null);
    // Cancelled when the choice changes, so orders for an older choice can't show under the new heading.
    const stop = new AbortController();
    api.get<{ rows: SourceOrderRow[] }>(`/api/analysis/orders?${q}`, stop.signal).then(
      (r) => !stop.signal.aborted && setOrders(r.rows),
      (e) => !stop.signal.aborted && setOrdersError(messageOf(e)),
    );
    return () => stop.abort();
  }, [selected, dimension, segment, period, tries]);

  const ordersChange = a.current.settledOrders / a.baseline.settledOrders - 1;
  const unitsChange = a.current.units / a.baseline.units - 1;
  const profitChange = a.current.profitPerOrder - a.baseline.profitPerOrder;
  const fell = profitChange < 0;
  const reasons = biggest(a, fell);

  return (
    <>
      <section className="card">
        <p className="headline">
          {t(unitsChange >= 0 ? "Sales went up {percent}." : "Sales went down {percent}.", { percent: pct(Math.abs(unitsChange)) })}{" "}
          {t(fell ? "Each order now earns {amount} less." : "Each order now earns {amount} more.", { amount: inr(Math.abs(profitChange)) })}
          {reasons.length > 0 && (
            <>
              {" "}{t(fell ? "What pulled it down most, per order:" : "What helped most, per order:")}{" "}
              {reasons.map((d, i) => (
                <span key={d.key}>
                  {i > 0 && ", "}
                  <b>{tr(d.label)}</b> ({inrSigned(d.delta)})
                </span>
              ))}{stop()}
            </>
          )}
        </p>
        <div className="stats">
          <Stat
            lead
            label={t("Profit per order")}
            value={inr(a.current.profitPerOrder)}
            sub={<Change from={inr(a.baseline.profitPerOrder)} delta={inrSigned(profitChange)} />}
          />
          <Stat
            label={t("Total profit")}
            value={inr(a.current.totalProfit, true)}
            sub={<Change from={inr(a.baseline.totalProfit, true)} delta={inrSigned(a.current.totalProfit - a.baseline.totalProfit).replace(/\.\d\d$/, "")} />}
          />
          <Stat label={t("Settled orders")} value={count(a.current.settledOrders)} sub={<Change from={count(a.baseline.settledOrders)} delta={pctSigned(ordersChange)} />} />
          <Stat label={t("Units sold")} value={count(a.current.units)} sub={<Change from={count(a.baseline.units)} delta={pctSigned(unitsChange)} />} />
        </div>
      </section>

      <section className="card">
        <h2>{t("What changed in each order")}</h2>
        <WaterfallChart
          waterfall={a.waterfall}
          startLabel={tr(a.baseline.label)}
          endLabel={tr(a.current.label)}
          selected={selected}
          onSelect={(k) => {
            setSelected(k as ComponentKey);
            setSegment(null);
            setLimit(8);
          }}
        />
        <details className="formula">
          <summary>{t("How profit per order is calculated")}</summary>
          <p>{tr(a.formula)}</p>
        </details>
      </section>

      <section className="card">
        <div className="card-head">
          <h2 ref={split} tabIndex={-1}>
            {t("{label}: {from} → {to} per order", { label: tr(step.label), from: inr(step.baseValue), to: inr(step.currentValue) })}{" "}
            <span className={step.delta < 0 ? "neg" : "pos"}>{t("({amount} profit)", { amount: inrSigned(step.delta) })}</span>
          </h2>
          <label>
            {t("Split by")}{" "}
            <select value={dimension} onChange={(e) => { setDimension(e.target.value as DimensionKey); setSegment(null); }}>
              {(Object.keys(DIM_LABELS) as DimensionKey[]).map((d) => (
                <option key={d} value={d}>{t(DIM_LABELS[d])}</option>
              ))}
            </select>
          </label>
        </div>
        <DataTable
          label={`${tr(step.label)}: ${t(DIM_LABELS[dimension])}`}
          rows={breakdown.segments}
          rowKey={(s) => s.segment}
          rowClass={(s) => (segment === s.segment ? "is-selected" : "")}
          columns={[
            { head: t(DIM_LABELS[dimension]), cell: (s) => tr(s.segment) },
            { head: t("Share of orders"), num: true, cell: (s) => <>{pct(s.baseShare)} → {pct(s.currentShare)}</> },
            { head: t("Per order"), num: true, cell: (s) => <>{s.baseAvg === null ? "–" : inr(s.baseAvg)} → {s.currentAvg === null ? "–" : inr(s.currentAvg)}</> },
            { head: t("Mix"), num: true, cell: (s) => inrSigned(s.mixEffect) },
            { head: t("Rate"), num: true, cell: (s) => inrSigned(s.rateEffect) },
            { head: t("Total"), num: true, cell: (s) => <b>{inrSigned(s.total)}</b> },
            {
              head: "",
              cell: (s) => (
                <button className="link" onClick={() => setSegment(segment === s.segment ? null : s.segment)}>
                  {segment === s.segment ? t("Show all orders") : t("Show orders")}
                </button>
              ),
            },
          ]}
        />
        <p className="muted small">
          {t("Mix = change from the segment's share of orders moving. Rate = change in the cost per order within the segment.")}{" "}
          {t("Signs show the change in cost per order, so + means more cost. The rows add up to the change of {amount}.", { amount: inrSigned(breakdown.delta) })}
        </p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>
            {t("Source orders")}{segment ? ` · ${tr(segment)}` : ""} <span className="muted">{orders && count(orders.length)}</span>
          </h2>
          <div className="seg-toggle" role="group" aria-label={t("Period")}>
            {[a.baseline, a.current].map((p) => (
              <button key={p.id} className={period === p.id ? "on" : ""} aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>{tr(p.label)}</button>
            ))}
          </div>
        </div>
        {!orders && !ordersError && (
          <>
            <p className="sr-only" role="status">{t("Loading orders…")}</p>
            <RowBones rows={8} />
          </>
        )}
        {ordersError && (
          <div className="badge bad" role="alert">
            {t("The orders didn't load.")} {tr(ordersError)} <button className="link" onClick={() => setTries((n) => n + 1)}>{t("Try again")}</button>
          </div>
        )}
        {orders?.length === 0 && <p className="muted">{t("No orders match this choice.")}</p>}
        {orders && orders.length > 0 && (
          <>
            <DataTable
              label={t("Source orders")}
              rows={orders.slice(0, limit)}
              rowKey={(r) => r.orderId}
              columns={[
                { head: t("Order"), cell: (r) => <span className="mono">{r.orderId}</span> },
                { head: t("Date"), cell: (r) => r.orderDate },
                { head: t("Zone"), cell: (r) => tr(r.zone) },
                { head: t("Units"), num: true, cell: (r) => r.qty },
                { head: t("Box"), cell: (r) => r.boxCode },
                { head: t("Outcome"), cell: (r) => tr(r.status) },
                { head: tr(step.label), num: true, cell: (r) => inr(r.componentValue) },
                { head: t("Order profit"), num: true, cell: (r) => inr(r.profit), className: (r) => (r.profit < 0 ? "neg" : "") },
              ]}
            />
            {orders.length > limit && (
              <button className="link" onClick={() => setLimit((l) => l + 40)}>{t("Show more ({n} left)", { n: orders.length - limit })}</button>
            )}
          </>
        )}
      </section>
    </>
  );
}

const pctSigned = (n: number) => `${n < 0 ? "−" : "+"}${pct(Math.abs(n))}`;

function Change({ from, delta }: { from: string; delta: string }) {
  const neg = delta.startsWith("−");
  return (
    <>
      {t("was {from}", { from })} <span className={neg ? "neg" : "pos"}>{neg ? "▼" : "▲"} {delta}</span>
    </>
  );
}
