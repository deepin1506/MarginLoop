import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../server/src/app";
import { FakeDrafter } from "../../server/src/drafter/fake";
import { Engine } from "../../server/src/engine";
import { REWRITING } from "../../server/src/helper/agent";
import { stepOf, TOOLS } from "../../server/src/helper/tools";
import { MemoryStore } from "../../server/src/store/memory";
import { factsIn } from "../../server/src/translate";
import { isTranslated, learn, setLang, t, tr } from "../src/i18n";
import { hi } from "../src/lang/hi";
import { textsOfTheApp } from "./texts";

const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const engine = new Engine(FIXTURES);
const start = () => buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
type App = Awaited<ReturnType<typeof start>>;

beforeAll(() => setLang("hi"));
afterAll(() => setLang("en"));

/** Names of things in the code, not words on a screen. */
const NOT_SHOWN = new Set(["", "up", "down", "now bad", "now good", "TriageAgent", "Drilldown", "Gemini"]);
const placeholders = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

describe("the Hindi dictionary", () => {
  const { keys, bare } = textsOfTheApp();

  it("has every sentence the screens can show", () => {
    expect(keys.size).toBeGreaterThan(400);
    expect([...keys].filter(([k]) => !NOT_SHOWN.has(k) && !(k in hi)).map(([k, at]) => `${at}  ${k}`)).toEqual([]);
  });

  it("can reach every word on the screens", () => expect(bare).toEqual([]));

  it("keeps the same values and the same numbers in every sentence", () => {
    const wrong = Object.entries(hi).filter(([en, to]) => {
      const plain = (s: string) => s.replace(/\{\w+\}/g, " ");
      return String(placeholders(en)) !== String(placeholders(to)) || String(factsIn(plain(en))) !== String(factsIn(plain(to)));
    });
    expect(wrong).toEqual([]);
  });

  it("is written in Hindi, with 0 to 9 for digits", () => {
    const units = /^[^A-Za-z]*(\{\w+\}[^A-Za-z]*)*(kg)?[^A-Za-z]*$/;
    expect(Object.entries(hi).filter(([en, to]) => !/[\u0900-\u097f]/.test(to) && !units.test(en))).toEqual([]);
    expect(Object.values(hi).filter((to) => /[०-९]/.test(to))).toEqual([]);
  });
});

/** Every string in an answer from the server that a person would read as words. */
function wordsIn(x: unknown, skip: RegExp, path = ""): string[] {
  if (typeof x === "string") return !skip.test(path) && /[a-z]{3,}/.test(x) && /[A-Za-z)] [A-Za-z(₹\d]/.test(x) ? [x] : [];
  if (x && typeof x === "object") return Object.entries(x).flatMap(([k, v]) => wordsIn(v, skip, `${path}.${k}`));
  return [];
}
/** Never drawn on a screen, or names that stay as they are. */
const UNSEEN = /verification\.label$|\.(basis|city|description|metric|key|tone|approvedBy|model)$/;

function expectHindi(answer: unknown, atLeast: number, skip = UNSEEN) {
  const texts = [...new Set(wordsIn(answer, skip))];
  expect(texts.length).toBeGreaterThanOrEqual(atLeast);
  expect(texts.filter((x) => !isTranslated(x))).toEqual([]);
  for (const x of texts) expect(factsIn(tr(x)).filter((f) => !factsIn(x).includes(f)), `${x}\n${tr(x)}`).toEqual([]);
  // Two English words side by side mean that part of a sentence was left behind.
  for (const x of texts) expect(tr(x).replace(/"[^"]*"|\S+\.(xlsx|csv)/g, "").match(/[A-Za-z']*[a-z]{2,}'? [a-z']{2,}/g), tr(x)).toBeNull();
  // A month written as "Sep" holds no digit, so the numbers must match one for one, too.
  for (const x of texts) expect(factsIn(tr(x)).length, `${x}\n${tr(x)}`).toBe(factsIn(x).length);
}

describe("what the server says, in Hindi", () => {
  let app: App;
  const get = async (url: string) => (await app.inject({ url })).json();
  const post = async (url: string, payload: object = {}) => (await app.inject({ method: "POST", url, payload })).json();
  beforeAll(async () => void (app = await start()));

  it("translates the figures and the forecast", async () => {
    expectHindi(await get("/api/analysis"), 6);
    expectHindi(await get("/api/forecast"), 9);
  });

  it("translates the plan, the ticket and the result", async () => {
    const plan = await post("/api/proposals");
    expectHindi(plan, 15);
    const { ticket } = await post(`/api/proposals/${plan.proposalId}/approve`, { draftHash: plan.draftHash, approvedBy: "Asha" });
    expectHindi(ticket, 8);
    expectHindi(await post(`/api/tickets/${ticket.ticketId}/verify`), 10);
  });

  it("translates what happened", async () => {
    const { entries, board } = await get("/api/activity");
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expectHindi(entries, 3, /\.(id|at|who|tone|page)$/);
    expectHindi(board, 7, /\.(id|at|who)$/);
  });

  it("translates the questions, the helpers and the errors", async () => {
    expectHindi(await get("/api/explain"), 4);
    expectHindi(await get("/api/agents"), 0);
    const { fields } = await get("/api/uploads/options");
    expect(fields.flatMap((f: { label: string; help: string }) => [f.label, f.help]).filter((x: string) => !isTranslated(x))).toEqual([]);
    expectHindi([await get("/api/proposals/none"), await get("/api/tickets/none"), await post("/api/dispute"), await post("/api/explain", { question: "none" }), await post("/api/translations")], 4);
  });

  it("translates what it says about an upload, and keeps the seller's own words", async () => {
    const send = async (name: string, body: Buffer | string) =>
      (await app.inject({ method: "POST", url: "/api/uploads/files", headers: { "content-type": "application/octet-stream", "x-file-name": name }, payload: Buffer.from(body as never) })).json();
    const samples = ["september", "october"].map((m) => readFileSync(join(FIXTURES, "upload-samples", `sample-${m}.xlsx`)));
    const files = [await send("sep.xlsx", samples[0]!), await send("oct.xlsx", samples[1]!)];
    const sheets = files.map((f) => ({ fileId: f.fileId, tab: f.tabs[0].name }));
    const { mapping } = await post("/api/uploads/suggest", { sheet: sheets[0] });
    const seen = await post("/api/uploads/inspect", { sheets, mapping, sku: null });
    const values = Object.fromEntries(Object.entries(seen.values as Record<string, { value: string; guess: string | null }[]>).map(([f, vs]) => [f, Object.fromEntries(vs.map((v) => [v.value, v.guess]))]));
    const body = { sheets, mapping, values, sku: seen.skus[0]?.value ?? null, weightUnit: seen.weightUnit, answers: { unitCost: 150 } };
    expectHindi(await post("/api/uploads", { ...body, values: Object.fromEntries(Object.keys(values).map((f) => [f, {}])) }), 1);
    expectHindi(await post("/api/uploads", { ...body, sheets: [sheets[0], sheets[0]] }), 1);
    expectHindi(await send("notes.pdf", "x"), 1);
    expectHindi(await send("empty.csv", ""), 1);
    expectHindi(await send("broken.xlsx", "not a workbook"), 1);
    const missing = await post("/api/uploads", { ...body, mapping: { ...body.mapping, commission: "Made Up Fee" } });
    expectHindi(missing, 1);
    expect(tr(JSON.stringify(missing.details)) + tr(missing.error)).toContain("Made Up Fee");

    const { datasetId } = await post("/api/uploads", body);
    const about = (await app.inject({ url: "/api/dataset", headers: { "x-dataset-id": datasetId } })).json();
    expectHindi(about, 1);
    expectHindi(await post("/api/uploads", body), 1); // the files were used, and are gone
  });
});

describe.each(readdirSync(join(FIXTURES, "shops")))("the sample shop %s, in Hindi", (id) => {
  it("translates its name, its figures, its plan and its result", async () => {
    const shop = new Engine(join(FIXTURES, "shops", id));
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), shops: [{ id, engine: shop, store: new MemoryStore() }] });
    const headers = { "x-dataset-id": `shop-${id}` };
    const get = async (url: string) => (await app.inject({ url, headers })).json();
    const post = async (url: string, payload: object = {}) => (await app.inject({ method: "POST", url, headers, payload })).json();

    const { seller, sku, boxes } = shop.ds;
    expect([seller.name, seller.city, sku.title, ...boxes.map((b) => b.description)].filter((x) => !isTranslated(x))).toEqual([]);
    expectHindi(await get("/api/analysis"), 3);
    expectHindi(await get("/api/forecast"), 5);
    expectHindi(await get("/api/explain"), 2);
    const plan = await post("/api/proposals");
    expectHindi(plan, 1);
    if (!plan.proposalId) return; // nothing worth trying in this shop
    const { ticket } = await post(`/api/proposals/${plan.proposalId}/approve`, { draftHash: plan.draftHash, approvedBy: "Asha" });
    expectHindi(await post(`/api/tickets/${ticket.ticketId}/verify`), 5);
  });
});

it.each([
  "Each group needs 20 settled orders before they can be compared. The old box has 4 and the new box has 11.",
  "The new box cut shipping and packaging by ₹31.20 per order, likely between ₹20.10 and ₹42.30. The season can't explain that, because both groups shipped on the same dates.",
  "Shipping and packaging cost ₹3.10 more per order in the new box.",
  "It's too early to say whether the new box cut shipping and packaging. The difference is likely between −₹4.00 and ₹9.00.",
  "Returns cost ₹12.00 less per order in the new box, likely between ₹2.00 and ₹22.00.",
  "The groups differ in national orders (40% in the old box, 62% in the new one), which affects this shipping comparison. The result for the same orders priced in both boxes, ₹33.10 per order, doesn't have that problem.",
  "Only 6 settled trial orders; the target needs 20. 14 orders are still pending settlement.",
  "2 orders are in both sheets. Upload two different months.",
  "sep.csv, row 12: order OD-7 was paid ₹1,100.00, but the sale minus the refund and fees gives ₹1,194.00. The ₹94.00 gap may be GST, TCS, TDS or another charge MarginLoop doesn't handle yet.",
  "Gemini named 2 columns that can't be right. Those were ignored, so please pick them yourself.",
  "TriageAgent's proposal was stopped: its orders or amounts differ from the ones MarginLoop sent.",
  "Talking isn't set up on this copy of MarginLoop. Type your question instead.",
  "Google's speech service is busy. Try again, or type your question.",
  "Talking isn't working right now. Type your question instead.",
  "That recording can't be read. Try again, or type your question.",
  "That recording is too long. Ask in a few words.",
  "Drilldown isn't answering. It may still be waking up. Try again in a minute.",
  "Gemini didn't write the plan. Something went wrong.",
  "The plan wasn't saved. The draft you approved is not the current draft. Reload the preview.",
  "The plan was stopped, because it didn't pass the checks.",
  "The second AI check of the plan didn't run.",
  "You asked Drilldown: “Why did profit per order go down?”",
  "Drilldown couldn't answer. Drilldown isn't answering. It may still be waking up. Try again in a minute.",
  "MarginLoop checked the payments. The goal was reached.",
  "Someone tried a wrong passcode.",
  "You added your own sheets.",
  "Gemini gave advice in the chat, and MarginLoop put in your numbers.",
  "Gemini looked things up and answered you in the chat. MarginLoop put in your numbers.",
  "Gemini answered you in the chat.",
  "Gemini didn't answer a question in the chat. It's busy or over its free limit.",
  "Gemini is thinking about your question.",
  "The Gemini usage limit was reached. The columns below were matched by name instead, so check them closely.",
])("knows a message the sample shop never shows: %s", (text) => expectHindi(text, 1));

it("translates every step the agent shows in the chat", () => {
  const steps = [REWRITING, ...Object.keys(TOOLS).map(stepOf)];
  expect([...new Set(steps)].filter((x) => !isTranslated(x))).toEqual([]);
});

it("translates every step the Activity cards can show", () => {
  const source = readFileSync(join(import.meta.dirname, "../../server/src/jobs.ts"), "utf8");
  // Its sentences start with a capital letter and hold a space. The rest are names in the code.
  const texts = [...source.matchAll(/(["`])([A-Z][^"`\n]* [^"`\n]*)\1/g)].map((m) => m[2]!.replaceAll("${money}", "₹84.00").replaceAll("${d.ticket?.number}", "INC0010001").replace(/\$\{\w+\}/g, "3"));
  expect(texts.length).toBeGreaterThan(30);
  expect([...new Set(texts)].filter((x) => !isTranslated(x))).toEqual([]);
});

describe("putting the words together", () => {
  it("copies values over, and names months in Hindi", () => {
    expect(t("You earn {amount} less on each order", { amount: "₹60.80" })).toBe("हर ऑर्डर पर आपकी कमाई ₹60.80 घट गई");
    expect(tr("Settled orders, Sep 2026")).toMatch(/सितंबर 2026|सितम्बर 2026/);
  });

  it("leaves an unknown sentence whole, and says so", () => {
    const odd = "Ship every parcel by camel for ₹12.";
    expect([tr(odd), isTranslated(odd)]).toEqual([odd, false]);
    learn([{ from: odd, to: "हर पार्सल ऊँट से ₹12 में भेजें।" }]);
    expect([tr(odd), isTranslated(odd)]).toEqual(["हर पार्सल ऊँट से ₹12 में भेजें।", true]);
  });

  it("changes nothing in English", () => {
    setLang("en");
    expect(tr("Gemini is busy.")).toBe("Gemini is busy.");
    setLang("hi");
  });
});
