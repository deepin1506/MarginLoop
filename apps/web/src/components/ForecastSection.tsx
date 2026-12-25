import { useState } from "react";
import { count, inr, inrSigned } from "../format";
import type { BoxForecast } from "../types";
import { DataTable, PageHead, Stat } from "./ui";

const LABELS = { shipping: "Forward shipping", packaging: "Packaging", returns: "Returns (reverse shipping)" } as const;

export function ForecastSection({ forecast: f, isUpload }: { forecast: BoxForecast; isUpload: boolean }) {
  const [limit, setLimit] = useState(10);
  const rows = [...f.rows].sort((a, b) => b.saving - a.saving || a.orderId.localeCompare(b.orderId));
  const calibrated = f.calibration.matched === f.calibration.checked;

  return (
    <>
      <PageHead title="What if single-unit orders ship in a smaller box?">
        {f.fromBox.boxCode} ({f.fromBox.lengthCm}×{f.fromBox.widthCm}×{f.fromBox.heightCm} cm) → {f.toBox.boxCode} ({f.toBox.lengthCm}×{f.toBox.widthCm}×
        {f.toBox.heightCm} cm) · replaying {count(f.eligibleOrders)} eligible orders
      </PageHead>

      <section className="card">
        <div className="stats">
          <Stat lead label="Projected savings per order" value={inr(f.savingsPerOrder.total)} sub={`on ${count(f.eligibleOrders)} eligible orders`} />
          <Stat label="On the later month's eligible orders" value={inr(f.periodSavings, true)} sub={`${count(f.excluded.length)} orders excluded`} />
          <Stat label="Success target" value={`≥ ${inr(f.target.minSavingsPerOrder, true)}`} sub={`per settled order, at least ${f.target.minSettledOrders} orders`} />
        </div>
      </section>

      <section className="card">
        <h2>Where the saving comes from</h2>
        <DataTable
          label="Cost per eligible order, today and projected"
          rows={Object.keys(LABELS) as (keyof typeof LABELS)[]}
          rowKey={(k) => k}
          columns={[
            { head: "Per eligible order", cell: (k) => LABELS[k] },
            { head: `Today (${f.fromBox.boxCode})`, num: true, cell: (k) => inr(f.before[k]) },
            { head: `Projected (${f.toBox.boxCode})`, num: true, cell: (k) => inr(f.after[k]) },
            { head: "Saving", num: true, cell: (k) => inrSigned(f.savingsPerOrder[k]) },
          ]}
          total={[
            "Total",
            inr(f.before.shipping + f.before.packaging + f.before.returns),
            inr(f.after.shipping + f.after.packaging + f.after.returns),
            inrSigned(f.savingsPerOrder.total),
          ]}
        />
        <p className={`badge ${calibrated ? "ok" : "warn"}`}>
          {calibrated ? "✓" : "!"} Calibration: {f.calibration.note}
          {!calibrated && " The forecast uses sample rates that don't match these real fees, so treat the savings as a rough guide."}
        </p>
        {isUpload && (
          <p className="muted small">
            {f.fromBox.boxCode} and {f.toBox.boxCode} are MarginLoop's sample boxes. Check that your product fits {f.toBox.lengthCm}×{f.toBox.widthCm}×{f.toBox.heightCm} cm before you try this.
          </p>
        )}
      </section>

      <section className="card">
        <h2>What this forecast assumes</h2>
        <ul className="assumptions">
          {f.assumptions.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
        <p className="target">{f.target.description}</p>
        <details>
          <summary>Eligible orders, recalculated ({count(f.rows.length)})</summary>
          <DataTable
            label="Eligible orders, recalculated"
            rows={rows.slice(0, limit)}
            rowKey={(r) => r.orderId}
            columns={[
              { head: "Order", cell: (r) => <span className="mono">{r.orderId}</span> },
              { head: "Zone", cell: (r) => r.zone },
              { head: "Outcome", cell: (r) => r.status },
              { head: "Billed kg", num: true, cell: (r) => <>{r.billedBeforeKg} → {r.billedAfterKg}</> },
              { head: "Shipping", num: true, cell: (r) => <>{inr(r.before.shipping, true)} → {inr(r.after.shipping, true)}</> },
              { head: "Saving", num: true, cell: (r) => inr(r.saving) },
            ]}
          />
          {rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 50)}>Show more</button>}
        </details>
      </section>
    </>
  );
}
