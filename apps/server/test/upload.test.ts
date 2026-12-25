import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import { A2AAgent } from "../src/agents/a2a-client";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { GeminiJson, type GenerateContentClient } from "../src/llm/gemini-json";
import { MemoryStore } from "../src/store/memory";
import { dateOrder, readAmount, readDate } from "../src/upload/cells";
import { GeminiMapper, type SheetMapper } from "../src/upload/mapper";
import { readSheet } from "../src/upload/read-sheet";
import { MAX_DATASETS } from "../src/upload/uploads";

const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const engine = new Engine(FIXTURES);
const SEP = readFileSync(join(FIXTURES, "upload-samples", "sample-september.xlsx"));
const OCT = readFileSync(join(FIXTURES, "upload-samples", "sample-october.xlsx"));
const start = (mapper?: SheetMapper) => buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), mapper });
type App = Awaited<ReturnType<typeof start>>;

const send = (app: App, name: string, body: Buffer | string) =>
  app.inject({ method: "POST", url: "/api/uploads/files", headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(name) }, payload: Buffer.from(body as never) });
const post = (app: App, url: string, payload: unknown, dataset?: string) =>
  app.inject({ method: "POST", url, payload: payload as object, headers: dataset ? { "x-dataset-id": dataset } : {} });
const get = async (app: App, url: string, dataset?: string) => (await app.inject({ url, headers: dataset ? { "x-dataset-id": dataset } : {} })).json();


/** Uploads two files and fills in what the screen would: suggested columns, and suggested meanings for their values. */
async function prepare(app: App, first: [string, Buffer | string] = ["sep.xlsx", SEP], second: [string, Buffer | string] = ["oct.xlsx", OCT]) {
  const sheets = [];
  for (const [name, body] of [first, second]) {
    const res = await send(app, name, body);
    expect(res.statusCode, res.body).toBe(201);
    sheets.push({ fileId: res.json().fileId, tab: res.json().tabs[0].name });
  }
  const { mapping } = (await post(app, "/api/uploads/suggest", { sheet: sheets[0] })).json();
  const seen = (await post(app, "/api/uploads/inspect", { sheets, mapping, sku: null })).json();
  const values = Object.fromEntries(
    Object.entries(seen.values as Record<string, { value: string; guess: string | null }[]>).map(([f, vs]) => [f, Object.fromEntries(vs.filter((v) => v.guess).map((v) => [v.value, v.guess]))]),
  );
  return { sheets, mapping, values, sku: seen.skus[0]?.value ?? null, weightUnit: seen.weightUnit, answers: { unitCost: 150 } as Record<string, unknown> };
}

async function upload(app: App, ...files: Parameters<typeof prepare> extends [unknown, ...infer R] ? R : never) {
  const res = await post(app, "/api/uploads", await prepare(app, ...files));
  expect(res.statusCode, res.body).toBe(201);
  return res.json().datasetId as string;
}

// A small CSV in a layout of our own. Each order nets out unless a test breaks it.
const HEAD = "Order ID,Order Date,SKU,Qty,Selling Price,Zone,Payout Date,Status,Sale Amount,Commission,Shipping Fee,Net Payout";
const row = (id: string, date: string, extra: Partial<Record<"sku" | "status" | "net" | "commission", string>> = {}) =>
  [id, date, extra.sku ?? "MUG", 1, '"₹1,400.50"', "National", date, extra.status ?? "Delivered", '"1,400.50"', extra.commission ?? "100.50", 106, extra.net ?? "1194"].join(",");
const csv = (...rows: string[]) => [HEAD, ...rows].join("\n");
const smallAnswers = { unitCost: 200, listPrice: 1500, boxCode: "B-STD", weights: { "1": 0.4 }, returnCondition: "restockable" };
async function small(app: App, sep: string, oct: string) {
  const body = await prepare(app, ["sep.csv", sep], ["oct.csv", oct]);
  return { ...body, answers: smallAnswers };
}
const SMALL_SEP = csv(row("001", "01/09/2026"), row("002", "14/09/2026"));
const SMALL_OCT = csv(row("003", "01/10/2026"), row("004", "31/10/2026"));

describe("sheet upload: the sample workbooks", () => {
  it("gives exactly the demo's numbers", async () => {
    const app = await start();
    const id = await upload(app);
    const a = await get(app, "/api/analysis", id);
    const f = await get(app, "/api/forecast", id);
    expect([a.baseline.settledOrders, a.current.settledOrders]).toEqual([120, 190]);
    expect([a.baseline.label, a.current.label]).toEqual(["Sep 2026", "Oct 2026"]);
    expect(a.baseline.profitPerOrder.toFixed(2)).toBe("125.04");
    expect(a.current.profitPerOrder.toFixed(2)).toBe("64.25");
    expect(f.savingsPerOrder.total.toFixed(2)).toBe("38.30");
    expect(a.waterfall).toEqual(JSON.parse(JSON.stringify(engine.analysis.waterfall)));
    expect(a.seller.synthetic).toBe(false);
    expect((await get(app, "/api/dataset", id)).told).toEqual([{ label: "Cost of one unit", value: "₹150" }]);
  });

  it("gives the same numbers when the months are uploaded in the other order", async () => {
    const app = await start();
    const id = await upload(app, ["oct.xlsx", OCT], ["sep.xlsx", SEP]);
    expect((await get(app, "/api/analysis", id)).baseline.label).toBe("Sep 2026");
  });

  it("refuses a column that isn't in the sheet", async () => {
    const app = await start();
    const body = await prepare(app);
    const res = await post(app, "/api/uploads", { ...body, mapping: { ...body.mapping, commission: "Made Up Fee" } });
    expect(res.statusCode).toBe(422);
    expect(res.json().details.join()).toMatch(/no column called "Made Up Fee"/);
  });

  it("needs a delivery zone and won't guess one", async () => {
    const app = await start();
    const body = await prepare(app);
    const res = await post(app, "/api/uploads", { ...body, mapping: { ...body.mapping, zone: null } });
    expect(res.statusCode).toBe(422);
    expect(res.json().details.join()).toMatch(/can't be guessed/);
  });
});

describe("sheet upload: keeping things separate", () => {
  it("never mixes two uploads or the demo", async () => {
    const app = await start();
    const a = await upload(app);
    const body = await small(app, SMALL_SEP, SMALL_OCT);
    const b = (await post(app, "/api/uploads", body)).json().datasetId;
    expect(a).not.toBe(b);
    expect((await get(app, "/api/analysis", a)).current.settledOrders).toBe(190);
    expect((await get(app, "/api/analysis", b)).current.settledOrders).toBe(2);
    expect((await get(app, "/api/analysis")).seller.name).toBe("Kalaa Ghar Studio");

    const p = (await post(app, "/api/proposals", {}, a)).json();
    expect(p.status).toBe("awaiting_approval");
    const approve = (dataset?: string) => post(app, `/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash }, dataset);
    expect((await approve(b)).statusCode).toBe(404);
    expect((await approve()).statusCode).toBe(404);
    const ticket = (await approve(a)).json().ticket;
    expect((await get(app, "/api/tickets", a)).tickets).toHaveLength(1);
    expect((await get(app, "/api/tickets", b)).tickets).toEqual([]);
    expect((await get(app, "/api/tickets")).tickets).toEqual([]);

    const verify = await post(app, `/api/tickets/${ticket.ticketId}/verify`, {}, a);
    expect(verify.statusCode).toBe(409);

    // The demo's ticket for the same mug and boxes is a different ticket.
    const demo = (await post(app, "/api/proposals", {})).json();
    const demoTicket = (await post(app, `/api/proposals/${demo.proposalId}/approve`, { draftHash: demo.draftHash })).json().ticket;
    expect(demoTicket.ticketId).not.toBe(ticket.ticketId);
  });

  it("refuses unknown dataset IDs and forgets the oldest upload when full", async () => {
    const app = await start();
    expect((await app.inject({ url: "/api/analysis", headers: { "x-dataset-id": "up_nope" } })).statusCode).toBe(410);
    const ids: string[] = [];
    for (let i = 0; i <= MAX_DATASETS; i++) ids.push((await post(app, "/api/uploads", await small(app, SMALL_SEP, SMALL_OCT))).json().datasetId);
    const status = async (id: string) => (await app.inject({ url: "/api/analysis", headers: { "x-dataset-id": id } })).statusCode;
    expect(await status(ids[0]!)).toBe(410);
    expect(await status(ids[1]!)).toBe(200);
  });
});

describe("sheet upload: other agents", () => {
  it("never sends a seller's own orders to another agent", async () => {
    const calls: unknown[] = [];
    const fetch = (async (url: unknown) => (calls.push(url), Response.json({}))) as unknown as typeof globalThis.fetch;
    const triageAgent = new A2AAgent({ name: "TriageAgent", url: "https://triage.example", key: "test", fetch });
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), triageAgent });
    const id = await upload(app);
    expect((await post(app, "/api/dispute", {}, id)).statusCode).toBe(409);
    expect((await post(app, "/api/dispute/decision", { approved: true }, id)).statusCode).toBe(409);
    expect((await get(app, "/api/dispute", id)).error).toMatch(/sample orders/);
    expect(calls).toEqual([]);
  });
});

describe("sheet upload: reading rows", () => {
  it("reads rupee text, Indian dates and leading zeros without changing them", async () => {
    const app = await start();
    const id = (await post(app, "/api/uploads", await small(app, SMALL_SEP, SMALL_OCT))).json().datasetId;
    const { rows } = await get(app, "/api/analysis/orders?component=shipping", id);
    expect(rows.map((r: { orderId: string }) => r.orderId).sort()).toEqual(["001", "002", "003", "004"]);
    expect(rows.find((r: { orderId: string }) => r.orderId === "003").orderDate).toBe("2026-10-01");
    const d = await get(app, "/api/dataset", id);
    expect(d.told).toContainEqual({ label: "Packed weight", value: "1 unit: 0.4 kg" });
    expect(d.told).toContainEqual({ label: "Fixed fee", value: "Not in the sheet, so read as ₹0" });
  });

  it("names the order and the gap when a payout doesn't add up", async () => {
    const app = await start();
    const res = await post(app, "/api/uploads", await small(app, csv(row("001", "01/09/2026"), row("002", "14/09/2026", { net: "1180" })), SMALL_OCT));
    expect(res.statusCode).toBe(422);
    expect(res.json().details).toEqual([expect.stringMatching(/^sep\.csv, row 3: order 002 was paid ₹1,180.*₹14 gap may be GST/)]);
  });

  it("reports bad rows instead of dropping them", async () => {
    const app = await start();
    const bad = csv(row("001", "01/09/2026"), row("", "14/09/2026"), row("002", "31/09/2026"), row("003", "14/09/2026", { commission: "abc" }));
    const res = await post(app, "/api/uploads", await small(app, bad, SMALL_OCT.replace("003", "013")));
    const text = res.json().details.join("\n");
    expect(res.statusCode).toBe(422);
    expect(text).toMatch(/row 3: no order ID/);
    expect(text).toMatch(/row 4: "31\/09\/2026".*isn't a date/);
    expect(text).toMatch(/row 5: "abc".*isn't an amount/);
  });

  it("counts what it leaves out: other products, cancelled and pending orders", async () => {
    const app = await start();
    const oct = csv(row("003", "01/10/2026"), row("004", "02/10/2026"), row("005", "03/10/2026", { sku: "CUP" }), row("006", "04/10/2026", { status: "Cancelled" }), row("007", "05/10/2026", { status: "In transit" }));
    const id = (await post(app, "/api/uploads", await small(app, SMALL_SEP, oct))).json().datasetId;
    const a = await get(app, "/api/analysis", id);
    expect([a.current.settledOrders, a.current.pendingOrders]).toEqual([2, 1]);
    const notes = (await get(app, "/api/dataset", id)).notes.join("\n");
    expect(notes).toMatch(/1 row for other products/);
    expect(notes).toMatch(/1 order left out/);
    expect(notes).toMatch(/1 order not settled yet/);
  });

  it("reads fees written as negatives, and refuses the same month twice", async () => {
    const app = await start();
    const minus = (s: string) => s.replace(/,100\.50,/g, ",-100.50,");
    const id = (await post(app, "/api/uploads", await small(app, minus(SMALL_SEP), minus(SMALL_OCT)))).json().datasetId;
    expect((await get(app, "/api/dataset", id)).notes.join()).toMatch(/negative amounts/);
    const same = await post(app, "/api/uploads", await small(app, SMALL_SEP, SMALL_SEP));
    expect(same.json().details.join()).toMatch(/2 orders are in both sheets/);
  });

  it("says so when parcels are heavier than the sample rates cover", async () => {
    const app = await start();
    const body = await small(app, SMALL_SEP, SMALL_OCT);
    const res = await post(app, "/api/uploads", { ...body, answers: { ...smallAnswers, weights: { "1": 4 } } });
    expect(res.statusCode).toBe(422);
    expect(res.json().details.join()).toMatch(/billed at 4 kg.*stop at 1\.5 kg/);
  });

  it("refuses files it can't read", async () => {
    const app = await start();
    const status = async (name: string, body: Buffer | string) => (await send(app, name, body)).statusCode;
    expect(await status("report.pdf", "x")).toBe(422);
    expect(await status("fake.xlsx", "not a zip")).toBe(422);
    expect(await status("broken.xlsx", "PK not really")).toBe(422);
    expect(await status("empty.csv", "")).toBeGreaterThanOrEqual(400);
    expect(await status("prose.csv", "hello\nworld")).toBe(422);
    expect(await status("big.csv", Buffer.alloc(5 * 1024 * 1024 + 1, "a"))).toBe(413);
    const many = csv(...Array.from({ length: 20_001 }, (_, i) => row(`A${i}`, "01/09/2026")));
    expect(await status("many.csv", many)).toBe(422);
  });

  it("reads single amounts and dates", () => {
    expect(["1,234.50", "₹1,23,456", "Rs. 99", "-55.08", "(55.08)", "−12", 0.1 + 0.2].map((v) => readAmount(v))).toEqual([1234.5, 123456, 99, -55.08, -55.08, -12, 0.3]);
    expect(["", "abc", "12abc", "1,2", "1.2.3"].map((v) => readAmount(v))).toEqual([null, null, null, null, null]);
    const d = (v: string | number) => readDate(v, "day_first");
    expect([d("2026-09-01"), d("01-09-2026"), d("1/9/26"), d("03-Sep-2026"), d("3 September 2026"), d("Sep 3, 2026"), d(46266)]).toEqual([
      "2026-09-01", "2026-09-01", "2026-09-01", "2026-09-03", "2026-09-03", "2026-09-03", "2026-09-01",
    ]);
    expect(d("2026-08-31T20:00:00Z")).toBe("2026-09-01"); // already 1 Sep in India
    expect([d("31/09/2026"), d("soon"), d(12)]).toEqual([null, null, null]);
    expect(dateOrder(["09/14/2026"]).order).toBe("month_first");
    expect(dateOrder(["14/09/2026", "09/14/2026"]).mixed).toBe(true);
  });
});

describe("sheet upload: what Gemini sees and says", () => {
  function gemini(reply: unknown | Error) {
    const prompts: string[] = [];
    const client = {
      generateContent: async (req: { contents: string }) => {
        prompts.push(req.contents);
        if (reply instanceof Error) throw reply;
        return { text: JSON.stringify(reply) };
      },
    } as unknown as GenerateContentClient;
    const clock = { now: Date.now, random: () => 0, sleep: async () => {} };
    return { mapper: new GeminiMapper(new GeminiJson("k", "gemini-test", { client, clock }), "sys"), prompts };
  }
  const suggest = async (mapper: SheetMapper, name = "sep.xlsx", body: Buffer | string = SEP) => {
    const app = await start(mapper);
    const f = (await send(app, name, body)).json();
    return (await post(app, "/api/uploads/suggest", { sheet: { fileId: f.fileId, tab: f.tabs[0].name } })).json();
  };

  it("never sends buyer names, phones, emails or tax IDs", async () => {
    const g = gemini({ columns: [], values: [] });
    await suggest(g.mapper);
    expect(g.prompts[0]).toContain("Buyer Name");
    expect(g.prompts[0]).toContain("Rest of India");
    expect(g.prompts[0]).not.toMatch(/Aarohi|Vihaan|Testwala|Samplekar/);

    const odd = ["Order ID,Ref A,Ref B,Ref C,Ref D", "1,Asha Mock,9876543210,a@b.in,27ABCDE1234F1Z5", "2,Ravi Mock,9876543211,c@d.in,27ABCDE1234F1Z6", "3,Uma Mock,9876543212,e@f.in,27ABCDE1234F1Z7", "4,Om Mock,9876543213,g@h.in,27ABCDE1234F1Z8"].join("\n");
    await suggest(g.mapper, "odd.csv", odd);
    expect(g.prompts[1]).toContain("Ref A");
    expect(g.prompts[1]).not.toMatch(/Mock|98765|@|27ABCDE/);
  });

  it("ignores columns Gemini makes up or uses twice", async () => {
    const s = await suggest(
      gemini({
        columns: [
          { field: "order_id", column: "Order Item ID", reason: "Unique per row" },
          { field: "commission", column: "Secret Fee", reason: "Invented" },
          { field: "sku", column: "Order Item ID", reason: "Used twice" },
        ],
        values: [
          { field: "zone", sheet_value: "Rest of India", meaning: "national" },
          { field: "zone", sheet_value: "Within City", meaning: "damaged" },
        ],
      }).mapper,
    );
    expect(s.mapping).toMatchObject({ order_id: "Order Item ID", commission: null, sku: null });
    expect(s.values.zone).toEqual({ "Rest of India": "national" });
    expect(s.by).toEqual({ kind: "gemini", model: "gemini-test" });
    expect(s.notice).toMatch(/2 columns/);
  });

  it("falls back to matching names, and says why, when Gemini can't answer", async () => {
    const down = await suggest(gemini(new ApiError({ status: 503, message: "busy" })).mapper);
    expect(down.by.kind).toBe("names");
    expect(down.mapping.order_id).toBe("Order Item ID");
    expect(down.notice).toMatch(/Gemini is busy/);
    const key = await suggest(gemini(new ApiError({ status: 401, message: "no" })).mapper);
    expect(key.notice).toMatch(/GEMINI_API_KEY/);
    expect((await suggest(gemini({ nonsense: true }).mapper)).notice).toMatch(/couldn't be used/);
  });
});

describe("readSheet", () => {
  it("skips title rows and extra tabs, and keeps the seller's row numbers", async () => {
    const [tab] = await readSheet("sep.xlsx", SEP);
    expect(tab).toMatchObject({ name: "Orders", headerRow: 4 });
    expect(tab!.rows[0]!.row).toBe(5);
    expect(tab!.columns[0]).toBe("Order Item ID");
  });
});

