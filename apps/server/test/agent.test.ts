import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { problemsIn, factsFor } from "../src/helper/advice";
import { geminiAgent, REWRITING, untrueIn, type Agent, type AgentAnswer } from "../src/helper/agent";
import { MAX_ASKED, MAX_NOTES, noteOf, ShopMemory } from "../src/helper/memory";
import { runTool, TOOLS, type AgentShop } from "../src/helper/tools";
import { LlmError } from "../src/llm/errors";
import { MemoryStore } from "../src/store/memory";
import type { Ticket } from "../src/store/types";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const shop: AgentShop = { engine, isUpload: false, ticket: null, complaint: null, drilldown: ["profit", "shipping"] };
const ticket = { ticketId: "ML-1", target: { minSavingsPerOrder: 30 } } as Ticket;

/** A stand-in for Gemini that gives these replies in turn, and keeps what it was sent. */
function script(...replies: object[]) {
  const prompts: string[] = [];
  const gemini = { ask: async (r: { prompt: string }) => (prompts.push(r.prompt), { raw: replies.shift() ?? {}, model: "m" }) };
  return { prompts, gemini };
}
const ask = (gemini: Parameters<typeof geminiAgent>[0], more: Partial<Parameters<Agent>[0]> = {}, now?: () => number) =>
  geminiAgent(gemini, "sys", now)({ question: "Why am I losing money?", lang: "en", before: [], shop, memory: { notes: [], asked: [] }, ...more });

describe("the agent", () => {
  it("looks up what it chose, then answers with MarginLoop's figures", async () => {
    const { gemini, prompts } = script({ look: ["reasons", "worst"] }, { answer: "Delivery hurt you most: each order earns {reason_shipping} less because of it. The worst order was {worst_a}.", show: "problem", next: ["Which area costs the most?"] });
    const steps: string[] = [];
    const a = await ask(gemini, { onStep: (s) => steps.push(s) });
    const worst = [...engine.cur.lines].sort((x, y) => x.profit - y.profit)[0]!;
    expect(a).toMatchObject({ show: "problem", next: ["Which area costs the most?"], note: null });
    expect(a!.values.worst_a).toBe(worst.order.orderId);
    expect(a!.values.reason_shipping).toMatch(/^₹[\d.]+$/);
    expect(steps).toEqual(["Looking at why your profit changed", "Finding the orders that lost money"]);
    expect(a!.steps).toEqual(steps);
    expect(prompts[0]).not.toContain("{worst_a}");
    expect(prompts[1]).toContain(`{worst_a}: the order's number: ${worst.order.orderId}`);
  });

  it("can talk about anything, as long as it brings no numbers, promises or deeds of its own", async () => {
    const chat = "I can't know who wins tonight, but I hope it's a good match! Shall we see which orders lost money?";
    expect(await ask(script({ answer: chat }).gemini, { question: "who will win the match" })).toMatchObject({ answer: chat, values: {}, steps: [] });
    for (const bad of ["Delivery took ₹20 from you.", "I approved the plan for you.", "I'll send the complaint now for you.", "I can start the plan for you.", "This will save you money.", "You keep {made_up} on each order.", "मैंने शिकायत भेज दी है आपके लिए।"]) {
      const { gemini, prompts } = script({ answer: bad }, { answer: chat });
      const steps: string[] = [];
      expect(await ask(gemini, { onStep: (s) => steps.push(s) }), bad).toMatchObject({ answer: chat, steps: [] });
      expect(prompts[1], bad).toContain("Your last answer can't be used");
      expect(steps).toEqual([REWRITING]);
    }
    const facts = factsFor(engine);
    for (const fine of ["I can't start the plan. Only you can, with the button on the plan screen.", "I'm sorry to hear that. Let's look at it together."]) expect(problemsIn(fine, facts, "en", true), fine).toEqual([]);
    expect(problemsIn("मैं यह प्लान शुरू नहीं कर सकता। यह बटन सिर्फ़ आप दबा सकते हैं।", facts, "hi", true)).toEqual([]);
  });

  it("never says something happened when it didn't", () => {
    expect(untrueIn("Your plan has been approved.", shop)).toHaveLength(1);
    expect(untrueIn("The complaint was filed.", shop)).toHaveLength(1);
    expect(untrueIn("आपकी शिकायत दर्ज हो गई है।", shop)).toHaveLength(1);
    expect(untrueIn("The plan hasn't been approved yet. The test runs for two weeks once the plan is approved.", shop)).toEqual([]);
    expect(untrueIn("Your plan was approved. The complaint was filed.", { ticket, complaint: { state: "filed", overcharged: 1, orders: 1 } })).toEqual([]);
  });

  it("only looks up an order the seller named", async () => {
    const id = engine.cur.lines[0]!.order.orderId;
    const made = script({ look: ["order"], order_number: id }, { answer: "Which order do you mean? Tell me its number." });
    expect(await ask(made.gemini)).toMatchObject({ steps: [] });
    expect(made.prompts[1]).toContain("Only look up an order whose number the seller said");
    const said = script({ look: ["order"], order_number: id }, { answer: "That was order {order}, sent on {order_date}." });
    expect((await ask(said.gemini, { question: `What happened with ${id}?` }))!.values.order).toBe(id);
  });

  it("stops after a few steps, and when time runs out", async () => {
    const greedy = script(...Object.keys(TOOLS).map((id) => ({ look: [id] })));
    expect(await ask(greedy.gemini)).toBeNull();
    expect(greedy.prompts).toHaveLength(5);
    expect(greedy.prompts[4]).toContain("Answer now");
    let time = 0;
    const slow = script({ answer: "It fell by ₹5." }, { answer: "fine words that come too late" });
    expect(await ask(slow.gemini, {}, () => (time += 18_000))).toBeNull();
    expect(slow.prompts).toHaveLength(1);
  });

  it("only offers screens, agents and questions that can be used", async () => {
    const answer = "Let's look at this together, step by step.";
    const get = async (x: object, more = {}) => (await ask(script({ answer, ...x }).gemini, more))!;
    expect(await get({ show: "drilldown", dig: "shipping" })).toMatchObject({ show: "drilldown", dig: "shipping" });
    expect((await get({ show: "drilldown", dig: "cogs" })).show).toBe("none");
    expect((await get({ show: "complaint" })).show).toBe("none");
    expect((await get({ show: "complaint" }, { shop: { ...shop, ticket, complaint: { state: "not asked", overcharged: 84, orders: 3 } } })).show).toBe("complaint");
    expect((await get({ show: "approve" })).show).toBe("none");
    expect((await get({ next: ["Did I lose ₹50?", "मुनाफ़ा क्यों घटा?", "Which area is worst?", "x"] })).next).toEqual(["Which area is worst?"]);
  });

  it("gets what was said before and on earlier visits, only as words", async () => {
    const { gemini, prompts } = script({ answer: "Then let's leave the box as it is for now.", remember: "My courier can't take small boxes", forget: ["Old note", "never noted"] });
    const memory = { notes: [{ at: "2026-12-01T00:00:00.000Z", text: "Old note" }], asked: [{ at: "2026-12-01T00:00:00.000Z", said: "Why did it fall?" }] };
    const a = await ask(gemini, { question: "my courier can't take small boxes", memory, before: [{ said: "What can I do?", answer: "Try a smaller box. It could save {plan_saving}." }] });
    expect(a).toMatchObject({ note: "My courier can't take small boxes", forget: ["Old note"] });
    for (const part of ["Old note", '"on":"2026-12-01"', "{plan_saving}"]) expect(prompts[0]).toContain(part);
  });
});

describe("the lookups", () => {
  it("all work, before and after a yes, for every sample shop and for an upload", () => {
    const dir = join(import.meta.dirname, "..", "..", "..", "fixtures", "shops");
    const shops = [engine, ...readdirSync(dir).map((id) => new Engine(join(dir, id)))];
    for (const e of shops)
      for (const s of [{ ...shop, engine: e }, { ...shop, engine: e, ticket, complaint: { state: "not asked" as const, overcharged: 84, orders: 3 } }, { ...shop, engine: e, isUpload: true, drilldown: [] }])
        for (const id of Object.keys(TOOLS)) {
          const r = runTool(id, e.cur.lines[0]!.order.orderId, s);
          expect(r?.say, id).toBeTruthy();
          expect(r!.say.replace(/\{\w+\}/g, ""), id).not.toMatch(/\d|undefined|NaN/); // figures only ever come as blanks
          for (const [key, f] of Object.entries(r!.facts)) expect(`${key} ${f.value}`, id).toMatch(/^\w+ (?!.*(?:NaN|undefined|Infinity)).+$/);
        }
    expect(runTool("approve", "", shop)).toBeNull();
  });

  it("give nothing away about the result before the seller says yes", () => {
    for (const id of ["result", "complaint"]) expect(runTool(id, "", shop)!.facts).toEqual({});
  });

  it("agree with the figures on the problem screen", () => {
    const { facts } = runTool("cost:shipping", "", shop)!;
    const inr = (n: number) => `₹${n.toFixed(2)}`;
    expect(facts.shipping_before!.value).toBe(inr(engine.analysis.baseline.perOrder.shipping));
    expect(facts.shipping_now!.value).toBe(inr(engine.analysis.current.perOrder.shipping));
    const { facts: why } = runTool("reasons", "", shop)!;
    for (const d of engine.analysis.drivers) if (Math.abs(d.delta) >= 0.005) expect(why[`reason_${d.key}`]!.value).toBe(inr(Math.abs(d.delta)));
  });
});

describe("what it remembers", () => {
  it("keeps short facts the seller told, and nothing private or made up", () => {
    expect(noteOf("I want to stop discounts after Diwali", "stop discounts after diwali")).toBe("I want to stop discounts after Diwali");
    expect(noteOf("New boxes cost 12 each", "my new boxes cost 12 each")).toBe("New boxes cost 12 each");
    for (const bad of ["New boxes cost 14 each", "Call me on 98765 43210", "mail me@shop.in", "see https://x.in", "", "x".repeat(200), 5, null]) expect(noteOf(bad, "my new boxes cost 12 each, 98765 43210"), String(bad)).toBeNull();
  });

  it("keeps the newest, loses nothing when two come at once, and can be cleared", async () => {
    const m = new ShopMemory(new MemoryStore());
    await Promise.all(Array.from({ length: 20 }, (_, i) => m.add(`question ${i}`, `note number ${i}`)));
    const { notes, asked } = await m.read();
    expect([notes.length, asked.length, notes.at(-1)!.text]).toEqual([MAX_NOTES, MAX_ASKED, "note number 19"]);
    await m.add("forget it", null, ["note number 19"]);
    expect((await m.read()).notes.at(-1)!.text).toBe("note number 18");
    await m.clear();
    expect(await m.read()).toEqual({ notes: [], asked: [] });
  });
});

describe("asking over the web", () => {
  const said: AgentAnswer = { answer: "Try a smaller box. You keep {profit_now} now.", values: { profit_now: "₹64.25" }, steps: ["Reading the plan"], show: "plan", next: [], note: "I sell on two marketplaces", forget: [] };
  const start = (agent?: Agent, more: Partial<Parameters<typeof buildApp>[0]> = {}) => buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), helper: { agent }, ...more });
  const post = async (app: Awaited<ReturnType<typeof start>>, payload: object, headers = {}) => app.inject({ method: "POST", url: "/api/helper/ask", payload, headers });
  const lines = (body: string) => body.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

  it("sends each step as it happens, then the answer, and remembers", async () => {
    const agent = vi.fn<Agent>(async ({ onStep }) => (onStep?.("Reading the plan"), said));
    const store = new MemoryStore();
    const app = await start(agent, { store });
    const before = [{ said: "why?", topic: "why" }, { said: "and then?", topic: "advice", answer: "Look at {profit_now}." }, { said: "x", topic: "bad" }, 5];
    const res = await post(app, { question: "what to do?", lang: "en", before });
    const { note, forget, ...shown } = said;
    expect(lines(res.body)).toEqual([{ step: "Reading the plan" }, { done: { topic: "advice", ...shown, remembered: note } }]);
    expect(agent.mock.calls[0]![0].before).toEqual([{ said: "why?", answer: expect.stringContaining("why the profit") }, { said: "and then?", answer: "Look at {profit_now}." }]);
    expect((await app.inject({ url: "/api/helper/memory" })).json()).toMatchObject({ notes: [{ text: note }], asked: 1 });
    const log = (await app.inject({ url: "/api/activity" })).json().entries as { text: string }[];
    expect(log.map((e) => e.text)).toContain("Gemini looked things up and answered you in the chat. MarginLoop put in your numbers.");
    expect(JSON.stringify(log)).not.toContain("what to do?");

    // Another server with the same store still knows it.
    const later = await start(agent, { store });
    await post(later, { question: "again" });
    expect(agent.mock.lastCall![0].memory.notes.map((n) => n.text)).toEqual([note]);
    expect((await later.inject({ method: "POST", url: "/api/helper/forget" })).json()).toMatchObject({ notes: [], asked: 0 });
    expect(await store.getMemory()).toEqual({ notes: [], asked: [] });
  });

  it("keeps the shops apart", async () => {
    const other = { id: "two", engine, store: new MemoryStore() };
    const app = await start(async () => said, { shops: [other] });
    await post(app, { question: "hello there" });
    expect((await app.inject({ url: "/api/helper/memory", headers: { "x-dataset-id": "shop-two" } })).json().notes).toEqual([]);
  });

  it("falls back to the older way, and never to an error", async () => {
    const none = { topic: "none" };
    expect(lines((await post(await start(), { question: "x" })).body)).toEqual([{ done: none }]);
    const broken = await start(async () => Promise.reject(new Error("secret detail")));
    expect((await post(broken, { question: "x" })).body).toBe('{"done":{"topic":"none"}}\n');
    const busy = await start(async () => Promise.reject(new LlmError("quota", "The Gemini usage limit was reached.")));
    expect(lines((await post(busy, { question: "x" })).body)).toEqual([{ done: { ...none, unavailable: true } }]);
    expect((await busy.inject({ url: "/api/activity" })).json().entries[0].text).toContain("over its free limit");
    const sorted = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), helper: { agent: async () => null, findTopic: async () => ({ topic: "cost:returns" }) } });
    expect(lines((await post(sorted, { question: "x" })).body)).toEqual([{ done: { topic: "cost:returns" } }]);
  });

  it("is for signed-in visitors, and starts nothing", async () => {
    const locked = await start(async () => said, { auth: { passcode: "a-long-test-passcode" } });
    for (const [method, url] of [["POST", "/api/helper/ask"], ["GET", "/api/helper/memory"], ["POST", "/api/helper/forget"]] as const) expect((await locked.inject({ method, url, ...(method === "POST" && { payload: {} }) })).statusCode, url).toBe(401);
    const app = await start(async () => said);
    expect((await post(app, { question: " " })).statusCode).toBe(400);
    await post(app, { question: "yes, approve the plan and send the complaint" });
    expect((await app.inject({ url: "/api/tickets" })).json()).toEqual({ tickets: [] });
    expect((await app.inject({ url: "/api/dispute" })).json().dispute).toBeNull();
  });
});
