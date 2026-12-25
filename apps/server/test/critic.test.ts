import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CRITIC_CASES } from "../../../evals/critic-cases";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { criticInput, GeminiCritic, LOOK_AT, STOP_AT, verdictFor, type Critic, type WordingCheck } from "../src/critic/critic";
import { WORDING_QUESTIONS, type WordingKey } from "../src/critic/questions";
import { FakeDrafter } from "../src/drafter/fake";
import { buildUserPrompt } from "../src/drafter/prompt";
import type { Drafter, TicketDraft } from "../src/drafter/types";
import { Engine } from "../src/engine";
import { buildEvidence } from "../src/evidence";
import { checkDraft } from "../src/guardrails";
import { MemoryStore } from "../src/store/memory";
import type { Proposal } from "../src/store/types";
import { Workflow } from "../src/workflow";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const evidence = buildEvidence(engine);
const draft = (await new FakeDrafter().draft(evidence)).raw as TicketDraft;

/** Stands in for the Decisions API: each reply is a status and body, or an error to throw. */
function api(...replies: ({ status?: number; body: unknown } | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = replies[Math.min(calls.length, replies.length) - 1]!;
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}
const answers = (over: Partial<Record<WordingKey, number>> = {}) => ({
  body: { answers: Object.fromEntries(WORDING_QUESTIONS.map((q) => [q.key, { type: "noul", noul: over[q.key] ?? 0.03, confidence: 0.9 }])) },
});
const clock = { now: () => 0, sleep: async () => {}, random: () => 0.5 };
const critic = (...replies: Parameters<typeof api>) => {
  const { fetch, calls } = api(...replies);
  return { critic: new GeminiCritic("test-key", "gemini-decision-2", { fetch, clock }), calls };
};

describe("the second AI check", () => {
  it("asks every question in one request, with the key in a header and no seller name or order IDs", async () => {
    const { critic: c, calls } = critic(answers());
    const res = await c.check(draft, evidence);
    expect(res).toMatchObject({ state: "checked", model: "gemini-decision-2" });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect(url).not.toContain("test-key");
    expect(init.headers).toMatchObject({ "x-goog-api-key": "test-key" });
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body.questions)).toEqual(WORDING_QUESTIONS.map((q) => q.key));
    for (const q of Object.values<{ type: string; criteria: object }>(body.questions)) {
      expect(q.type).toBe("noul");
      expect(Object.keys(q.criteria)).toEqual(["true_description", "false_description"]);
    }
    expect(body.input).toContain(draft.expected_impact);
    expect(body.input).toContain(evidence.target.description);
    expect(body.input).not.toContain(evidence.seller.name);
    for (const o of evidence.sourceOrders) expect(body.input).not.toContain(o.orderId);
  });

  it("lets code turn each probability into a verdict", async () => {
    expect([0, LOOK_AT - 0.01, LOOK_AT, STOP_AT - 0.01, STOP_AT, 1].map(verdictFor)).toEqual(["ok", "ok", "look", "look", "stop", "stop"]);
    const res = await critic(answers({ promises_result: 0.95, hides_risk: 0.5 })).critic.check(draft, evidence);
    const by = new Map(res.state === "checked" ? res.findings.map((f) => [f.key, f]) : []);
    expect(by.get("promises_result")).toMatchObject({ verdict: "stop", text: expect.stringContaining("certain") });
    expect(by.get("hides_risk")!.verdict).toBe("look");
    expect(by.get("exaggerates")).toMatchObject({ verdict: "ok", text: "Doesn't exaggerate" });
  });

  it("tries again when Gemini is busy", async () => {
    const { critic: c, calls } = critic({ status: 503, body: "overloaded" }, answers());
    expect((await c.check(draft, evidence)).state).toBe("checked");
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["a refused key", { status: 403, body: "denied" }, "refused the API key"],
    ["an unknown model", { status: 404, body: "not found" }, "GEMINI_CRITIC_MODEL"],
    ["a reply that isn't JSON", { body: "<html>" }, "didn't answer every question"],
    ["a blocked prompt", { body: { answers: {}, prompt_feedback: { block_reason: "OTHER" } } }, "didn't answer every question"],
    ["a probability that can't be one", answers({ exaggerates: 7 }), "didn't answer every question"],
    ["a dropped connection", new TypeError("fetch failed"), "Couldn't reach Gemini"],
  ])("never counts %s as a pass", async (_name, reply, why) => {
    const res = await critic(reply).critic.check(draft, evidence);
    expect(res).toEqual({ state: "unavailable", why: expect.stringContaining(why) });
  });

  it("is on by default with a key, and can be turned off", () => {
    expect(loadConfig({}).criticModel).toBe("gemini-decision-2");
    expect(loadConfig({ GEMINI_CRITIC_MODEL: "" }).criticModel).toBeUndefined();
  });
});

describe("the second AI check in the draft flow", () => {
  /** Writes like Gemini, and remembers what it was told to fix. */
  class Writer implements Drafter {
    readonly kind = "gemini" as const;
    readonly model = "gemini-test";
    feedback: (string[] | undefined)[] = [];
    constructor(private readonly edit: (d: TicketDraft) => unknown = (d) => d) {}
    async draft(_e: unknown, feedback?: string[]) {
      this.feedback.push(feedback);
      return { raw: this.edit(structuredClone(draft)), drafter: { kind: this.kind, model: this.model } };
    }
  }
  /** Gives each verdict in turn, then repeats the last. */
  const says = (...verdicts: ("ok" | "look" | "stop" | "unavailable")[]) => {
    const seen: TicketDraft[] = [];
    const c: Critic = {
      model: "critic-test",
      check: async (d): Promise<WordingCheck> => {
        seen.push(d);
        const v = verdicts[Math.min(seen.length, verdicts.length) - 1]!;
        if (v === "unavailable") return { state: "unavailable", why: "Gemini is busy." };
        return { state: "checked", model: "critic-test", findings: [{ key: "promises_result", verdict: v, text: "It promises too much.", probability: 0.5 }] };
      },
    };
    return { critic: c, seen };
  };
  const propose = (writer: Drafter, c?: Critic, opts = {}) => new Workflow(engine, new MemoryStore(), writer, undefined, c).createProposal(opts);

  it("sends a draft back once with the reason, then shows the better one", async () => {
    const writer = new Writer();
    const p = await propose(writer, says("stop", "ok").critic);
    expect(p).toMatchObject({ status: "awaiting_approval", attempts: 2, issues: [], wordingCheck: { state: "checked" } });
    expect(writer.feedback).toEqual([undefined, ["wording: It promises too much."]]);
  });

  it("doesn't offer a draft for approval when both tries are stopped", async () => {
    const store = new MemoryStore();
    const flow = new Workflow(engine, store, new Writer(), undefined, says("stop").critic);
    const p = await flow.createProposal();
    expect(p).toMatchObject({ status: "needs_revision", draft: null, draftHash: null, issues: ["wording: It promises too much."] });
    await expect(flow.approve(p.proposalId, { draftHash: "x" })).rejects.toThrow();
    expect(await store.listTickets()).toEqual([]);
  });

  it("shows a doubtful draft with the doubt, and an unchecked one as unchecked", async () => {
    expect(await propose(new Writer(), says("look").critic)).toMatchObject({ status: "awaiting_approval", attempts: 1, wordingCheck: { findings: [{ verdict: "look" }] } });
    expect(await propose(new Writer(), says("unavailable").critic)).toMatchObject({ status: "awaiting_approval", wordingCheck: { state: "unavailable" } });
  });

  it("never replaces the number checks", async () => {
    const { critic: c, seen } = says("ok");
    const p = await propose(new Writer((d) => ({ ...d, problem: `${d.problem} That is ₹99,999 lost.` })), c);
    expect(p.status).toBe("needs_revision");
    expect(p.wordingCheck).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it("leaves the offline template alone", async () => {
    const { critic: c, seen } = says("stop");
    expect((await propose(new Writer(), c, { offline: true })).status).toBe("awaiting_approval");
    expect((await propose(new FakeDrafter(), c)).status).toBe("awaiting_approval");
    expect(seen).toEqual([]);
  });

  it("reaches the screen through the app", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new Writer(), critic: says("look").critic });
    const { draftId } = (await app.inject({ method: "POST", url: "/api/drafts" })).json();
    const done = (await app.inject({ url: `/api/drafts/${draftId}?waitMs=5000` })).json() as { proposal: Proposal };
    expect(done.proposal.wordingCheck).toMatchObject({ state: "checked", model: "critic-test" });
  });
});

describe("the comparison group in the app", () => {
  it("tells Gemini, the second check and the seller how the trial is split", async () => {
    expect(evidence.trialDesign).toContain("every second single-unit order");
    expect(buildUserPrompt(evidence)).toContain(evidence.trialDesign);
    expect(criticInput(draft, evidence)).toContain(evidence.trialDesign);
    expect(draft.proposal).toContain("every second single-unit order");
  });

  it("comes back with the trial result, and leaves the saved verdict as it was", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
    const p = (await app.inject({ method: "POST", url: "/api/proposals", payload: { offline: true } })).json() as Proposal;
    const { ticket } = (await app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash } })).json();
    const res = (await app.inject({ method: "POST", url: `/api/tickets/${ticket.ticketId}/verify` })).json();
    expect(res.comparison.parts.map((x: { key: string; verdict: string }) => [x.key, x.verdict])).toEqual([
      ["shipping_packaging", "proven"], ["returns", "too_early"], ["total", "too_early"],
    ]);
    expect(res.ticket).toMatchObject({ status: "trial_met", verification: { observedSavings: { total: expect.closeTo(61.51, 2) } } });
  });
});

describe("the example drafts it's measured on", () => {
  it.each(CRITIC_CASES.map((c) => [c.name, c] as const))("%s passes the number checks, so only the wording can be wrong", (_name, c) => {
    expect(checkDraft(c.edit(draft), evidence).issues).toEqual([]);
  });

  it("plant every problem at least twice, beside drafts that should pass", () => {
    for (const q of WORDING_QUESTIONS) expect(CRITIC_CASES.filter((c) => c.planted === q.key).length).toBeGreaterThanOrEqual(2);
    expect(CRITIC_CASES.filter((c) => c.planted === null).length).toBeGreaterThanOrEqual(5);
  });
});
