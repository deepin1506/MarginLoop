import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { loadConfig } from "../src/config";
import { demoDeps } from "../src/demo";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const FILE = join(ROOT, "demo", "saved-answers.json");
const engine = new Engine(join(ROOT, "fixtures"));

async function setup(file = FILE) {
  const app = await buildApp({ engine, store: new MemoryStore(), ...demoDeps(file) });
  const get = async (url: string) => (await app.inject({ url })).json();
  const post = async (url: string, payload: object = {}) => (await app.inject({ method: "POST", url, payload })).json();
  return { get, post };
}
/** The saved answers with one thing changed. */
function changed(how: (s: any) => void): string {
  const s = JSON.parse(readFileSync(FILE, "utf8"));
  how(s);
  const file = join(mkdtempSync(join(tmpdir(), "marginloop-")), "saved.json");
  writeFileSync(file, JSON.stringify(s));
  return file;
}

describe("the demo without internet", () => {
  const net = vi.fn(() => Promise.reject(new Error("no internet")));
  beforeEach(() => void vi.stubGlobal("fetch", net));
  afterEach(() => {
    expect(net).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("goes from the problem to a filed complaint", async () => {
    const { get, post } = await setup();
    const { saved } = await get("/api/health");
    expect(Object.values(saved).every((d) => !Number.isNaN(Date.parse(d as string)))).toBe(true);

    const { draftId } = await post("/api/drafts");
    const { state, proposal } = await get(`/api/drafts/${draftId}?waitMs=2000`);
    expect([state, proposal.status, proposal.drafter.kind, proposal.wordingCheck.state]).toEqual(["done", "awaiting_approval", "gemini", "checked"]);
    const { ticket } = await post(`/api/proposals/${proposal.proposalId}/approve`, { draftHash: proposal.draftHash, approvedBy: "Kavita (owner)" });
    expect((await post(`/api/tickets/${ticket.ticketId}/verify`)).ticket.status).toBe("trial_met");

    await post("/api/dispute");
    const { dispute } = await get("/api/dispute?waitMs=2000");
    expect([dispute.state, dispute.error]).toEqual(["awaiting_approval", undefined]);
    const filed = await post("/api/dispute/decision", { approved: true, proposalHash: dispute.proposal.proposal_hash, approvedBy: "Kavita (owner)" });
    expect(filed.dispute.state).toBe("filed");
    expect(filed.dispute.link).toBeUndefined(); // it would need internet

    const said = (await get("/api/activity")).entries as { who: string; tone: string; text: string }[];
    for (const e of said) expect(e.text.endsWith("This is a saved answer."), e.text).toBe(!["seller", "marginloop"].includes(e.who));
    expect(said.filter((e) => e.tone === "problem")).toEqual([]);
  });

  it("explains the questions it has answers to, and says so when it has none", async () => {
    const { get, post } = await setup();
    for (const question of ["profit", "shipping", "discount"]) await post("/api/explain", { question });
    const { questions } = await get("/api/explain?waitMs=2000");
    const of = (id: string) => questions.find((q: { id: string }) => q.id === id).explanation;
    expect([of("profit").state, of("shipping").state]).toEqual(["done", "done"]);
    expect(of("discount")).toMatchObject({ state: "failed", error: "There is no saved answer to this question. Drilldown needs the internet for it." });
    expect(of("profit").steps.map((s: { text: string }) => s.text).join(" ")).not.toContain("Contacting");
  });

  it("has every saved sentence in Hindi, with its numbers", async () => {
    const { get, post } = await setup();
    const p = await post("/api/proposals");
    await post("/api/dispute");
    await get("/api/dispute?waitMs=2000");
    for (const question of ["profit", "shipping"]) await post("/api/explain", { question });
    await get("/api/explain?waitMs=2000");
    for (const of of [{ kind: "proposal", id: p.proposalId }, { kind: "dispute", id: "" }, { kind: "explanation", id: "profit" }, { kind: "explanation", id: "shipping" }]) {
      const { items } = await post("/api/translations", { lang: "hi", ...of });
      expect(items.length).toBeGreaterThan(0);
      expect(items.filter((x: { to: string | null }) => !x.to)).toEqual([]);
    }
  });

  it("never says that it's connected", async () => {
    const { post } = await setup();
    const { agents } = await post("/api/agents/check");
    expect(agents.map((a: { status: string }) => a.status)).toEqual(["saved", "saved"]);
  });

  it("checks a saved answer like a new one", async () => {
    const { get, post } = await setup(
      changed((s) => {
        s.plan.draft.expected_impact = "The smaller box will save ₹99 per order.";
        s.triageagent.proposal.ticket.description += "\nPlease reply within 7 days.";
        s.drilldown.answers[0].answer = s.drilldown.answers[0].answer.replace("₹60.80", "₹90.80");
      }),
    );
    expect((await post("/api/proposals")).status).toBe("needs_revision");
    await post("/api/dispute");
    expect((await get("/api/dispute?waitMs=2000")).dispute.state).toBe("failed");
    await post("/api/explain", { question: "profit" });
    expect((await get("/api/explain?waitMs=2000")).questions.find((q: { id: string }) => q.id === "profit").explanation.state).toBe("failed");
  });
});

it("starts from the beginning each time, on its own port, and never in the cloud", () => {
  const cfg = loadConfig({ DEMO: "1", STORE: "firestore" });
  expect([cfg.store, cfg.port, cfg.demoFile !== undefined]).toEqual(["memory", 8088, true]);
  expect(loadConfig({}).demoFile).toBeUndefined();
  expect(() => loadConfig({ DEMO: "1", K_SERVICE: "marginloop", APP_PASSCODE: "a-long-passcode" })).toThrow(/Cloud Run/);
});
