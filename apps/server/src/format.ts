const inr0 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹1,234 for whole rupees, ₹12.34 otherwise. */
export function inr(n: number): string {
  return Math.abs(n - Math.round(n)) < 0.005 ? inr0.format(n) : inr2.format(n);
}
