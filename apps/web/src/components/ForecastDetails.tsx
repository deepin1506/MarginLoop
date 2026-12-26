import { useState } from "react";
import { count, inr, inrSigned } from "../format";
import { t, tr } from "../i18n";
import type { BoxForecast } from "../types";
import { DataTable, Stat } from "./ui";

const LABELS = { shipping: "Forward shipping", packaging: "Packaging", returns: "Returns (reverse shipping)" } as const;

/** The working behind the plan's saving. What the seller must not miss stays on the plan itself. */
export function ForecastDetails({ forecast: f }: { forecast: BoxForecast }) {
  const [limit, setLimit] = useState(10);
  const rows = [...f.rows].sort((a, b) => b.saving - a.saving || a.orderId.localeCompare(b.orderId));
  const calibrated = f.calibration.matched === f.calibration.checked;

  return (
    <>
      <section className="card">
        <h2>{t("The forecast")}</h2>
        <p className="muted">
          {f.fromBox.boxCode} ({f.fromBox.lengthCm}×{f.fromBox.widthCm}×{f.fromBox.heightCm} cm) → {f.toBox.boxCode} ({f.toBox.lengthCm}×{f.toBox.widthCm}×
          {f.toBox.heightCm} cm) · {t("replaying {n} eligible orders", { n: count(f.eligibleOrders) })}
        </p>
        <div className="stats">
          <Stat lead label={t("Projected savings per order")} value={inr(f.savingsPerOrder.total)} sub={t("on {n} eligible orders", { n: count(f.eligibleOrders) })} />
          <Stat label={t("On the later month's eligible orders")} value={inr(f.periodSavings, true)} sub={t("{n} orders excluded", { n: count(f.excluded.length) })} />
          <Stat label={t("Success target")} value={`≥ ${inr(f.target.minSavingsPerOrder, true)}`} sub={t("per settled order, at least {n} orders", { n: f.target.minSettledOrders })} />
        </div>
      </section>

      <section className="card">
        <h2>{t("Where the saving comes from")}</h2>
        <DataTable
          label={t("Cost per eligible order, today and projected")}
          rows={Object.keys(LABELS) as (keyof typeof LABELS)[]}
          rowKey={(k) => k}
          columns={[
            { head: t("Per eligible order"), cell: (k) => t(LABELS[k]) },
            { head: `${t("Today")} (${f.fromBox.boxCode})`, num: true, cell: (k) => inr(f.before[k]) },
            { head: `${t("Projected")} (${f.toBox.boxCode})`, num: true, cell: (k) => inr(f.after[k]) },
            { head: t("Saving"), num: true, cell: (k) => inrSigned(f.savingsPerOrder[k]) },
          ]}
          total={[
            t("Total"),
            inr(f.before.shipping + f.before.packaging + f.before.returns),
            inr(f.after.shipping + f.after.packaging + f.after.returns),
            inrSigned(f.savingsPerOrder.total),
          ]}
        />
        <p className={`badge ${calibrated ? "ok" : "warn"}`}>
          {calibrated ? "✓" : "!"} {t("Calibration:")} {tr(f.calibration.note)}
          {!calibrated && ` ${t("The forecast uses sample rates that don't match these real fees, so treat the savings as a rough guide.")}`}
        </p>
      </section>

      <section className="card">
        <h2>{t("What this forecast assumes")}</h2>
        <ul className="assumptions">
          {f.assumptions.map((s) => (
            <li key={s}>{tr(s)}</li>
          ))}
        </ul>
        <p className="target">{tr(f.target.description)}</p>
        <details>
          <summary>{t("Eligible orders, recalculated")} ({count(f.rows.length)})</summary>
          <DataTable
            label={t("Eligible orders, recalculated")}
            rows={rows.slice(0, limit)}
            rowKey={(r) => r.orderId}
            columns={[
              { head: t("Order"), cell: (r) => <span className="mono">{r.orderId}</span> },
              { head: t("Zone"), cell: (r) => tr(r.zone) },
              { head: t("Outcome"), cell: (r) => tr(r.status) },
              { head: t("Billed kg"), num: true, cell: (r) => <>{r.billedBeforeKg} → {r.billedAfterKg}</> },
              { head: t("Shipping"), num: true, cell: (r) => <>{inr(r.before.shipping, true)} → {inr(r.after.shipping, true)}</> },
              { head: t("Saving"), num: true, cell: (r) => inr(r.saving) },
            ]}
          />
          {rows.length > limit && <button className="link" onClick={() => setLimit((l) => l + 50)}>{t("Show more")}</button>}
        </details>
      </section>
    </>
  );
}
