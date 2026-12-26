import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "../api";
import { fixState } from "../fix";
import { count, inr, inrSigned, pct } from "../format";
import { t } from "../i18n";
import type { BoxForecast, ComponentKey, DimensionKey, MarginAnalysis, SourceOrderRow, Ticket } from "../types";
import { COMPONENT_WORDS } from "../words";
import { ExplainCard } from "./ExplainCard";
import { Term } from "./Help";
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
  const reasons = (fell ? a.drivers : [...a.drivers].reverse()).filter((d) => (fell ? d.delta < -0.005 : d.delta > 0.005)).slice(0, 3);
  const amount = inr(Math.abs(change));
  const now = count(a.current.settledOrders);
  const before = count(a.baseline.settledOrders);
  const max = Math.max(a.baseline.profitPerOrder, a.current.profitPerOrder, 0.01);
  const fix = fixState(f);
  const worthTrying = fix === "worth_trying";
  const saving = inr(f.savingsPerOrder.total);

  return (
    <>
      <Progress at={1} done={ticket ? (ticket.verification ? 4 : 3) : 0} steps={isUpload ? 3 : 4} />
      <PageHead title={t(fell ? "You earn {amount} less on each order" : "You earn {amount} more on each order", { amount })}>
        {a.sku.title === a.sku.sku ? a.sku.sku : a.sku.title}. {t("This is the average for")} <Term id="paid_orders">{t("orders you've been paid for")}</Term>.
      </PageHead>

      <section className="card simple">
        <div className="then-now">
          {[a.baseline, a.current].map((p, i) => (
            <div key={p.id} className={i === 0 ? "then" : fell ? "now bad" : "now good"}>
              <span>{p.label}</span>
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
              ? <>{t("Send")} <Term id="single_order">{t("single orders")}</Term> {t("in a smaller box. It could save you about {saving} on each of them.", { saving })}</>
              : fix === "too_few"
                ? t("There are too few single orders to test a smaller box yet. Try again with more orders.")
                : t("A smaller box wouldn't save enough on these orders, so there is no change to suggest right now.")}
          </p>
        </div>
      </section>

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
  const reasons = (fell ? a.drivers : [...a.drivers].reverse()).filter((d) => (fell ? d.delta < -0.005 : d.delta > 0.005)).slice(0, 3);

  return (
    <>
      <section className="card">
        <p className="headline">
          Sales went {unitsChange >= 0 ? "up" : "down"} {pct(Math.abs(unitsChange))}, {fell === unitsChange > 0 ? "but" : "and"} each order now earns{" "}
          {inr(Math.abs(profitChange))} {fell ? "less" : "more"}.
          {reasons.length > 0 && (
            <>
              {" "}The biggest {fell ? "drag" : "gain"}{reasons.length > 1 ? "s are" : " is"}{" "}
              {reasons.map((d, i) => (
                <span key={d.key}>
                  {i > 0 && (i === reasons.length - 1 ? " and " : ", ")}
                  <b>{d.label.toLowerCase()}</b> ({inrSigned(d.delta)})
                </span>
              ))}{" "}
              per order.
            </>
          )}
        </p>
        <div className="stats">
          <Stat
            lead
            label="Profit per order"
            value={inr(a.current.profitPerOrder)}
            sub={<Change from={inr(a.baseline.profitPerOrder)} delta={inrSigned(profitChange)} />}
          />
          <Stat
            label="Total profit"
            value={inr(a.current.totalProfit, true)}
            sub={<Change from={inr(a.baseline.totalProfit, true)} delta={inrSigned(a.current.totalProfit - a.baseline.totalProfit).replace(/\.\d\d$/, "")} />}
          />
          <Stat label="Settled orders" value={count(a.current.settledOrders)} sub={<Change from={count(a.baseline.settledOrders)} delta={pctSigned(ordersChange)} />} />
          <Stat label="Units sold" value={count(a.current.units)} sub={<Change from={count(a.baseline.units)} delta={pctSigned(unitsChange)} />} />
        </div>
      </section>

      <section className="card">
        <h2>What changed in each order</h2>
        <WaterfallChart
          waterfall={a.waterfall}
          startLabel={a.baseline.label}
          endLabel={a.current.label}
          selected={selected}
          onSelect={(k) => {
            setSelected(k as ComponentKey);
            setSegment(null);
            setLimit(8);
          }}
        />
        <details className="formula">
          <summary>How profit per order is calculated</summary>
          <p>{a.formula}</p>
        </details>
      </section>

      <section className="card">
        <div className="card-head">
          <h2 ref={split} tabIndex={-1}>
            {step.label}: {inr(step.baseValue)} → {inr(step.currentValue)} per order{" "}
            <span className={step.delta < 0 ? "neg" : "pos"}>({inrSigned(step.delta)} profit)</span>
          </h2>
          <label>
            Split by{" "}
            <select value={dimension} onChange={(e) => { setDimension(e.target.value as DimensionKey); setSegment(null); }}>
              {(Object.keys(DIM_LABELS) as DimensionKey[]).map((d) => (
                <option key={d} value={d}>{DIM_LABELS[d]}</option>
              ))}
            </select>
          </label>
        </div>
        <DataTable
          label={`${step.label} by ${DIM_LABELS[dimension].toLowerCase()}`}
          rows={breakdown.segments}
          rowKey={(s) => s.segment}
          rowClass={(s) => (segment === s.segment ? "is-selected" : "")}
          columns={[
            { head: DIM_LABELS[dimension], cell: (s) => s.segment },
            { head: "Share of orders", num: true, cell: (s) => <>{pct(s.baseShare)} → {pct(s.currentShare)}</> },
            { head: "Per order", num: true, cell: (s) => <>{s.baseAvg === null ? "–" : inr(s.baseAvg)} → {s.currentAvg === null ? "–" : inr(s.currentAvg)}</> },
            { head: "Mix", num: true, cell: (s) => inrSigned(s.mixEffect) },
            { head: "Rate", num: true, cell: (s) => inrSigned(s.rateEffect) },
            { head: "Total", num: true, cell: (s) => <b>{inrSigned(s.total)}</b> },
            {
              head: "",
              cell: (s) => (
                <button className="link" onClick={() => setSegment(segment === s.segment ? null : s.segment)}>
                  {segment === s.segment ? "Show all orders" : "Show orders"}
                </button>
              ),
            },
          ]}
        />
        <p className="muted small">
          Mix = change from the segment's share of orders moving. Rate = change in the cost per order within the segment.
          Signs show the change in cost per order, so + means more cost. The rows add up to the change of {inrSigned(breakdown.delta)}.
        </p>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>
            Source orders{segment ? ` · ${segment}` : ""} <span className="muted">{orders && count(orders.length)}</span>
          </h2>
          <div className="seg-toggle" role="group" aria-label="Period">
            {[a.baseline, a.current].map((p) => (
              <button key={p.id} className={period === p.id ? "on" : ""} aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>{p.label}</button>
            ))}
          </div>
        </div>
        {!orders && !ordersError && (
          <>
            <p className="sr-only" role="status">Loading orders…</p>
            <RowBones rows={8} />
          </>
        )}
        {ordersError && (
          <div className="badge bad" role="alert">
            The orders didn't load. {ordersError} <button className="link" onClick={() => setTries((n) => n + 1)}>Try again</button>
          </div>
        )}
        {orders?.length === 0 && <p className="muted">No orders match this choice.</p>}
        {orders && orders.length > 0 && (
          <>
            <DataTable
              label="Source orders"
              rows={orders.slice(0, limit)}
              rowKey={(r) => r.orderId}
              columns={[
                { head: "Order", cell: (r) => <span className="mono">{r.orderId}</span> },
                { head: "Date", cell: (r) => r.orderDate },
                { head: "Zone", cell: (r) => r.zone },
                { head: "Units", num: true, cell: (r) => r.qty },
                { head: "Box", cell: (r) => r.boxCode },
                { head: "Outcome", cell: (r) => r.status },
                { head: step.label, num: true, cell: (r) => inr(r.componentValue) },
                { head: "Order profit", num: true, cell: (r) => inr(r.profit), className: (r) => (r.profit < 0 ? "neg" : "") },
              ]}
            />
            {orders.length > limit && (
              <button className="link" onClick={() => setLimit((l) => l + 40)}>Show more ({orders.length - limit} left)</button>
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
      from {from} <span className={neg ? "neg" : "pos"}>{neg ? "▼" : "▲"} {delta}</span>
    </>
  );
}
