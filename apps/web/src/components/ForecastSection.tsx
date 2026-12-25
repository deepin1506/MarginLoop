import { useState } from "react";
import { count, inr, inrSigned } from "../format";
import type { BoxForecast } from "../types";

const LABELS = { shipping: "Forward shipping", packaging: "Packaging", returns: "Returns (reverse shipping)" } as const;

export function ForecastSection({ forecast: f, isUpload }: { forecast: BoxForecast; isUpload: boolean }) {
  const [limit, setLimit] = useState(10);
  const rows = [...f.rows].sort((a, b) => b.saving - a.saving || a.orderId.localeCompare(b.orderId));
  const calibrated = f.calibration.matched === f.calibration.checked;

  return (
    <section className="card" id="forecast">
      <header className="section-head">
        <span className="step-num">2</span>
        <div>
          <h2>What if single-unit orders ship in a smaller box?</h2>
          <p className="muted">
            {f.fromBox.boxCode} ({f.fromBox.lengthCm}×{f.fromBox.widthCm}×{f.fromBox.heightCm} cm) → {f.toBox.boxCode} (
            {f.toBox.lengthCm}×{f.toBox.widthCm}×{f.toBox.heightCm} cm) · replaying {count(f.eligibleOrders)} eligible orders
          </p>
        </div>
      </header>

      <div className="tiles">
        <div className="tile emphasis">
          <div className="tile-label">Projected savings per order</div>
          <div className="tile-value">{inr(f.savingsPerOrder.total)}</div>
          <div className="tile-sub">on {count(f.eligibleOrders)} eligible orders</div>
        </div>
        <div className="tile">
          <div className="tile-label">On the later month's eligible orders</div>
          <div className="tile-value">{inr(f.periodSavings, true)}</div>
          <div className="tile-sub">{count(f.excluded.length)} orders excluded</div>
        </div>
        <div className="tile">
          <div className="tile-label">Success target</div>
          <div className="tile-value">≥ {inr(f.target.minSavingsPerOrder, true)}</div>
          <div className="tile-sub">per settled order, at least {f.target.minSettledOrders} orders</div>
        </div>
      </div>

      <table className="data">
        <thead>
          <tr>
            <th>Per eligible order</th>
            <th className="num">Today ({f.fromBox.boxCode})</th>
            <th className="num">Projected ({f.toBox.boxCode})</th>
            <th className="num">Saving</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((k) => (
            <tr key={k}>
              <td>{LABELS[k]}</td>
              <td className="num">{inr(f.before[k])}</td>
              <td className="num">{inr(f.after[k])}</td>
              <td className="num">{inrSigned(f.savingsPerOrder[k])}</td>
            </tr>
          ))}
          <tr className="total-row">
            <td>Total</td>
            <td className="num">{inr(f.before.shipping + f.before.packaging + f.before.returns)}</td>
            <td className="num">{inr(f.after.shipping + f.after.packaging + f.after.returns)}</td>
            <td className="num">{inrSigned(f.savingsPerOrder.total)}</td>
          </tr>
        </tbody>
      </table>

      <p className={`badge ${calibrated ? "ok" : "warn"}`}>
        {calibrated ? "✓" : "!"} Calibration: {f.calibration.note}
        {!calibrated && " The forecast uses sample rates that don't match these real fees, so treat the savings as a rough guide."}
      </p>
      {isUpload && (
        <p className="muted small">
          {f.fromBox.boxCode} and {f.toBox.boxCode} are MarginLoop's sample boxes. Check that your product fits {f.toBox.lengthCm}×{f.toBox.widthCm}×{f.toBox.heightCm} cm before you try this.
        </p>
      )}

      <h3>Assumptions</h3>
      <ul className="assumptions">
        {f.assumptions.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <p className="target">{f.target.description}</p>

      <details>
        <summary>Eligible orders, recalculated ({count(f.rows.length)})</summary>
        <table className="data orders">
          <thead>
            <tr>
              <th>Order</th>
              <th>Zone</th>
              <th>Outcome</th>
              <th className="num">Billed kg</th>
              <th className="num">Shipping</th>
              <th className="num">Saving</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((r) => (
              <tr key={r.orderId}>
                <td className="mono">{r.orderId}</td>
                <td>{r.zone}</td>
                <td>{r.status}</td>
                <td className="num">{r.billedBeforeKg} → {r.billedAfterKg}</td>
                <td className="num">{inr(r.before.shipping, true)} → {inr(r.after.shipping, true)}</td>
                <td className="num">{inr(r.saving)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 50)}>Show more</button>}
      </details>
    </section>
  );
}
