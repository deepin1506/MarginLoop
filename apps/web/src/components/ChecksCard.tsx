// Orders and delivery areas worth checking first, computed by core rules (never a score out of 100).

import { useEffect, useState } from "react";
import { api, messageOf } from "../api";
import { count, inr } from "../format";
import { t, tr } from "../i18n";
import type { OrderChecks, PayoutCode, PayoutFlag, Zone } from "../types";
import { Term } from "./Help";
import { say } from "./language";
import { RowBones } from "./loading";
import { DataTable } from "./ui";

const ZONE_HEAD: Record<Zone, string> = {
  local: "Local",
  regional: "Regional",
  national: "National",
};

const PAYOUT_CODES: readonly PayoutCode[] = ["refund_on_delivered", "refund_above_sale", "delivery_overcharged"];

function payoutSummary(code: PayoutCode, items: PayoutFlag[]): { line: string; next: string } {
  const total = inr(items.reduce((sum, x) => sum + x.amount, 0));
  const n = count(items.length);
  if (code === "refund_on_delivered") {
    return {
      line:
        items.length === 1
          ? t("1 delivered order still had a refund of {amount} deducted.", { amount: total })
          : t("{n} delivered orders still had refunds totalling {amount} deducted.", { n, amount: total }),
      next: t("Next step: check these order IDs in your settlement sheet and ask support why a delivered order was refunded."),
    };
  }
  if (code === "refund_above_sale") {
    return {
      line:
        items.length === 1
          ? t("1 order had a refund {amount} higher than its sale amount.", { amount: total })
          : t("{n} orders had refunds {amount} higher than their sale amounts in all.", { n, amount: total }),
      next: t("Next step: compare the refund and sale columns for these orders in your settlement sheet."),
    };
  }
  return {
    line:
      items.length === 1
        ? t("1 order was charged {amount} above the rate list for delivery.", { amount: total })
        : t("{n} orders were charged {amount} above the rate list for delivery in all.", { n, amount: total }),
    next: t("Next step: check the billed parcel weight on these orders in your shipping report."),
  };
}

interface Props {
  shopKey: string;
  beforeLabel: string;
  nowLabel: string;
  suggestingSmallerBox: boolean;
}

export function ChecksCard({ shopKey, beforeLabel, nowLabel, suggestingSmallerBox }: Props) {
  const [checks, setChecks] = useState<OrderChecks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setChecks(null);
    setError(null);
    setOpenIds({});
    const stop = new AbortController();
    api.get<OrderChecks>("/api/checks", stop.signal).then(
      (r) => !stop.signal.aborted && setChecks(r),
      (e) => !stop.signal.aborted && setError(messageOf(e)),
    );
    return () => stop.abort();
  }, [shopKey, tries]);

  const toggle = (id: string) => setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));

  const hasFlags = checks !== null && (checks.returnJumps.length > 0 || checks.payouts.length > 0);
  const biggest = checks
    ? [...checks.areas].sort((a, b) => b.now.paidOrders - a.now.paidOrders || b.before.paidOrders - a.before.paidOrders)[0]
    : undefined;
  const flaggedZones = new Set(checks?.returnJumps.map((j) => j.zone) ?? []);
  const payoutGroups = checks
    ? PAYOUT_CODES.map((code) => ({ code, items: checks.payouts.filter((p) => p.code === code) })).filter((g) => g.items.length > 0)
    : [];

  return (
    <section className="card checks" aria-labelledby="checks-title">
      <div className="card-head">
        <h2 id="checks-title">{t("Orders to check")}</h2>
        {hasFlags && <span className="badge warn checks-badge">{t("Worth checking")}</span>}
      </div>

      {!checks && !error && (
        <>
          <p className="sr-only" role="status">{t("Checking your orders…")}</p>
          <RowBones rows={3} />
        </>
      )}

      {error && (
        <div className="badge bad" role="alert">
          {t("The order checks didn't load.")} {tr(error)} <button className="link" onClick={() => setTries((n) => n + 1)}>{t("Try again")}</button>
        </div>
      )}

      {checks && !checks.returnsComparable && (
        <p className="plain">
          {t("There are too few paid orders in each area to compare returns yet (an area needs at least {minPaid} in both months).", {
            minPaid: count(checks.limits.minPaidOrders),
          })}
          {checks.payouts.length === 0 && (
            <>
              {" "}
              {t("Payouts in {now} look fine.", { now: tr(nowLabel) })}
            </>
          )}
        </p>
      )}

      {checks && checks.returnsComparable && !hasFlags && (
        <p className="plain">
          {t("Nothing unusual stands out in returns by area or in payouts.")}{" "}
          {biggest &&
            t(
              "In your biggest area ({zone}), {nowReturned} of {nowPaid} paid orders came back in {now}, compared with {beforeReturned} of {beforePaid} in {before}.",
              {
                zone: t(biggest.zone),
                nowReturned: count(biggest.now.returned),
                nowPaid: count(biggest.now.paidOrders),
                now: tr(nowLabel),
                beforeReturned: count(biggest.before.returned),
                beforePaid: count(biggest.before.paidOrders),
                before: tr(beforeLabel),
              },
            )}
        </p>
      )}

      {checks && hasFlags && (
        <ul className="check-flags">
          {checks.returnJumps.map((j) => {
            const id = `jump_${j.zone}`;
            const shown = openIds[id] === true;
            const mostlyDamaged = j.nowDamaged * 2 > j.nowReturned;
            const allDamaged = j.nowDamaged === j.nowReturned;
            return (
              <li key={id} className="check-flag">
                <p>
                  <b>
                    {t("{zone} returns went from {beforeReturned} of {beforePaid} orders to {nowReturned} of {nowPaid}.", {
                      zone: t(ZONE_HEAD[j.zone]),
                      beforeReturned: count(j.beforeReturned),
                      beforePaid: count(j.beforePaid),
                      nowReturned: count(j.nowReturned),
                      nowPaid: count(j.nowPaid),
                    })}
                  </b>{" "}
                  {t("Estimated extra cost: about {amount}.", { amount: inr(j.extraCost, true) })}{" "}
                  {allDamaged
                    ? t("All {returned} came back damaged.", { returned: count(j.nowReturned) })
                    : t("{damaged} of the {returned} returned orders came back damaged.", {
                        damaged: count(j.nowDamaged),
                        returned: count(j.nowReturned),
                      })}
                </p>
                <p className="small">
                  {mostlyDamaged
                    ? suggestingSmallerBox
                      ? t("Next step: most came back damaged. Check the padding before you try a smaller box.")
                      : t("Next step: most came back damaged, so check the box and inner padding for this route.")
                    : t("Next step: check the return reasons and product details on these orders.")}
                </p>
                <button type="button" className="link" aria-expanded={shown} onClick={() => toggle(id)}>
                  {shown ? t("Hide order IDs") : t("Show order IDs ({n})", { n: count(j.orderIds.length) })}
                </button>
                {shown && (
                  <p className="check-orders">
                    <span className="muted small">{t("Costliest first:")}</span>{" "}
                    {j.orderIds.map((orderId, i) => (
                      <span key={orderId}>
                        <span className="mono">{orderId}</span>
                        {i < j.orderIds.length - 1 ? ", " : ""}
                      </span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}

          {payoutGroups.map(({ code, items }) => {
            const id = `payout_${code}`;
            const shown = openIds[id] === true;
            const text = payoutSummary(code, items);
            return (
              <li key={id} className="check-flag">
                <p>
                  <b>{text.line}</b>
                </p>
                <p className="small">{text.next}</p>
                <button type="button" className="link" aria-expanded={shown} onClick={() => toggle(id)}>
                  {shown ? t("Hide order IDs") : t("Show order IDs ({n})", { n: count(items.length) })}
                </button>
                {shown && (
                  <p className="check-orders">
                    {items.map((x, i) => (
                      <span key={`${x.orderId}_${x.code}`}>
                        <span className="mono">{x.orderId}</span> ({inr(x.amount)})
                        {i < items.length - 1 ? ", " : ""}
                      </span>
                    ))}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {checks && (
        <details>
          <summary>{t("Return risk by delivery area and how we check")}</summary>
          {checks.areas.length > 0 && (
            <DataTable
              label={t("Return risk by delivery area")}
              rows={checks.areas}
              rowKey={(r) => r.zone}
              rowClass={(r) => (flaggedZones.has(r.zone) ? "flag" : "")}
              columns={[
                { head: t("Zone"), cell: (r) => tr(r.zone) },
                {
                  head: t("{month}: returned", { month: tr(beforeLabel) }),
                  num: true,
                  cell: (r) =>
                    t("{returned} of {paid} ({damaged} damaged)", {
                      returned: count(r.before.returned),
                      paid: count(r.before.paidOrders),
                      damaged: count(r.before.damaged),
                    }),
                },
                {
                  head: t("{month}: risk per order", { month: tr(beforeLabel) }),
                  num: true,
                  cell: (r) => inr(r.before.riskPerOrder),
                },
                {
                  head: t("{month}: returned", { month: tr(nowLabel) }),
                  num: true,
                  cell: (r) =>
                    t("{returned} of {paid} ({damaged} damaged)", {
                      returned: count(r.now.returned),
                      paid: count(r.now.paidOrders),
                      damaged: count(r.now.damaged),
                    }),
                },
                {
                  head: t("{month}: risk per order", { month: tr(nowLabel) }),
                  num: true,
                  cell: (r) => <b>{inr(r.now.riskPerOrder)}</b>,
                },
              ]}
            />
          )}
          <p className="muted small">
            {say("Return risk per order = money lost on {returns} in that area ÷ {paid} in that area.", {
              returns: <Term id="returns">{t("returns")}</Term>,
              paid: <Term id="paid_orders">{t("orders you've been paid for")}</Term>,
            })}
          </p>
          <p className="muted small">
            {t("How we flag a return jump: an area needs at least {minPaid} paid orders in each month and at least {minReturns} returned orders in the later month.", {
              minPaid: count(checks.limits.minPaidOrders),
              minReturns: count(checks.limits.minReturnsNow),
            })}{" "}
            {t("It also needs a higher return rate than before, and a jump that luck alone would cause less than about 1 time in {odds}.", {
              odds: count(Math.round(1 / checks.limits.maxP)),
            })}{" "}
            {t("A jump is worth checking and isn't proof of a cause.")}{" "}
            {t("Payout checks look at the later month for a refund on a delivered order, a refund above the sale amount, or (in sample shops) a delivery charge above the rate list.")}
          </p>
          {!checks.ratesChecked && (
            <p className="muted small">{t("Delivery charges weren't checked because we don't have your rate list.")}</p>
          )}
        </details>
      )}
    </section>
  );
}
