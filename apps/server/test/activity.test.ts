import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Activity, MAX_ENTRIES, type ActivityEntry } from "../src/activity";
import { buildApp, type AppDeps } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import type { Drafter } from "../src/drafter/types";
import { Engine } from "../src/engine";
import { LlmError } from "../src/llm/errors";
import { MemoryStore } from "../src/store/memory";
import { toWav } from "../../web/src/voice";

const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const engine = new Engine(FIXTURES);

async function setup(deps: Partial<AppDeps> = {}) {
  const store = deps.store ?? new MemoryStore();
  const app = await buildApp({ engine, store, drafter: new FakeDrafter(), ...deps });
  const post = async (url: string, payload: object = {}) => (await app.inject({ method: "POST", url, payload })).json();
  const log = async (headers: Record<string, string> = {}): Promise<ActivityEntry[]> => (await app.inject({ url: "/api/activity", headers })).json().entries;
  const texts = async () => (await log()).map((e) => e.text);
  return { app, store, post, log, texts };
}
/** Writes like the offline template, but signs as Gemini. */
const asGemini = (draft: Drafter["draft"] = (evidence) => new FakeDrafter().draft(evidence).then((r) => ({ ...r, drafter: { kind: "gemini", model: "test" } }))): Drafter => ({ kind: "gemini", model: "test", draft });

describe("what happened, when, and who did it", () => {
  it("tells the story of a plan, newest first", async () => {
    let clock = Date.parse("2026-12-27T09:00:00Z");
    const { post, log } = await setup({ now: () => new Date((clock += 60_000)) });
    const p = await post("/api/proposals");
    const { ticket } = await post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash, approvedBy: "Kavita (owner)" });
    await post(`/api/tickets/${ticket.ticketId}/verify`);
    const entries = await log();
    expect(entries.map((e) => [e.who, e.tone, e.text])).toEqual([
      ["marginloop", "done", "MarginLoop checked the payments. The goal was reached."],
      ["seller", "done", `Kavita (owner) said yes to the plan. It was saved as ${ticket.ticketId}.`],
      ["marginloop", "done", "MarginLoop wrote the plan without AI."],
    ]);
    expect(entries.map((e) => e.at)).toEqual(entries.map((e) => e.at).sort().reverse());
    expect(new Set(entries.map((e) => e.id)).size).toBe(3);
  });

  it("writes one line for one yes, and one for one result, however often they're asked for", async () => {
    const { post, texts } = await setup();
    const p = await post("/api/proposals");
    const yes = () => post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash });
    const [{ ticket }] = await Promise.all([yes(), yes(), yes()]);
    for (let i = 0; i < 3; i++) await post(`/api/tickets/${ticket.ticketId}/verify`);
    const all = await texts();
    expect(all.filter((x) => x.includes("said yes"))).toHaveLength(1);
    expect(all.filter((x) => x.includes("checked the payments"))).toHaveLength(1);
  });

  it("writes down a no, and a yes that didn't go through", async () => {
    const { post, log } = await setup();
    const p = await post("/api/proposals");
    await post(`/api/proposals/${p.proposalId}/approve`, { draftHash: "something else" });
    await post(`/api/proposals/${p.proposalId}/reject`, { reason: "my own private words" });
    const [no, failed] = await log();
    expect(no!.text).toBe("You said no to the plan. Nothing was started.");
    expect(failed).toMatchObject({ tone: "problem", text: "The plan wasn't saved. The draft you approved is not the current draft. Reload the preview." });
    expect(JSON.stringify(await log())).not.toContain("private");
  });

  it("names Gemini when Gemini wrote it, and leaves out the version that only fills the wait", async () => {
    const { post, texts } = await setup({ drafter: asGemini() });
    await post("/api/proposals", { offline: true });
    expect(await texts()).toEqual([]);
    await post("/api/proposals");
    expect(await texts()).toEqual(["Gemini wrote the plan, and MarginLoop checked every number in it."]);
  });

  it("says why Gemini couldn't write", async () => {
    const { post, log } = await setup({ drafter: asGemini(() => Promise.reject(new LlmError("auth", "Gemini didn't accept the key."))) });
    await post("/api/proposals");
    expect(await log()).toMatchObject([{ who: "gemini", tone: "problem", text: "Gemini didn't write the plan. Gemini didn't accept the key." }]);
  });

  it("keeps the log after a restart", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "marginloop-")), "store.json");
    const first = await setup({ store: new MemoryStore(file) });
    await first.post("/api/proposals");
    const before = await first.log();
    expect(before).toHaveLength(1);
    expect(await (await setup({ store: new MemoryStore(file) })).log()).toEqual(before);
  });

  it("never holds what the seller said, only that it wasn't heard", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "marginloop-")), "store.json");
    const { app, post, texts } = await setup({
      store: new MemoryStore(file),
      helper: { transcribe: () => Promise.reject(new LlmError("busy", "busy")), findTopic: async () => ({ topic: "advice", answer: "Try it.", values: {} }) },
    });
    await app.inject({ method: "POST", url: "/api/helper/hear?lang=en", headers: { "content-type": "audio/wav" }, payload: Buffer.from(toWav(new Float32Array(16_000).fill(0.2))) });
    await post("/api/helper/topic", { question: "should I tell my cousin about the loan", lang: "en" });
    expect(await texts()).toEqual(["Gemini gave advice in the chat, and MarginLoop put in your numbers.", "Google's speech service is busy. Try again, or type your question."]);
    expect(readFileSync(file, "utf8")).not.toMatch(/cousin|loan/);
  });

  it("writes one line for many wrong passcodes, and never the passcode", async () => {
    const { app, store } = await setup({ auth: { passcode: "right-passcode-123", failureDelayMs: 0 } });
    const attempt = (passcode: string) => app.inject({ method: "POST", url: "/api/session", payload: { passcode } });
    expect((await app.inject({ url: "/api/activity" })).statusCode).toBe(401);
    for (let i = 0; i < 5; i++) await attempt(`wrong-guess-${i}`);
    await attempt("right-passcode-123");
    const all = await store.listActivity(50);
    expect(all.map((e) => e.text)).toEqual(["Someone tried a wrong passcode.", "Someone signed in with the passcode."]);
    expect(JSON.stringify(all)).not.toMatch(/guess|right-passcode/);
  });

  it("never stops the work when the log can't be saved", async () => {
    const store = new MemoryStore();
    store.putActivity = () => Promise.reject(new Error("no disk"));
    const { post } = await setup({ store });
    const p = await post("/api/proposals");
    expect((await post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash })).created).toBe(true);
  });

  it("keeps the newest entries when there are too many", async () => {
    const store = new MemoryStore();
    const log = new Activity(store);
    for (let i = 0; i < MAX_ENTRIES + 5; i++) await log.add({ who: "seller", tone: "done", text: `Number ${i}` });
    const list = await log.list();
    expect(list).toHaveLength(MAX_ENTRIES);
    expect(list[0]!.text).toBe(`Number ${MAX_ENTRIES + 4}`);
    expect(await store.listActivity(MAX_ENTRIES + 50)).toHaveLength(MAX_ENTRIES);
  });

  it("shows what's running until it's over, and sends old lines only once", async () => {
    let write!: () => void;
    const held = new Promise<void>((r) => (write = r));
    const { app, post } = await setup({ drafter: asGemini(async (evidence) => (await held, asGemini().draft(evidence))) });
    const look = async (after = "", have = "") => (await app.inject({ url: `/api/activity?after=${after}&have=${have}` })).json();
    expect(await look()).toEqual({ entries: [], working: [], now: expect.any(String), board: { name: expect.any(String), jobs: [], team: expect.any(Array) } });
    const { draftId } = await post("/api/drafts");
    expect((await look()).working).toMatchObject([{ who: "gemini", text: "Gemini is writing the plan.", page: "plan" }]);
    write();
    await app.inject({ url: `/api/drafts/${draftId}?waitMs=5000` });
    const { entries, working, board } = await look();
    expect(working).toEqual([]);
    expect(entries.length).toBeGreaterThan(0);
    expect(await look(entries[0].id, board.name)).toEqual({ entries: null, working: [], now: expect.any(String), board: null });
    expect((await look("an-old-one")).entries).toEqual(entries);
  });

  it("stops showing a job that failed", async () => {
    const { app, post } = await setup({ drafter: asGemini(() => Promise.reject(new LlmError("busy", "Gemini is busy."))) });
    await post("/api/proposals");
    expect((await app.inject({ url: "/api/activity" })).json().working).toEqual([]);
  });

  it("notes that the seller asked by voice, without the words", async () => {
    const { app, texts } = await setup({ helper: { transcribe: async () => "my secret question" } });
    await app.inject({ method: "POST", url: "/api/helper/hear?lang=en", headers: { "content-type": "audio/wav" }, payload: Buffer.from(toWav(new Float32Array(16_000).fill(0.1))) });
    expect(await texts()).toEqual(["You asked the helper something by voice."]);
  });
});
