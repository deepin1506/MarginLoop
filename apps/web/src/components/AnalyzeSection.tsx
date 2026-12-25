import { useEffect, useState } from "react";
import { api } from "../api";
import { count, inr, inrSigned, pct } from "../format";
import type { ComponentKey, DimensionKey, MarginAnalysis, SourceOrderRow } from "../types";
import { WaterfallChart } from "./WaterfallChart";

const DIM_LABELS: Record<DimensionKey, string> = { zone: "Shipping zone", qty: "Units per order", status: "Order outcome", box: "Box" };

export function AnalyzeSection({ analysis }: { analysis: MarginAnalysis }) {
  const a = analysis;
  const worst = a.drivers[0]!;
  const [selected, setSelected] = useState<ComponentKey>(worst.key);
  const [dimension, setDimension] = useState<DimensionKey>("zone");
  const [segment, setSegment] = useState<string | null>(null);
  const [period, setPeriod] = useState<string>(a.current.id);
  const [orders, setOrders] = useState<SourceOrderRow[] | null>(null);
  const [limit, setLimit] = useState(12);

  const step = a.waterfall.steps.find((s) => s.key === selected)!;
  const breakdown = a.breakdowns[selected][dimension];

  useEffect(() => {
    const q = new URLSearchParams({ component: selected, period });
    if (segment) {
      q.set("dimension", dimension);
      q.set("segment", segment);
    }
    setOrders(null);
    api.get<{ rows: SourceOrderRow[] }>(`/api/analysis/orders?${q}`).then((r) => setOrders(r.rows));
  }, [selected, dimension, segment, period]);

  const ordersChange = a.current.settledOrders / a.baseline.settledOrders - 1;
  const unitsChange = a.current.units / a.baseline.units - 1;
  const profitChange = a.current.profitPerOrder - a.baseline.profitPerOrder;
  const fell = profitChange < 0;
  const reasons = (fell ? a.drivers : [...a.drivers].reverse()).filter((d) => (fell ? d.delta < -0.005 : d.delta > 0.005)).slice(0, 3);

  return (
    <section className="card" id="analyze">
      <header className="section-head">
        <span className="step-num">1</span>
        <div>
          <h2>{fell ? "Why did profit per order fall?" : "How did profit per order change?"}</h2>
          <p className="muted">
            {a.sku.title === a.sku.sku ? a.sku.sku : `${a.sku.title} (${a.sku.sku})`} · {a.baseline.label} vs {a.current.label} · settled orders only
          </p>
        </div>
      </header>

      <div className="tiles">
        <Tile label="Settled orders" before={count(a.baseline.settledOrders)} after={count(a.current.settledOrders)} delta={pctSigned(ordersChange)} good />
        <Tile label="Units sold" before={count(a.baseline.units)} after={count(a.current.units)} delta={pctSigned(unitsChange)} good />
        <Tile
          label="Profit per order"
          before={inr(a.baseline.profitPerOrder)}
          after={inr(a.current.profitPerOrder)}
          delta={inrSigned(a.current.profitPerOrder - a.baseline.profitPerOrder)}
          emphasis
        />
        <Tile
          label="Total profit"
          before={inr(a.baseline.totalProfit, true)}
          after={inr(a.current.totalProfit, true)}
          delta={inrSigned(a.current.totalProfit - a.baseline.totalProfit).replace(/\.\d\d$/, "")}
        />
      </div>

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

      <details className="formula">
        <summary>How profit per order is calculated</summary>
        <p>{a.formula}</p>
      </details>

      <WaterfallChart
        waterfall={a.waterfall}
        startLabel={a.baseline.label}
        endLabel={a.current.label}
        selected={selected}
        onSelect={(k) => {
          setSelected(k as ComponentKey);
          setSegment(null);
          setLimit(12);
        }}
      />

      <div className="drill">
        <div className="drill-head">
          <h3>
            {step.label}: {inr(step.baseValue)} → {inr(step.currentValue)} per order{" "}
            <span className={step.delta < 0 ? "neg" : "pos"}>({inrSigned(step.delta)} profit)</span>
          </h3>
          <label>
            Split by{" "}
            <select value={dimension} onChange={(e) => { setDimension(e.target.value as DimensionKey); setSegment(null); }}>
              {(Object.keys(DIM_LABELS) as DimensionKey[]).map((d) => (
                <option key={d} value={d}>{DIM_LABELS[d]}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">
          Mix = change from the segment's share of orders moving. Rate = change in the cost per order within the segment.
          Signs show the change in cost per order, so + means more cost. The rows add up to the change of {inrSigned(breakdown.delta)}.
        </p>
        <table className="data">
          <thead>
            <tr>
              <th>{DIM_LABELS[dimension]}</th>
              <th className="num">Share of orders</th>
              <th className="num">Per order</th>
              <th className="num">Mix</th>
              <th className="num">Rate</th>
              <th className="num">Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {breakdown.segments.map((s) => (
              <tr key={s.segment} className={segment === s.segment ? "is-selected" : ""}>
                <td>{s.segment}</td>
                <td className="num">{pct(s.baseShare)} → {pct(s.currentShare)}</td>
                <td className="num">{s.baseAvg === null ? "–" : inr(s.baseAvg)} → {s.currentAvg === null ? "–" : inr(s.currentAvg)}</td>
                <td className="num">{inrSigned(s.mixEffect)}</td>
                <td className="num">{inrSigned(s.rateEffect)}</td>
                <td className="num"><b>{inrSigned(s.total)}</b></td>
                <td>
                  <button className="link" onClick={() => setSegment(segment === s.segment ? null : s.segment)}>
                    {segment === s.segment ? "All orders" : "Orders"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="drill-head">
          <h4>
            Source orders{segment ? ` · ${segment}` : ""} · {orders ? count(orders.length) : "…"} orders
          </h4>
          <div className="seg-toggle" role="group" aria-label="Period">
            {[a.baseline, a.current].map((p) => (
              <button key={p.id} className={period === p.id ? "on" : ""} onClick={() => setPeriod(p.id)}>{p.label}</button>
            ))}
          </div>
        </div>
        {orders && (
          <>
            <table className="data orders">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Date</th>
                  <th>Zone</th>
                  <th className="num">Units</th>
                  <th>Box</th>
                  <th>Outcome</th>
                  <th className="num">{step.label}</th>
                  <th className="num">Order profit</th>
                </tr>
              </thead>
              <tbody>
                {orders.slice(0, limit).map((r) => (
                  <tr key={r.orderId}>
                    <td className="mono">{r.orderId}</td>
                    <td>{r.orderDate}</td>
                    <td>{r.zone}</td>
                    <td className="num">{r.qty}</td>
                    <td>{r.boxCode}</td>
                    <td>{r.status}</td>
                    <td className="num">{inr(r.componentValue)}</td>
                    <td className={`num ${r.profit < 0 ? "neg" : ""}`}>{inr(r.profit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {orders.length > limit && (
              <button className="link" onClick={() => setLimit((l) => l + 40)}>Show more ({orders.length - limit} left)</button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

const pctSigned = (n: number) => `${n < 0 ? "−" : "+"}${pct(Math.abs(n))}`;

function Tile(p: { label: string; before: string; after: string; delta: string; good?: boolean; emphasis?: boolean }) {
  const neg = p.delta.startsWith("−");
  return (
    <div className={`tile${p.emphasis ? " emphasis" : ""}`}>
      <div className="tile-label">{p.label}</div>
      <div className="tile-value">{p.after}</div>
      <div className="tile-sub">
        from {p.before} <span className={neg ? "neg" : p.good ? "pos" : ""}>{neg ? "▼" : "▲"} {p.delta}</span>
      </div>
    </div>
  );
}
