const inr0 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = new Intl.NumberFormat("en-IN");

/** ₹60.34, or ₹11,465 when whole is true. Indian digit grouping (₹1,23,456). */
export function inr(n: number, whole = false): string {
  return (whole ? inr0 : inr2).format(n);
}

/** Signed INR with a true minus sign: +₹7.31 / −₹31.53. The invisible joiner keeps the sign on the same line as the amount. */
export function inrSigned(n: number): string {
  if (Math.abs(n) < 0.005) return inr(0);
  return (n > 0 ? "+" : "−") + "\u2060" + inr(Math.abs(n));
}

export function count(n: number): string {
  return int.format(n);
}

export function pct(n: number, digits = 0): string {
  return `${(n * 100).toFixed(digits)}%`;
}
