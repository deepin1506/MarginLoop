// Every sentence on the simple screens goes through here, with its numbers put in afterwards.
// The English sentence is its own key, so a missing translation can only fall back to English.

export type Vars = Record<string, string | number>;

/** t("You earn {amount} less", { amount: "₹60.80" }) */
export function t(text: string, vars: Vars = {}): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
