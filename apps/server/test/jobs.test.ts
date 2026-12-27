import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ActivityEntry } from "../src/activity";
import { stepsTold } from "../src/agents/a2a-client";
import { disputeRequest } from "../src/agents/dispute";
import type { Dispute } from "../src/agents/disputes";
import type { Explanation } from "../src/agents/explanations";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { complaintJob, inOrder, planJob, questionJob, type Job } from "../src/jobs";
import { MemoryStore } from "../src/store/memory";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const request = disputeRequest(engine.verify())!;
const at = (s: number) => new Date(Date.UTC(2026, 11, 27, 9, 0, s)).toISOString();
/** "gemini✓ marginloop… seller·" */
const line = (j: Job) => j.steps.map((s) => s.who + { done: "✓", now: "…", next: "·", problem: "✕" }[s.state]).join(" ");

describe("a question's card", () => {
  const steps: Explanation["steps"] = [
    { at: at(0), text: "MarginLoop added up 120 settled orders. Only the totals go to Drilldown." },
    { at: at(0), text: "Contacting Drilldown." },
    { at: at(1), text: "Drilldown is comparing the splits." },
    { at: at(2), text: "Gemini is writing the answer for Drilldown." },
    { at: at(3), text: "Drilldown is checking every number in it." },
    { at: at(4), text: "MarginLoop is checking every number against its own." },
  ];
  const asked = (n: number, more: Partial<Explanation> = {}): Explanation => ({ explanationId: "EX-1", question: "profit", state: "asking", startedAt: at(0), updatedAt: at(n), steps: steps.slice(0, n), ...more });

  it("moves on one step at a time, and shows what comes next", () => {
    expect([2, 3, 4, 5, 6].map((n) => line(questionJob("Why?", asked(n))))).toEqual([
      "seller✓ marginloop… drilldown· gemini· drilldown· marginloop·",
      "seller✓ marginloop✓ drilldown… gemini· drilldown· marginloop·",
      "seller✓ marginloop✓ drilldown✓ gemini… drilldown· marginloop·",
      "seller✓ marginloop✓ drilldown✓ gemini✓ drilldown… marginloop·",
      "seller✓ marginloop✓ drilldown✓ gemini✓ drilldown✓ marginloop…",
    ]);
    expect(questionJob("Why?", asked(3)).steps[1]!.text).toBe("Adds up 120 orders and sends only the totals");
  });

  it("holds the answer when it's done, and the reason when it isn't", () => {
    const result = { answer: "Discounts rose.", writtenBy: "gemini" as const, model: "g", lookAt: null };
    const done = questionJob("Why?", asked(6, { state: "done", result, link: "https://drill.example/questions/1" }));
    expect(done).toMatchObject({ state: "done", answer: { of: "profit", text: "Discounts rose." }, result: "Every number matches.", link: { agent: "Drilldown" } });
    expect(line(done)).not.toMatch(/[…·]/);

    const failed = questionJob("Why?", asked(4, { state: "failed", error: "Drilldown isn't answering." }));
    expect(failed.state).toBe("problem");
    expect(line(failed)).toBe("seller✓ marginloop✓ drilldown✓ gemini✕");
    expect(failed.steps.at(-1)!.note).toBe("Drilldown isn't answering.");
  });

  it("leaves out a step it has no record of", () => {
    const x = asked(6, { state: "done" });
    x.steps = x.steps.filter((s) => !s.text.includes("comparing"));
    expect(line(questionJob("Why?", x))).toBe("seller✓ marginloop✓ gemini✓ drilldown✓ marginloop✓");
  });
});

describe("a complaint's card", () => {
  const base: Dispute = { disputeId: "DS-1", createdAt: at(0), updatedAt: at(0), state: "asking", request };
  const task = { taskId: "t", contextId: "c" };
  const progress = [{ at: at(2), step: "searching" as const }, { at: at(3), step: "writing" as const }, { at: at(5), step: "building" as const }];
  const history = (...states: Dispute["state"][]) => states.map((state, i) => ({ at: at(i * 6), state, text: "" }));

  it("follows TriageAgent's own steps, then waits for the seller", () => {
    const card = (d: Partial<Dispute>) => complaintJob({ ...base, task, ...d });
    expect(line(complaintJob(base))).toBe("seller✓ marginloop… triageagent· gemini· triageagent· marginloop· seller· triageagent·");
    expect(line(card({ progress: progress.slice(0, 2) }))).toBe("seller✓ marginloop✓ triageagent✓ gemini… triageagent· marginloop· seller· triageagent·");
    const waiting = card({ progress, state: "awaiting_approval", history: history("asking", "awaiting_approval") });
    expect(line(waiting)).toBe("seller✓ marginloop✓ triageagent✓ gemini✓ triageagent✓ marginloop✓ seller… triageagent·");
    expect(waiting).toMatchObject({ state: "waiting", title: "Get ₹84.00 back for 3 orders" });
    const filed = card({ progress, state: "filed", sent: true, ticket: { number: "INC0010001", team: "T", assigned: true }, history: history("asking", "awaiting_approval", "filing", "filed") });
    expect(line(filed)).toBe("seller✓ marginloop✓ triageagent✓ gemini✓ triageagent✓ marginloop✓ seller✓ triageagent✓");
    expect(filed.result).toBe("It was filed as INC0010001.");
  });

  it("claims only what it knows from a TriageAgent that doesn't tell its steps", () => {
    expect(line(complaintJob({ ...base, task }))).toBe("seller✓ marginloop✓ gemini… marginloop· seller· triageagent·");
  });

  it("stops at a no, and at the step that broke", () => {
    const no = complaintJob({ ...base, task, progress, state: "rejected", history: history("asking", "awaiting_approval", "rejected") });
    expect([no.state, line(no).endsWith("marginloop✓ seller✓")]).toEqual(["stopped", true]);
    const lost = complaintJob({ ...base, task, progress, state: "unconfirmed", sent: true, error: "It didn't answer.", history: history("asking", "awaiting_approval", "filing", "unconfirmed") });
    expect(line(lost)).toMatch(/seller✓ triageagent✕$/);
    expect(lost.state).toBe("problem");
  });

  it("is about the last try only", () => {
    const old = [{ at: "2026-12-26T09:00:00.000Z", state: "awaiting_approval" as const, text: "" }, { at: "2026-12-26T09:01:00.000Z", state: "rejected" as const, text: "" }];
    expect(line(complaintJob({ ...base, history: [...old, ...history("asking")] }))).toMatch(/^seller✓ marginloop… /);
  });
});

describe("the plan's card", () => {
  const entry = (n: number, who: ActivityEntry["who"], text: string, tone: ActivityEntry["tone"] = "done"): ActivityEntry => ({ id: String(n), at: at(n), who, tone, text });

  it("follows a whole plan through the app's own log", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
    const post = async (url: string, payload: object = {}) => (await app.inject({ method: "POST", url, payload })).json();
    const card = async (): Promise<Job> => (await app.inject({ url: "/api/activity" })).json().board.jobs[0];
    const p = await post("/api/proposals");
    expect(await card()).toMatchObject({ kind: "plan", state: "waiting", page: "plan" });
    expect(line(await card())).toBe("marginloop✓ marginloop✓ marginloop✓ seller… marginloop·");
    const { ticket } = await post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash, approvedBy: "Asha" });
    expect(await card()).toMatchObject({ state: "done", result: "You said yes. Open the result to see if it helped." });
    expect(line(await card())).toBe("marginloop✓ marginloop✓ marginloop✓ seller✓ marginloop·");
    await post(`/api/tickets/${ticket.ticketId}/verify`);
    expect(await card()).toMatchObject({ state: "done", result: "The goal was reached.", page: "verify" });
    expect(line(await card())).toBe("marginloop✓ marginloop✓ marginloop✓ seller✓ marginloop✓");
  });

  it("shows Gemini at work, and the reason when it couldn't write", () => {
    const working = [{ id: "d1", who: "gemini" as const, text: "Gemini is writing the plan.", elapsedMs: 5_000, page: "plan" as const }];
    const now = planJob([], working, at(10))!;
    expect([now.state, now.startedAt, line(now)]).toEqual(["running", at(5), "marginloop✓ gemini… marginloop· gemini· seller· marginloop·"]);
    const failed = planJob([entry(3, "gemini", "Gemini didn't write the plan. Gemini is busy.", "problem")], [], at(10))!;
    expect([failed.state, line(failed), failed.steps[1]!.note]).toEqual(["problem", "marginloop✓ gemini✕", "Gemini didn't write the plan. Gemini is busy."]);
    const saved = planJob([entry(4, "marginloop", "MarginLoop wrote the plan without AI."), entry(3, "gemini", "Gemini didn't write the plan. Gemini is busy.", "problem")], [], at(10))!;
    expect([saved.state, line(saved)]).toEqual(["waiting", "marginloop✓ marginloop✓ marginloop✓ seller… marginloop·"]);
  });

  it("starts again with each new plan, and ends at a no", () => {
    const old = [entry(2, "seller", "You said no to the plan. Nothing was started."), entry(1, "gemini", "Gemini wrote the plan, and MarginLoop checked every number in it.")];
    expect(planJob(old, [], at(9))).toMatchObject({ state: "stopped", startedAt: at(1) });
    expect(planJob([entry(5, "gemini", old[1]!.text), ...old], [], at(9))).toMatchObject({ state: "waiting", startedAt: at(5) });
    expect(planJob([entry(5, "seller", "Someone signed in with the passcode.")], [], at(9))).toBeNull();
  });

  it("promises no result for uploaded sheets", () => {
    const yes = [entry(2, "seller", "Asha said yes to the plan. It was saved as ML-1."), entry(1, "gemini", "Gemini wrote the plan, and MarginLoop checked every number in it.")];
    expect(planJob(yes, [], at(9), false)).toMatchObject({ state: "done", result: "You said yes to the plan.", page: "plan" });
    expect(line(planJob(yes, [], at(9), false)!)).toBe("marginloop✓ gemini✓ marginloop✓ seller✓");
  });
});

it("puts what's running first, then what waits for the seller, then the newest", () => {
  const job = (id: string, state: Job["state"], s: number) => ({ id, state, updatedAt: at(s) }) as Job;
  expect(inOrder([job("old", "done", 1), job("new", "problem", 9), job("wait", "waiting", 2), job("run", "running", 3)]).map((j) => j.id)).toEqual(["run", "wait", "new", "old"]);
});

it("takes an agent's own record of its steps, but never a time that can't be right", () => {
  const told = (steps: unknown) => stepsTold([null, { kind: "steps", steps }], ["a", "b"], at(10), at(20));
  expect(stepsTold([{ kind: "answer" }], ["a"], at(10), at(20))).toBeNull();
  expect(told([{ step: "a", at: at(12) }, { step: "b", at: at(15) }])).toEqual([{ step: "a", at: at(12) }, { step: "b", at: at(15) }]);
  expect(told([{ step: "a", at: at(1) }, { step: "b", at: at(50) }])).toEqual([{ step: "a", at: at(10) }, { step: "b", at: at(20) }]);
  expect(told([null, 3, { step: "<b>x</b>", at: at(12) }, { step: "a", at: "soon" }])).toEqual([]);
});
