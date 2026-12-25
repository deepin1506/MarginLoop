// Reads single cells the way Indian marketplace sheets write them. Returns null when it can't be sure.

import type { Cell } from "./read-sheet";

/** 1234.5, "1,234.50", "₹1,23,456", "Rs. 99", "-55.08" and "(55.08)". */
export function readAmount(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) ? Number(c.toFixed(6)) : null; // drops Excel's float noise
  if (c === null) return null;
  let s = c.replace(/\u2212/g, "-").replace(/₹|\bINR\b|\bRs\b\.?/gi, "").replace(/\s/g, "");
  const inBrackets = /^\(.*\)$/.test(s);
  if (inBrackets) s = s.slice(1, -1);
  if (!/^[-+]?(\d+|\d{1,3}(,\d{2,3})+)(\.\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ""));
  return inBrackets ? -n : n;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/;

function iso(y: number, m: number, d: number): string | null {
  const year = y < 100 ? 2000 + y : y;
  const t = new Date(Date.UTC(year, m - 1, d));
  return t.getUTCFullYear() === year && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}

export type DateOrder = "day_first" | "month_first";

/** Decides how to read dates like 03/09/2026 from the whole column. */
export function dateOrder(cells: Cell[]): { order: DateOrder; certain: boolean; mixed: boolean; numeric: boolean } {
  let day = false;
  let month = false;
  let numeric = false;
  for (const c of cells) {
    const m = typeof c === "string" ? NUMERIC_DATE.exec(c) : null;
    if (!m) continue;
    numeric = true;
    if (Number(m[1]) > 12) day = true;
    if (Number(m[2]) > 12) month = true;
  }
  return { order: month && !day ? "month_first" : "day_first", certain: day !== month, mixed: day && month, numeric };
}

export function readDate(c: Cell, order: DateOrder): string | null {
  if (typeof c === "number") {
    // An Excel day number that lost its date format. 36526 is 1 Jan 2000 and 73050 is 31 Dec 2099.
    if (c < 36526 || c > 73050) return null;
    return new Date(Math.floor(c - 25569) * 86_400_000).toISOString().slice(0, 10);
  }
  if (c === null) return null;
  // A time with its own zone: use the day it was in India.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(c)) {
    const t = Date.parse(c.replace(" ", "T"));
    return Number.isNaN(t) ? null : new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(c);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = NUMERIC_DATE.exec(c);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return order === "day_first" ? iso(y, b, a) : iso(y, a, b);
  }
  m = /^(\d{1,2})[\s-]([a-z]{3})[a-z]*[\s,.-]+(\d{4}|\d{2})\b/i.exec(c);
  if (m) return iso(Number(m[3]), MONTHS.indexOf(m[2]!.toLowerCase()) + 1, Number(m[1]));
  m = /^([a-z]{3})[a-z]*[\s.-]+(\d{1,2}),?\s+(\d{4})\b/i.exec(c);
  if (m) return iso(Number(m[3]), MONTHS.indexOf(m[1]!.toLowerCase()) + 1, Number(m[2]));
  return null;
}

export const cellText = (c: Cell): string => (c === null ? "" : String(c).trim());
