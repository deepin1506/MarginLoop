import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { DraftJobs, MAX_WRITING } from "../src/draft-jobs";
import { FakeDrafter } from "../src/drafter/fake";
import type { Drafter } from "../src/drafter/types";
import { Engine } from "../src/engine";
import { LlmError } from "../src/llm/errors";
import { MemoryStore } from "../src/store/memory";
import type { Proposal } from "../src/store/types";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));

/** Holds its answer until the test lets go. */
class SlowDrafter implements Drafter {
  readonly kind = "gemini" as const;
  readonly model = "slow";
  release!: () => void;
  private gate = new Promise<void>((r) => (this.release = r));
  constructor(private readonly fail?: Error) {}
  async draft(evidence: Parameters<Drafter["draft"]>[0], feedback?: string[]) {
    await this.gate;
    if (this.fail) throw this.fail;
    return { ...(await new FakeDrafter().draft(evidence, feedback)), drafter: { kind: this.kind, model: this.model } };
  }
}

async function setup(drafter: Drafter) {
  const store = new MemoryStore();
  const app = await buildApp({ engine, store, drafter });
  const start = async () => {
    const res = await app.inject({ method: "POST", url: "/api/drafts" });
    expect(res.statusCode).toBe(202);
    return res.json().draftId as string;
  };
  const ask = (id: string, waitMs = 0, headers = {}) => app.inject({ url: `/api/drafts/${id}?waitMs=${waitMs}`, headers });
  return { app, start, ask };
}

describe("drafts that outlast a browser request", () => {
  it("says it's writing, then hands over the finished draft", async () => {
    const slow = new SlowDrafter();
    const { app, start, ask } = await setup(slow);
    const id = await start();
    expect((await ask(id)).json()).toMatchObject({ state: "writing", elapsedMs: expect.any(Number) });

    const waiting = ask(id, 5_000);
    slow.release();
    const done = (await waiting).json();
    expect(done).toMatchObject({ state: "done", proposal: { status: "awaiting_approval", drafter: { kind: "gemini" } } });
    // Asking again, as after a refresh, gives the same draft, and it is approved like any other.
    expect((await ask(id)).json()).toEqual(done);
    const { proposalId, draftHash } = done.proposal as Proposal;
    const approved = await app.inject({ method: "POST", url: `/api/proposals/${proposalId}/approve`, payload: { draftHash } });
    expect(approved.json().created).toBe(true);
  });

  it("passes on why Gemini failed, without inventing a draft", async () => {
    const slow = new SlowDrafter(new LlmError("auth", "Gemini refused the key."));
    const { start, ask } = await setup(slow);
    const id = await start();
    slow.release();
    expect((await ask(id, 5_000)).json()).toEqual({ state: "failed", error: "Gemini refused the key." });
  });

  it("doesn't hand a draft to someone looking at other data, or invent one it doesn't know", async () => {
    const jobs = new DraftJobs();
    const { draftId } = jobs.start("up_a", () => new Promise(() => {}));
    await expect(jobs.wait("demo", draftId, 0)).rejects.toMatchObject({ status: 404 });
    const { ask } = await setup(new FakeDrafter());
    expect((await ask("draft_unknown")).statusCode).toBe(404);
  });

  it("hides unexpected errors from the seller but reports them to the log", async () => {
    const seen: unknown[] = [];
    const jobs = new DraftJobs(undefined, (e) => seen.push(e));
    const { draftId } = jobs.start("demo", () => Promise.reject(new Error("secret detail")));
    const res = await jobs.wait("demo", draftId, 1_000);
    expect(JSON.stringify(res)).not.toContain("secret detail");
    expect(seen).toHaveLength(1);
  });

  it("limits how many are written at once", () => {
    const jobs = new DraftJobs();
    for (let i = 0; i < MAX_WRITING; i++) jobs.start("demo", () => new Promise(() => {}));
    expect(() => jobs.start("demo", () => new Promise(() => {}))).toThrow(/already writing/);
  });

  it("needs a signed-in visitor", async () => {
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), auth: { passcode: "a-long-test-passcode" } });
    expect((await app.inject({ method: "POST", url: "/api/drafts" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/drafts/draft_x" })).statusCode).toBe(401);
  });
});
