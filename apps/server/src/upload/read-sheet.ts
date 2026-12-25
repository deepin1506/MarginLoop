// Turns an uploaded .xlsx or .csv into plain rows. No meaning is assigned here: that's the mapping's job.

import readXlsx from "read-excel-file/node";
import { parseCsv } from "@marginloop/core";
import { HttpError } from "../http-error";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 20_000;
const MAX_COLUMNS = 100;
const MAX_UNZIPPED_BYTES = 150 * 1024 * 1024;
const HEADER_SEARCH_ROWS = 25;

export type Cell = string | number | null;

export interface Tab {
  name: string;
  headerRow: number; // row number as the seller sees it in Excel
  columns: string[];
  rows: { row: number; cells: Cell[] }[];
}

const refuse = (message: string) => new HttpError(422, message);

/** Excel dates arrive as midnight UTC. Reading the UTC day keeps 1 Sep as 1 Sep in every time zone. */
function toCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : new Date(v.getTime() + 500).toISOString().slice(0, 10);
  if (typeof v === "number") return v;
  const s = String(v).trim();
  return s === "" ? null : s;
}

const looksNumeric = (c: Cell) => typeof c === "number" || (typeof c === "string" && /^[₹\s\-+().,\d%]+$/.test(c));

/** The header is the early row with the most different text labels. Title rows have one or two. */
function findHeader(rows: Cell[][]): number {
  let best = -1;
  let bestScore = 2;
  rows.slice(0, HEADER_SEARCH_ROWS).forEach((cells, i) => {
    const labels = new Set(cells.filter((c) => c !== null && !looksNumeric(c) && !/^\d{4}-\d{2}-\d{2}/.test(String(c))));
    if (labels.size > bestScore) [best, bestScore] = [i, labels.size];
  });
  return best;
}

function toTab(name: string, raw: unknown[][]): Tab | null {
  const rows = raw.map((r) => r.map(toCell));
  const h = findHeader(rows);
  if (h < 0) return null;
  const width = Math.max(...rows.slice(h).map((r) => r.length));
  if (width > MAX_COLUMNS) throw refuse(`The "${name}" tab has ${width} columns. MarginLoop reads up to ${MAX_COLUMNS}.`);

  const seen = new Map<string, number>();
  const columns = Array.from({ length: width }, (_, i) => {
    const label = String(rows[h]![i] ?? `Column ${i + 1}`).replace(/\s+/g, " ").slice(0, 80);
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return n === 1 ? label : `${label} (${n})`;
  });
  const body = rows
    .slice(h + 1)
    .map((cells, i) => ({ row: h + i + 2, cells }))
    .filter((r) => r.cells.some((c) => c !== null));
  if (body.length > MAX_ROWS) throw refuse(`The "${name}" tab has ${body.length.toLocaleString("en-IN")} rows. MarginLoop reads up to ${MAX_ROWS.toLocaleString("en-IN")}.`);
  return body.length ? { name, headerRow: h + 1, columns, rows: body } : null;
}

/** Adds up the unpacked size listed in the zip, so a tiny file can't unpack into gigabytes. */
function unzippedBytes(zip: Buffer): number {
  let total = 0;
  for (let i = zip.indexOf("PK\x01\x02", 0, "latin1"); i >= 0 && i + 46 <= zip.length; i = zip.indexOf("PK\x01\x02", i + 46, "latin1")) {
    total += zip.readUInt32LE(i + 24);
  }
  return total;
}

function readCsvRows(bytes: Buffer): unknown[][] {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = bytes.toString(utf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
  if (text.includes("\0")) throw refuse("That file isn't a readable CSV.");
  // parseCsv takes the first row as its header. A numbered header keeps every real row, title rows included.
  const keys = Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => `c${i}`);
  return parseCsv(`${keys.join(",")}\n${text}`).map((rec) => {
    const cells = keys.map((k) => rec[k] || null);
    while (cells.length && cells[cells.length - 1] === null) cells.pop();
    return cells;
  });
}

export async function readSheet(fileName: string, bytes: Buffer): Promise<Tab[]> {
  if (!bytes.length) throw refuse("That file is empty.");
  if (bytes.length > MAX_FILE_BYTES) throw new HttpError(413, "That file is over 5 MB. Export one month at a time.");

  let sheets: { name: string; rows: unknown[][] }[];
  if (/\.csv$/i.test(fileName)) {
    sheets = [{ name: "CSV", rows: readCsvRows(bytes) }];
  } else if (/\.xlsx$/i.test(fileName)) {
    if (bytes.toString("latin1", 0, 2) !== "PK") throw refuse("That isn't a real .xlsx file. Open it in Excel and use Save As → Excel Workbook (.xlsx).");
    if (unzippedBytes(bytes) > MAX_UNZIPPED_BYTES) throw refuse("That workbook is too large once unpacked. Export one month at a time.");
    try {
      sheets = (await readXlsx(bytes)).map((s) => ({ name: s.sheet, rows: s.data as unknown[][] }));
    } catch {
      throw refuse("Couldn't open that workbook. If it has a password, remove it and try again.");
    }
  } else {
    throw refuse("Upload an .xlsx or .csv file.");
  }

  const tabs = sheets.map((s) => toTab(s.name, s.rows)).filter((t) => t !== null);
  if (!tabs.length) throw refuse("Couldn't find a table with column names in that file.");
  // The biggest table is almost always the orders one.
  return tabs.sort((a, b) => b.rows.length - a.rows.length);
}
