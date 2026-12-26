import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, messageOf } from "../api";
import { count, inr, inrSigned, pct } from "../format";
import type { ComponentKey, DimensionKey, MarginAnalysis, SourceOrderRow } from "../types";
import { ExplainCard } from "./ExplainCard";
import { RowBones } from "./loading";
import { DataTable, PageHead, Stat } from "./ui";
import { WaterfallChart } from "./WaterfallChart";

const DIM_LABELS: Record<DimensionKey, string> = { zone: "Shipping zone", qty: "Units per order", status: "Order outcome", box: "Box" };

/** `children` go right under the summary. `canAsk` is off for uploads, whose figures never leave MarginLoop. */
export function AnalyzeSection({ analysis, canAsk, children }: { analysis: MarginAnalysis; canAsk: boolean; children?: ReactNode }) {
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
  const lookAt = (component: ComponentKey, by: DimensionKey) => {
    setSelected(component);
    setDimension(by);
    setSegment(null);
    setLimit(8);
    split.current?.focus({ preventScroll: true });
    split.current?.scrollIntoView({ block: "center" });
  };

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
      <PageHead title={fell ? "Why did profit per order fall?" : "How did profit per order change?"}>
        {a.sku.title === a.sku.sku ? a.sku.sku : `${a.sku.title} (${a.sku.sku})`} · {a.baseline.label} vs {a.current.label} · settled orders only
      </PageHead>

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

      {children}
      {canAsk && <ExplainCard onLook={lookAt} />}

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
