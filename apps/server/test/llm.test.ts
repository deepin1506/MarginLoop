import { join } from "node:path";
import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { FakeDrafter } from "../src/drafter/fake";
import { FallbackDrafter } from "../src/drafter/fallback";
import { GeminiDrafter, type GenerateContentClient } from "../src/drafter/gemini";
import { Engine } from "../src/engine";
import { buildEvidence } from "../src/evidence";
import { toLlmError } from "../src/llm/errors";
import { TICKET_MAX_TRIES, TICKET_PER_TRY_MS, TICKET_TOTAL_MS, withRetries, type RetryClock, type TryLog } from "../src/llm/retry";
import { MemoryStore } from "../src/store/memory";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const good = JSON.stringify((await new FakeDrafter().draft(buildEvidence(engine))).raw);

const apiError = (status: number, message = "nope", details: unknown[] = []) =>
  new ApiError({ status, message: JSON.stringify({ error: { code: status, message, details } }) });
const quota = (retryDelay?: string) => apiError(429, "quota", retryDelay ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] : []);

type Reply = string | Error;

/** Gemini behind a stub that replays `replies` (the last one repeats), with a clock that never really waits. */
const setup = (...replies: Reply[]) => setupWith(undefined, ...replies);
async function setupWith(backupModel: string | undefined, ...replies: Reply[]) {
  const waits: number[] = [];
  const logs: TryLog[] = [];
  let calls = 0;
  let time = 0;
  const clock: RetryClock = { now: () => time, random: () => 0.5, sleep: async (ms) => void (waits.push(ms), (time += ms)) };
  const client = {
    generateContent: async () => {
      const r = replies[Math.min(calls++, replies.length - 1)]!;
      if (r instanceof Error) throw r;
      return { text: r, modelVersion: "gemini-test-001", usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 200 } };
    },
  } as unknown as GenerateContentClient;
  const gemini = new GeminiDrafter("secret-key", "gemini-test", "sys", { client, clock, backupModel, log: (l) => logs.push(l) });
  const store = new MemoryStore();
  const app = await buildApp({ engine, store, drafter: new FallbackDrafter(gemini, new FakeDrafter()) });
  const propose = async (payload?: object) => {
    const res = await app.inject({ method: "POST", url: "/api/proposals", payload });
    return { status: res.statusCode, body: res.json() };
  };
  const approve = (id: string, draftHash: string) =>
    app.inject({ method: "POST", url: `/api/proposals/${id}/approve`, payload: { draftHash } });
  return { propose, approve, store, waits, logs, calls: () => calls };
}

describe("a ticket's 3 minutes", () => {
  /** Each step is one try: how long it takes, then an error or an answer. The last one repeats. */
  async function play(...steps: { ms: number; error?: Error }[]) {
    let time = 0;
    const asked: string[] = [];
    const clock: RetryClock = { now: () => time, random: () => 0.5, sleep: async (ms) => void (time += ms) };
    const result = await withRetries(
      async (_signal, model) => {
        const step = steps[Math.min(asked.length, steps.length - 1)]!;
        asked.push(model);
        time += step.ms;
        if (step.error) throw step.error;
        return "draft";
      },
      { models: ["main", "backup"], clock, deadline: TICKET_TOTAL_MS, perTryMs: TICKET_PER_TRY_MS, maxTries: TICKET_MAX_TRIES },
    ).catch((e: Error) => e.message);
    return { result, asked, time };
  }
  const busy = (ms: number) => ({ ms, error: apiError(503) });
  const silent = { ms: 90_000, error: new DOMException("late", "TimeoutError") };

  it("keeps going where the live site gave up on 25 December, without asking the silent model again", async () => {
    const t = await play(busy(1_213), silent, busy(7_222), busy(1_000), { ms: 13_000 });
    expect(t.result).toBe("draft");
    expect(t.asked).toEqual(["main", "backup", "main", "main", "main"]);
    expect(t.time).toBeLessThan(TICKET_TOTAL_MS);
  });

  it("spreads its tries out when both models are busy", async () => {
    const t = await play(busy(1_000));
    expect(t.result).toMatch(/busy/);
    expect(t.asked).toEqual(["main", "backup", "main", "backup", "main", "backup"]);
    expect(t.time).toBeGreaterThan(35_000);
  });

  it("never runs past its time, even when nothing answers", async () => {
    const t = await play(silent);
    expect(t.asked).toEqual(["main", "backup"]);
    expect(t.time).toBeLessThanOrEqual(TICKET_TOTAL_MS + 1_000);
  });
});

describe("Gemini retries and fallback", () => {
  it("tries again after a 503 and keeps the Gemini draft", async () => {
    const t = await setup(apiError(503), good);
    const { body } = await t.propose();
    expect(t.calls()).toBe(2);
    expect(body.status).toBe("awaiting_approval");
    expect(body.drafter).toEqual({ kind: "gemini", model: "gemini-test-001" });
    expect(body.notice).toBeUndefined();
    expect(t.waits).toEqual([1000]);
  });

  it("uses the offline draft, labelled offline, when Gemini stays over its limit", async () => {
    const t = await setup(quota());
    const { body } = await t.propose();
    expect(t.calls()).toBe(3);
    expect(t.waits).toEqual([1000, 2000]);
    expect(body.status).toBe("awaiting_approval");
    expect(body.drafter).toEqual({ kind: "fake", model: "offline-template" });
    expect(body.notice).toMatch(/usage limit.*offline template/);
  });

  it("obeys a short server wait and doesn't sit through a long one", async () => {
    const short = await setup(quota("7s"), good);
    expect((await short.propose()).body.drafter.kind).toBe("gemini");
    expect(short.waits).toEqual([7000]);

    const long = await setup(quota("60s"));
    expect((await long.propose()).body.drafter.kind).toBe("fake");
    expect(long.calls()).toBe(1);
    expect(long.waits).toEqual([]);
  });

  it("falls back when the network is down or Gemini never answers", async () => {
    const down = await setup(new TypeError("fetch failed"));
    expect((await down.propose()).body.notice).toMatch(/Gemini is busy/);
    expect(down.calls()).toBe(3);

    const hung = new GeminiDrafter("k", "m", "sys", {
      timeoutMs: 5,
      clock: { now: Date.now, random: () => 0, sleep: async () => {} },
      client: { generateContent: () => new Promise(() => {}) } as unknown as GenerateContentClient,
    });
    const res = await new FallbackDrafter(hung, new FakeDrafter()).draft(buildEvidence(engine));
    expect(res.drafter.kind).toBe("fake");
    expect(res.notice).toMatch(/took too long/);
  });

  it.each([
    [apiError(401), /GEMINI_API_KEY/],
    [apiError(403), /GEMINI_API_KEY/],
    [apiError(400, "API key not valid. Please pass a valid API key."), /GEMINI_API_KEY/],
    [apiError(404), /"gemini-test".*GEMINI_MODEL/],
    [apiError(400, "temperature is not supported"), /temperature is not supported/],
  ])("stops at once and says what to fix: %s", async (err, message) => {
    const t = await setup(err);
    const { status, body } = await t.propose();
    expect(t.calls()).toBe(1);
    expect(status).toBe(502);
    expect(body.error).toMatch(message);
    expect(body.proposalId).toBeUndefined();
  });

  it("still sends an invented amount to needs_revision", async () => {
    const bad = JSON.stringify({ ...JSON.parse(good), expected_impact: "The trial should save ₹999 on every order." });
    const t = await setup(bad);
    const { body } = await t.propose();
    expect(t.calls()).toBe(2);
    expect(body.status).toBe("needs_revision");
    expect(body.issues.join()).toMatch(/999/);
  });

  it("logs each try without the key or the prompt", async () => {
    const t = await setup(apiError(503), good);
    await t.propose();
    expect(t.logs).toMatchObject([
      { attempt: 1, outcome: "busy", status: 503, waitMs: 1000, model: "gemini-test" },
      { attempt: 2, outcome: "ok", inputTokens: 900, outputTokens: 200 },
    ]);
    expect(JSON.stringify(t.logs)).not.toMatch(/secret-key|Evidence/);
  });

  it("tries the backup Gemini model before going offline, without waiting out the first one's limit", async () => {
    const t = await setupWith("gemini-backup", quota("60s"), good);
    const { body } = await t.propose();
    expect(body.drafter.kind).toBe("gemini");
    expect(t.logs.map((l) => l.model)).toEqual(["gemini-test", "gemini-backup"]);
    expect(t.waits).toEqual([500]);
  });

  it("gives an offline draft at once, without calling Gemini", async () => {
    const t = await setup(good);
    const { status, body } = await t.propose({ offline: true });
    expect(status).toBe(201);
    expect(t.calls()).toBe(0);
    expect(body).toMatchObject({ status: "awaiting_approval", drafter: { kind: "fake" } });
  });

  it("keeps the offline draft and Gemini's apart: each hash approves only its own, and there's one ticket", async () => {
    const t = await setup(JSON.stringify({ ...JSON.parse(good), title: "Try the smaller box for two-unit orders" }));
    const quick = (await t.propose({ offline: true })).body;
    const gemini = (await t.propose()).body;
    expect(gemini.proposalId).not.toBe(quick.proposalId);
    expect(gemini.draftHash).not.toBe(quick.draftHash);

    expect((await t.approve(gemini.proposalId, quick.draftHash)).statusCode).toBe(409);
    expect(await t.store.listTickets()).toEqual([]);

    const first = await t.approve(gemini.proposalId, gemini.draftHash);
    expect(first.json().ticket.title).toBe("Try the smaller box for two-unit orders");
    expect((await t.approve(quick.proposalId, quick.draftHash)).json()).toMatchObject({ created: false, ticket: { proposalId: gemini.proposalId } });
    expect(await t.store.listTickets()).toHaveLength(1);
  });

  it("asks for low thinking and sends no temperature", async () => {
    let config: Record<string, unknown> = {};
    const client = { generateContent: async (r: { config: typeof config }) => ((config = r.config), { text: good }) } as unknown as GenerateContentClient;
    await new GeminiDrafter("k", "m", "sys", { client }).draft(buildEvidence(engine));
    expect(config.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    expect(config).not.toHaveProperty("temperature");
  });

  it("only listens beyond this computer when there's a passcode", () => {
    expect(loadConfig({}).host).toBe("127.0.0.1");
    expect(loadConfig({ APP_PASSCODE: "correct-horse-mug" }).host).toBe("0.0.0.0");
    expect(() => loadConfig({ GEMINI_THINKING: "loads" })).toThrow(/GEMINI_THINKING/);
  });

  it("reads a retry delay from an escaped error body", () => {
    const nested = new ApiError({ status: 429, message: JSON.stringify({ error: { message: JSON.stringify({ retryDelay: "3.5s" }) } }) });
    expect(toLlmError(nested, "m").retryAfterMs).toBe(3500);
  });
});
