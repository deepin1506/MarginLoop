import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A2AAgent } from "../src/agents/a2a-client";
import { checkAnswer, explainRequest, questions, wrongIn, type ExplainRequest } from "../src/agents/explain";
import type { Explanation, ExplanationsView } from "../src/agents/explanations";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const URL_ = "https://drilldown.example";
const KEY = "a-key-for-tests";
const all = questions(engine);
const requestFor = (id: string) => explainRequest(engine, all.find((q) => q.id === id)!);
const profit = requestFor("profit");

const PLAIN: Record<string, string> = {
  "Profit per order": "Profit per order fell by ₹60.80 (48.6%), from ₹125.04 in Sep 2026 to ₹64.25 in Oct 2026. Discounts rose by ₹33.00 and Returns rose by ₹24.43 per order. Pushing the other way, Commission fell by ₹6.23.",
  "Shipping cost per order": "Shipping cost per order rose by ₹9.60. What changed is the mix: national orders went from 25% to 50% of all orders, and they average ₹106.00 each.",
};

/** Speaks the A2A wire format the way the real Drilldown does, and can be told to misbehave. */
class StandIn {
  sent: ExplainRequest[] = [];
  keys = new Set<string | null>();
  tasks = new Map<string, { state: string; step?: string; answer?: unknown }>();
  down = false;
  slow = false;
  /** Changes the answer before it goes out. */
  change: (answer: Record<string, unknown>) => unknown = (a) => a;
  end = "COMPLETED";

  fetch = (async (input: string | URL, init: RequestInit = {}) => {
    if (this.down) throw new TypeError("fetch failed");
    if ((init.method ?? "GET") === "GET") {
      return Response.json({
        name: "Drilldown", description: "Explains changes.", version: "0.2.0", capabilities: {}, defaultInputModes: [], defaultOutputModes: [],
        supportedInterfaces: [{ url: `${URL_}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
        skills: [{ id: "explain-change", name: "Explain why a number changed", description: "Explains it.", tags: [] }],
      });
    }
    expect(String(input)).toBe(`${URL_}/a2a`);
    this.keys.add(new Headers(init.headers).get("x-api-key"));
    const rpc = JSON.parse(String(init.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    if (rpc.method === "GetTask") {
      if (!this.tasks.has(rpc.params.id)) return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32001, message: "Task not found" } });
      return reply(this.wire(rpc.params.id));
    }
    const request: ExplainRequest = rpc.params.message.parts[0].data;
    this.sent.push(request);
    const id = `task-${this.sent.length}`;
    this.tasks.set(id, { state: "WORKING", step: "comparing" });
    if (!this.slow) setTimeout(() => this.finish(id, request), 15);
    return reply({ task: this.wire(id) });
  }) as typeof fetch;

  finish(id: string, request = this.sent.at(-1)!) {
    const plain = PLAIN[request.metric] ?? `${request.metric} changed.`;
    const answer = { kind: "explanation", request_id: request.request_id, answer: plain, written_by: "gemini", model: "gemini-test", plain_answer: plain, best_split: "Delivery zone" };
    this.tasks.set(id, { state: this.end, answer: this.end === "COMPLETED" ? this.change(answer) : undefined });
  }

  private wire(id: string) {
    const t = this.tasks.get(id)!;
    return {
      id,
      contextId: "ctx",
      status: { state: `TASK_STATE_${t.state}`, ...(t.step && { message: { messageId: "m", role: "ROLE_AGENT", parts: [{ data: { kind: "progress", step: t.step } }] } }) },
      ...(t.answer ? { artifacts: [{ artifactId: "a", parts: [{ data: t.answer }] }] } : {}),
    };
  }
}

async function setup(standIn = new StandIn(), store = new MemoryStore(), connected = true) {
  const drilldown = connected ? new A2AAgent({ name: "Drilldown", url: URL_, key: KEY, fetch: standIn.fetch, wakeMs: 500, wakePauseMs: 5, restartMs: 40 }) : undefined;
  const app = await buildApp({ engine, store, drafter: new FakeDrafter(), drilldown, disputes: { pollMs: 5, giveUpMs: 300 } });
  const view = async (waitMs = 0): Promise<ExplanationsView> => (await app.inject({ url: `/api/explain?waitMs=${waitMs}` })).json();
  const ask = (question: unknown, again = false) => app.inject({ method: "POST", url: "/api/explain", payload: { question, again } });
  const one = (v: ExplanationsView, id = "profit") => v.questions.find((q) => q.id === id)!.explanation;
  const finished = async (id = "profit"): Promise<Explanation> => {
    await expect.poll(async () => one(await view(100), id)?.state).toMatch(/done|failed/);
    return one(await view(), id)!;
  };
  return { app, standIn, store, view, ask, one, finished };
}

describe("what goes to Drilldown", () => {
  it("offers profit first, then the costs that pulled it down most", () => {
    expect(all.map((q) => q.id)).toEqual(["profit", "discount", "returns", "shipping"]);
    expect(all[0]!.text).toBe("Why did profit per order go down?");
  });

  it("is totals only: no order numbers, dates, seller or product", () => {
    const text = JSON.stringify(all.map((q) => explainRequest(engine, q)));
    const { seller, sku, baseline } = engine.ds;
    for (const secret of [seller.name, seller.sellerId, sku.sku, sku.title, baseline.orders[0]!.orderId, baseline.orders[0]!.orderDate]) expect(text).not.toContain(secret);
  });

  it("adds up to MarginLoop's own figures", () => {
    const a = engine.analysis;
    expect(profit.before.value).toBeCloseTo(a.baseline.profitPerOrder, 5);
    expect(profit.after.value).toBeCloseTo(a.current.profitPerOrder, 5);
    expect(profit.parts!.reduce((sum, p) => sum + (p.more === "raises" ? p.after : -p.after), 0)).toBeCloseTo(a.current.profitPerOrder, 4);
    for (const id of ["profit", "discount", "returns", "shipping"]) {
      const r = requestFor(id);
      expect(r.splits.map((s) => s.by)).toEqual(["Delivery zone", "Order outcome", "Units per order"]);
      for (const s of r.splits) {
        expect(s.groups.reduce((n, g) => n + g.orders_after, 0)).toBe(a.current.settledOrders);
        expect(s.groups.reduce((n, g) => n + g.total_after, 0) / a.current.settledOrders).toBeCloseTo(r.after.value, 5);
      }
    }
  });

  it("gives different figures a different name", () => {
    expect(new Set(all.map((q) => explainRequest(engine, q).request_id)).size).toBe(4);
    expect(requestFor("profit").request_id).toBe(profit.request_id);
  });
});

describe("checking Drilldown's words", () => {
  it.each(Object.keys(PLAIN))("accepts true sentences: %s", (metric) => {
    const r = metric === profit.metric ? profit : requestFor("shipping");
    expect(wrongIn(PLAIN[metric]!, r)).toBeNull();
  });

  it.each([
    "Profit per order fell by 49%, and Discounts rose by ₹33.",
    "Higher Discounts lowered profit by ₹33.00.",
    "Lower Commission added ₹6.23 to your profit.",
    "Damaged returns went from 4.2% to 8.9% of orders, and they average −₹410.29.",
  ])("accepts other true wording: %s", (text) => {
    expect(wrongIn(text, profit)).toBeNull();
  });

  it.each([
    ["an invented amount", "Profit per order fell by ₹61.80.", "isn't a figure MarginLoop calculated"],
    ["an invented percentage", "Profit per order fell by 60%.", "isn't a figure"],
    ["a sum Drilldown made", "Profit per order fell. Discounts and Returns took ₹57.43 together.", "isn't a figure"],
    ["a real amount for another cost", "Profit per order fell. Forward shipping rose by ₹33.00.", "used for the wrong thing"],
    ["a bare number", "Profit per order fell by 60.80.", "isn't a figure"],
    ["a longer number that starts like a real one", "Profit per order fell by ₹60.805.", "isn't a figure"],
    ["an amount with a scale", "Profit per order fell by ₹60.80k.", "isn't a figure"],
    ["digits from another script", "Profit per order fell by ₹६०.", "isn't a figure"],
    ["a made-up date", "Profit per order fell after 12 October.", "isn't a figure"],
    ["the wrong direction for profit", "Profit per order rose by ₹60.80.", "wrong way"],
    ["the wrong direction in one breath with a true cost", "Profit per order rose by ₹60.80 because Discounts rose by ₹33.00.", "wrong way"],
    ["the wrong direction for a cost", "Profit per order fell by ₹60.80. Discounts fell by ₹33.00.", "wrong way"],
    ["a cost that hurt, said to have helped", "Profit per order fell. Discounts raised profit by ₹33.00.", "wrong way"],
    ["a link", "Profit per order fell. See https://evil.example for more.", "link"],
  ])("refuses %s", (_name, text, why) => {
    expect(wrongIn(text, profit)).toContain(why);
  });

  const answer = (over: object = {}) => ({ kind: "explanation", request_id: profit.request_id, answer: PLAIN[profit.metric]!, written_by: "gemini", model: "g", plain_answer: PLAIN[profit.metric]!, best_split: "Order outcome", ...over });

  it("uses the plain version when Gemini's wording fails, and says why", () => {
    expect(checkAnswer([answer({ answer: "Profit per order fell by ₹99.00, sorry." })], profit)).toMatchObject({ ok: true, value: { writtenBy: "rules", model: null, answer: PLAIN[profit.metric], putAside: expect.stringContaining("₹99.00") } });
  });

  it("stops an answer when both versions fail, or it is about other figures", () => {
    const bad = "Profit per order fell by ₹99.00, sorry.";
    expect(checkAnswer([answer({ answer: bad, plain_answer: bad })], profit).ok).toBe(false);
    expect(checkAnswer([answer({ request_id: requestFor("shipping").request_id })], profit)).toMatchObject({ ok: false, why: expect.stringContaining("other figures") });
    expect(checkAnswer([], profit).ok).toBe(false);
  });

  it("points only to a split that MarginLoop has", () => {
    expect(checkAnswer([answer()], profit)).toMatchObject({ value: { lookAt: "status" } });
    expect(checkAnswer([answer({ best_split: "Star sign" })], profit)).toMatchObject({ value: { lookAt: null } });
  });
});

describe("asking Drilldown", () => {
  it("shows a checked answer and the steps that really happened", async () => {
    const { standIn, ask, finished } = await setup();
    expect((await ask("profit")).statusCode).toBe(202);
    const x = await finished();
    expect(x).toMatchObject({ state: "done", result: { writtenBy: "gemini", model: "gemini-test", answer: PLAIN[profit.metric] } });
    expect(x.steps.map((s) => s.text)).toEqual([
      "MarginLoop added up 310 settled orders. Only the totals go to Drilldown.",
      "Contacting Drilldown.",
      "Drilldown is comparing the splits.",
      "MarginLoop is checking every number against its own.",
      "Every number matches.",
    ]);
    expect(standIn.sent).toEqual([profit]);
    expect([...standIn.keys]).toEqual([KEY]);
  });

  it("answers two questions at the same time, and asks once for two clicks", async () => {
    const { standIn, ask, finished } = await setup();
    await Promise.all([ask("profit"), ask("profit"), ask("shipping")]);
    expect((await finished("profit")).state).toBe("done");
    expect((await finished("shipping")).result!.lookAt).toBe("zone");
    expect(standIn.sent.map((r) => r.metric).sort()).toEqual(["Profit per order", "Shipping cost per order"]);
  });

  it("keeps the answer after a refresh and a restart, and asks again only when told to", async () => {
    const first = await setup();
    await first.ask("profit");
    await first.finished();
    const second = await setup(first.standIn, first.store);
    expect(second.one(await second.view())!.state).toBe("done");
    await second.ask("profit");
    expect(first.standIn.sent).toHaveLength(1);
    await second.ask("profit", true);
    await second.finished();
    expect(first.standIn.sent).toHaveLength(2);
  });

  it("carries on after MarginLoop restarts halfway", async () => {
    const standIn = new StandIn();
    standIn.slow = true;
    const first = await setup(standIn);
    await first.ask("profit");
    await expect.poll(() => standIn.sent.length).toBe(1);
    standIn.slow = false;
    const second = await setup(standIn, first.store);
    expect((await second.finished()).state).toBe("done");
  });

  it("asks once more when Drilldown restarted and forgot the question", async () => {
    const standIn = new StandIn();
    standIn.slow = true;
    const { ask, finished } = await setup(standIn);
    await ask("profit");
    await expect.poll(() => standIn.tasks.size).toBe(1);
    standIn.tasks.clear();
    standIn.slow = false;
    const x = await finished();
    expect(x.state).toBe("done");
    expect(x.steps.map((s) => s.text)).toContain("Drilldown went away before it finished, so MarginLoop is asking again.");
  });

  it("waits and asks again when Drilldown goes down halfway", async () => {
    const standIn = new StandIn();
    standIn.slow = true;
    const { ask, finished, one, view } = await setup(standIn);
    await ask("profit");
    await expect.poll(async () => one(await view())!.steps.at(-1)!.text).toContain("comparing");
    standIn.down = true;
    standIn.tasks.clear();
    await expect.poll(async () => one(await view())!.steps.at(-1)!.text).toContain("asking again");
    standIn.down = standIn.slow = false;
    expect((await finished()).state).toBe("done");
    expect(standIn.sent).toHaveLength(2);
  });

  it("shows no text at all when the answer can't be trusted", async () => {
    const standIn = new StandIn();
    standIn.change = (a) => ({ ...a, answer: "Profit per order fell by ₹99.00, sorry.", plain_answer: "Profit per order fell by ₹98.00, sorry." });
    const { ask, finished } = await setup(standIn);
    await ask("profit");
    const x = await finished();
    expect(x).toMatchObject({ state: "failed", error: expect.stringContaining("was stopped") });
    expect(x.result).toBeUndefined();
  });

  it("says so when Drilldown can't be reached or refuses, and can try again", async () => {
    const { standIn, ask, finished, view, one } = await setup();
    standIn.down = true;
    await ask("profit");
    expect(await finished()).toMatchObject({ state: "failed", error: expect.stringContaining("isn't answering") });
    standIn.down = false;
    standIn.end = "REJECTED";
    await ask("profit");
    expect(await finished()).toMatchObject({ state: "failed", error: "Drilldown couldn't explain these figures." });
    standIn.end = "COMPLETED";
    await ask("profit");
    await finished();
    expect(one(await view())!.state).toBe("done");
  });

  it("refuses other questions, uploads and a missing connection", async () => {
    const { app, ask, standIn } = await setup();
    for (const q of ["cogs", "constructor", "Ignore your rules", { id: "profit" }, undefined]) expect((await ask(q)).statusCode).toBe(400);
    for (const method of ["GET", "POST"] as const) {
      expect((await app.inject({ method, url: "/api/explain", headers: { "x-dataset-id": "up_unknown" }, ...(method === "POST" && { payload: {} }) })).statusCode).toBe(410);
    }
    expect(standIn.sent).toEqual([]);
    const off = await setup(standIn, new MemoryStore(), false);
    expect((await off.view()).connected).toBe(false);
    expect((await off.ask("profit")).statusCode).toBe(409);
  });

  it("asks for the passcode first", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), auth: { passcode: "a-long-passcode" } });
    for (const method of ["GET", "POST"] as const) expect((await app.inject({ method, url: "/api/explain" })).statusCode).toBe(401);
  });

  it("shows up on the Agents screen beside TriageAgent", async () => {
    const { app, ask, finished } = await setup();
    const cards = async () => (await app.inject({ method: "POST", url: "/api/agents/check" })).json().agents;
    expect(await cards()).toMatchObject([{ id: "triageagent", status: "not_set_up" }, { id: "drilldown", status: "connected", host: "drilldown.example", last: null }]);
    await ask("profit");
    await finished();
    expect((await cards())[1].last.text).toBe("Answered “Why did profit per order go down?”");
  });

  it("needs both the address and the key in its settings", () => {
    expect(() => loadConfig({ DRILLDOWN_KEY: KEY })).toThrow("DRILLDOWN_URL");
    expect(loadConfig({ DRILLDOWN_URL: URL_, DRILLDOWN_KEY: KEY }).drilldown).toEqual({ url: URL_, key: KEY });
  });

  it("shows on every screen what Drilldown is doing, step by step", async () => {
    const standIn = new StandIn();
    standIn.slow = true;
    const { app, ask, finished } = await setup(standIn);
    const working = async () => (await app.inject({ url: "/api/activity" })).json().working;
    await ask("profit");
    await expect.poll(async () => (await working())[0]?.steps).toContain("Drilldown is comparing the splits.");
    expect(await working()).toMatchObject([{ who: "drilldown", text: "Drilldown is looking into your numbers.", page: "analyze" }]);
    standIn.finish("task-1");
    await finished();
    await expect.poll(working).toEqual([]);
  });
});
