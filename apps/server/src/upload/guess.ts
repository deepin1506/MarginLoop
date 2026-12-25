// Matches columns and values by name, without AI. Used when Gemini isn't available, and to pre-fill values.

import { emptyMapping, type FieldKey, type Mapping, type ValueField } from "./fields";

// In this order, so the specific names ("return shipping fee") are taken before the general ones ("shipping fee").
const PATTERNS: [FieldKey, RegExp[]][] = [
  ["order_id", [/^(sub ?|child )?order( item| line)? ?(id|no|number)$/, /order.*\b(id|no|number)\b/]],
  ["settlement_date", [/(settle\w*|payment|payout|paid).*date/]],
  ["order_date", [/order.*date|date.*order/, /^date$/]],
  ["net_settlement", [/net.*(settle|pay|amount|received)/, /(settlement|payout|bank).*(amount|value|total)/, /^payout$/]],
  ["reverse_shipping_fee", [/(reverse|return|rto).*(ship|logistic|freight|deliver|courier)/, /rto.*(fee|charge)/]],
  ["shipping_fee", [/(ship|logistic|freight|delivery|courier|forward).*(fee|charge|cost)/]],
  ["commission", [/commission/, /(market ?place|referral|selling) fee/]],
  ["fixed_fee", [/(fixed|closing|platform|collection).*(fee|charge)/]],
  ["refund_amount", [/refund/]],
  ["return_condition", [/return.*(condition|quality|grade)/, /item condition/]],
  ["list_price", [/\bmrp\b/, /(list|listed|listing|catalog\w*) price/]],
  ["selling_price", [/(selling|sale|unit|item|offer|customer) price/, /^price\b/]],
  ["sale_amount", [/(sale|sales|order|invoice|item|gross).*(amount|value|total)/]],
  ["sku", [/\bsku\b/, /(product|item|listing|style) (id|code)/, /^product\b/]],
  ["qty", [/\b(qty|quantity|units|pieces)\b/]],
  ["zone", [/zone/, /(delivery|shipping) region/]],
  ["box_code", [/\b(box|carton)\b/, /pack(age|aging) (type|code)/]],
  ["dead_weight_kg", [/(dead|packed|actual|parcel|package) weight/, /^weight\b/]],
  ["status", [/(outcome|status)/]],
];

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function guessMapping(columns: string[]): Mapping {
  const mapping = emptyMapping();
  const taken = new Set<string>();
  for (const [field, patterns] of PATTERNS) {
    for (const re of patterns) {
      const hit = columns.find((c) => !taken.has(c) && re.test(words(c)));
      if (!hit) continue;
      mapping[field] = hit;
      taken.add(hit);
      break;
    }
  }
  return mapping;
}

const VALUES: Record<Exclude<ValueField, "box_code">, [string, RegExp][]> = {
  zone: [
    ["national", /national|rest of india|\broi\b|inter ?zone|metro/],
    ["regional", /regional|zonal|intra ?zone|within (zone|state|region)/],
    ["local", /local|intra ?city|within city|same city/],
  ],
  status: [
    ["leave_out", /cancel/],
    ["returned", /return|\brto\b|refund/],
    ["pending", /pending|transit|shipped|unsettled|processing/],
    ["delivered", /deliver|complete|\bsale\b/],
  ],
  return_condition: [
    ["damaged", /damage|broken|defect|unsell|not resell|\bbad\b|missing/],
    ["restockable", /restock|resell|sellable|resale|\bgood\b|\bok\b|intact/],
    ["none", /^(na|n a|none|nil|not applicable)?$/],
  ],
};

/** What a sheet value probably means, or undefined when the seller has to say. */
export function guessValue(field: ValueField, value: string, boxCodes: string[]): string | undefined {
  if (field === "box_code") return boxCodes.find((b) => words(b) === words(value));
  return VALUES[field].find(([, re]) => re.test(words(value)))?.[0];
}
