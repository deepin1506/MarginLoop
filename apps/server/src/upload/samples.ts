// Decides which sample values may be sent to Gemini. Column names always go; buyers' details never should.

import { cellText } from "./cells";
import type { Tab } from "./read-sheet";

export const SAMPLES_PER_COLUMN = 5;

const PRIVATE_HEADER =
  /\b(name|buyer|customer|consignee|recipient|receiver|phone|mobile|contact|whatsapp|e ?mail|address|addr|street|landmark|locality|city|town|district|state|pin|pin ?code|postal|postcode|zip|gstin?|pan|upi|vpa|account|ifsc)\b/;
const PRIVATE_VALUE = [
  /@/, // email or UPI ID
  /^(\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}$/, // Indian mobile number
  /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i, // GSTIN
  /^[A-Z]{5}\d{4}[A-Z]$/i, // PAN
];
const AMOUNT_HEADER = /\b(price|amount|value|fee|charges?|refund(ed)?|rs|inr|cost|total)\b/;

const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const isNumber = (v: string) => /^[₹\s\-+().,\d]*$/.test(v.replace(/\bRs\.?|\bINR\b/gi, ""));

export interface ColumnSample {
  column: string;
  samples: string[];
  withheld?: true;
}

function distinct(tab: Tab, index: number): { values: string[]; filled: number } {
  const seen = new Set<string>();
  let filled = 0;
  for (const r of tab.rows) {
    const v = cellText(r.cells[index] ?? null);
    if (!v) continue;
    filled++;
    seen.add(v);
  }
  return { values: [...seen], filled };
}

/** Shown to the seller, on their own screen. */
export function previewSamples(tab: Tab): ColumnSample[] {
  return tab.columns.map((column, i) => ({ column, samples: distinct(tab, i).values.slice(0, 3).map((v) => v.slice(0, 60)) }));
}

export function samplesForGemini(tab: Tab): ColumnSample[] {
  return tab.columns.map((column, i) => {
    const { values, filled } = distinct(tab, i);
    const name = normal(column);
    const amounts = AMOUNT_HEADER.test(name) && values.every(isNumber);
    // Free text that is nearly different on every row reads like names or addresses, whatever the header says.
    const varied = (values.length > 3 && values.length > filled * 0.5) || (values.length > 12 && values.length > filled * 0.2);
    const freeText = varied && values.some((v) => !/\d/.test(v) && !isNumber(v));
    const wordy = values.some((v) => v.length > 40);
    const isPrivate = (!amounts && PRIVATE_HEADER.test(name)) || freeText || wordy || values.some((v) => PRIVATE_VALUE.some((re) => re.test(v)));
    return isPrivate ? { column, samples: [], withheld: true } : { column, samples: values.slice(0, SAMPLES_PER_COLUMN) };
  });
}
