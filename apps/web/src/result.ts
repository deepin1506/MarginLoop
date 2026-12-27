// The result of the test in one line. The result screen shows it, and the helper says it.

import { count, inr } from "./format";
import { t } from "./i18n";
import type { TrialVerification } from "./types";

export interface Answer {
  tone: "ok" | "warn" | "bad";
  title: string;
  text: string;
  /** Below zero when the new box cost more. `savedOn` then says "lost", so show the amount without its sign. */
  saved: number;
  savedOn: string;
}

/**
 * The verdict in one line. It leads with delivery and packing, because those are compared order by order.
 * Returns only count towards a plain "yes" when delivery and packing reach the goal without them.
 */
export function answerOf(v: TrialVerification): Answer {
  const goal = inr(v.target.minSavingsPerOrder, true);
  const sure = { saved: v.savingsExcludingReturns, savedOn: t("saved on delivery and packing, for each order") };
  const all = { saved: v.observedSavings.total, savedOn: v.observedSavings.total < 0 ? t("lost on each order, with returns counted") : t("saved on each order, with returns counted") };
  if (v.verdict === "insufficient_data") return { tone: "warn", title: t("It's too early to say"), text: t("Only {n} orders are paid so far. We need at least {min}.", { n: count(v.settledOrders), min: v.target.minSettledOrders }), ...all };
  if (v.verdict === "not_met") return { tone: "bad", title: t("No, it didn't save enough"), text: t("The goal was {goal} an order.", { goal }), ...all };
  if (v.metExcludingReturns) return { tone: "ok", title: t("Yes, the smaller box worked"), text: t("The goal was {goal} an order.", { goal }), ...sure };
  return { tone: "warn", title: t("It looks good, but wait a little"), text: t("The goal was {goal} an order. It was reached only because fewer items came back, and that can change.", { goal }), ...all };
}
