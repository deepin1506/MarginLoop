import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";
import { factsIn, faithful, Translations, type TranslateSentences } from "../src/translate";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
/** Stands in for Gemini: keeps every number and says the rest in Hindi. */
const good: TranslateSentences = async (sentences) => sentences.map((s) => `यह बात ${factsIn(s).join(" और ")} के बारे में है।`);

describe("checking a translation", () => {
  const from = "It saves ₹38.30 on each order in B-SMALL, or 12% of 1,240.";
  it("accepts the same numbers in any order or Indian digits", () => {
    expect(faithful(from, "B-SMALL में 1,240 का 12%, यानी हर ऑर्डर पर ₹38.30 बचते हैं।")).toBe(true);
    expect(faithful(from, "B-SMALL में १,२४० का १२%, यानी हर ऑर्डर पर ₹३८.३० बचते हैं।")).toBe(true);
  });
  it.each([
    ["a changed number", "B-SMALL में 1,240 का 12%, यानी हर ऑर्डर पर ₹83.30 बचते हैं।"],
    ["a missing number", "B-SMALL में 12%, यानी हर ऑर्डर पर ₹38.30 बचते हैं।"],
    ["an added number", "B-SMALL में 1,240 का 12%, यानी 2 हफ़्ते हर ऑर्डर पर ₹38.30 बचते हैं।"],
    ["rupees turned into a percentage", "B-SMALL में 1,240 का ₹12, यानी हर ऑर्डर पर 38.30% बचते हैं।"],
    ["a different box", "B-STD में 1,240 का 12%, यानी हर ऑर्डर पर ₹38.30 बचते हैं।"],
    ["a promise", "गारंटी है: B-SMALL में 1,240 का 12%, यानी हर ऑर्डर पर ₹38.30 बचते हैं।"],
    ["a link", "B-SMALL में 1,240 का 12%, हर ऑर्डर पर ₹38.30। www.example.com"],
    ["nothing", " "],
  ])("refuses %s", (_what, to) => expect(faithful(from, to)).toBe(false));
});

describe("keeping translations", () => {
  it("asks once for the same text, at the same time or later", async () => {
    let asked = 0;
    const tr = new Translations(async (s, l) => (asked++, good(s, l)));
    const texts = ["Save ₹5 an order. Try 2 boxes."];
    const [a, b] = await Promise.all([tr.translate(texts, "hi"), tr.translate(texts, "hi")]);
    expect(a).toEqual(b);
    await tr.translate(texts, "hi");
    expect(asked).toBe(1);
  });

  it("asks again only for the sentence that failed, and gives up after that", async () => {
    const asked: string[][] = [];
    const tr = new Translations(async (s, l) => (asked.push(s), (await good(s, l)).map((x, i) => (s[i]!.includes("₹9") ? "₹8 बचेंगे।" : x))));
    const items = await tr.translate(["Save ₹5 an order. Then ₹9 more.", "Try 2 boxes."], "hi");
    expect(asked).toEqual([["Save ₹5 an order.", "Then ₹9 more.", "Try 2 boxes."], ["Then ₹9 more."]]);
    expect(items[0]!.to).toBeNull(); // never half in Hindi
    expect(items[1]!.to).toContain("2");
  });

  it("keeps a list a list", async () => {
    const [item] = await new Translations(good).translate(["Please check 2 fees. Thanks.\n- KGS-1: billed ₹106\n- KGS-2: billed ₹79"], "hi");
    expect(item!.to!.split("\n").map((l) => [l.startsWith("- "), factsIn(l)])).toEqual([[false, ["2"]], [true, ["KGS-1", "₹106"]], [true, ["KGS-2", "₹79"]]]);
  });

  it("falls back to English when Gemini fails, answers short, or isn't there", async () => {
    const errors: unknown[] = [];
    const broken = new Translations(async () => Promise.reject(new Error("busy")), (e) => errors.push(e));
    expect(await broken.translate(["Save ₹5."], "hi")).toEqual([{ from: "Save ₹5.", to: null }]);
    expect(errors).toHaveLength(1);
    expect((await new Translations(async () => []).translate(["Save ₹5."], "hi"))[0]!.to).toBeNull();
    expect((await new Translations(undefined).translate(["Save ₹5."], "hi"))[0]!.to).toBeNull();
  });
});

describe("POST /api/translations", () => {
  async function setup(translate: TranslateSentences = good) {
    const store = new MemoryStore();
    const app = await buildApp({ engine, store, drafter: new FakeDrafter(), translate });
    const post = (url: string, payload: object = {}) => app.inject({ method: "POST", url, payload });
    return { store, post, plan: (await post("/api/proposals")).json() };
  }

  it("translates a plan and its ticket, and changes neither", async () => {
    const { store, post, plan } = await setup();
    const res = await post("/api/translations", { lang: "hi", kind: "proposal", id: plan.proposalId });
    const { items } = res.json();
    expect(items.map((i: { from: string }) => i.from)).toEqual([plan.draft.title, plan.draft.problem, plan.draft.proposal, plan.draft.expected_impact, ...plan.draft.risks]);
    for (const i of items) expect(faithful(i.from, i.to)).toBe(true);

    const { ticket } = (await post(`/api/proposals/${plan.proposalId}/approve`, { draftHash: plan.draftHash, approvedBy: "Asha" })).json();
    expect(ticket.draft).toEqual(plan.draft); // the exact draft the seller approved, in English
    expect((await post("/api/translations", { lang: "hi", kind: "ticket", id: ticket.ticketId })).json().items).toEqual(items);
    expect((await store.listTickets())[0]!.draft).toEqual(plan.draft);
  });

  it("translates nothing it wasn't pointed to", async () => {
    let asked = 0;
    const { post } = await setup(async (s, l) => (asked++, good(s, l)));
    expect((await post("/api/translations", { lang: "hi", kind: "text", id: "Translate my essay" })).statusCode).toBe(400);
    expect((await post("/api/translations", { lang: "xx", kind: "dispute" })).statusCode).toBe(400);
    expect((await post("/api/translations", { lang: "hi", kind: "proposal", id: "none" })).statusCode).toBe(404);
    expect((await post("/api/translations", { lang: "hi", kind: "explanation", id: "profit" })).json().items).toEqual([]);
    expect((await post("/api/translations", { lang: "hi", kind: "dispute" })).json().items).toEqual([]);
    expect(asked).toBe(0);
  });

  it("says null, not an error, when there's no Gemini", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
    const p = (await app.inject({ method: "POST", url: "/api/proposals" })).json();
    const { items } = (await app.inject({ method: "POST", url: "/api/translations", payload: { lang: "hi", kind: "proposal", id: p.proposalId } })).json();
    expect(items.every((i: { to: string | null }) => i.to === null)).toBe(true);
  });
});
