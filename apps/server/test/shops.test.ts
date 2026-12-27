import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { disputeRequest } from "../src/agents/dispute";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SHOPS = join(ROOT, "fixtures", "shops");
const ids = readdirSync(SHOPS).sort();
const engines = Object.fromEntries(ids.map((id) => [id, new Engine(join(SHOPS, id))]));

const start = async () => {
  const app = await buildApp({
    engine: new Engine(join(ROOT, "fixtures")), store: new MemoryStore(), drafter: new FakeDrafter(),
    shops: ids.map((id) => ({ id, engine: engines[id]!, store: new MemoryStore() })),
  });
  const ask = (shop?: string) => async (method: "GET" | "POST", url: string, payload?: object) => {
    const r = await app.inject({ method, url, headers: shop ? { "x-dataset-id": shop } : {}, ...(method === "POST" && { payload: payload ?? {} }) });
    return { status: r.statusCode, body: r.json() };
  };
  return { app, ask };
};

describe("the sample shops", () => {
  it("each tell a different story, worked out by the same calculations", () => {
    const story = (id: string) => {
      const e = engines[id]!;
      const v = e.verify();
      const { baseline, current, drivers } = e.analysis;
      return {
        profit: current.profitPerOrder > baseline.profitPerOrder ? "up" : "down",
        mainReason: drivers[0]!.key,
        planWorthIt: e.forecast.target.minSavingsPerOrder >= 1,
        result: v.verdict,
        overcharged: disputeRequest(v)?.orders.length ?? 0,
      };
    };
    expect(Object.fromEntries(ids.map((id) => [id, story(id)]))).toEqual({
      glass: { profit: "down", mainReason: "returns", planWorthIt: true, result: "not_met", overcharged: 2 },
      linen: { profit: "down", mainReason: "discount", planWorthIt: false, result: "insufficient_data", overcharged: 0 },
      spice: { profit: "down", mainReason: "shipping", planWorthIt: true, result: "insufficient_data", overcharged: 1 },
      toys: { profit: "up", mainReason: "commission", planWorthIt: true, result: "met", overcharged: 0 },
    });
  });

  it("are listed with the first shop on top", async () => {
    const { ask } = await start();
    const { body } = await ask()("GET", "/api/shops");
    expect(body.shops.map((s: { id: string }) => s.id)).toEqual(["demo", ...ids.map((id) => `shop-${id}`)]);
    expect(body.shops[0]).toMatchObject({ name: "Kalaa Ghar Studio", change: expect.any(Number) });
  });

  it("keep their plans, tickets and activity apart", async () => {
    const { ask } = await start();
    const glass = ask("shop-glass");
    const plan = (await glass("POST", "/api/proposals")).body;
    const yes = { draftHash: plan.draftHash, approvedBy: "Imran (owner)" };
    // Another shop can't say yes to it.
    expect((await ask("shop-toys")("POST", `/api/proposals/${plan.proposalId}/approve`, yes)).status).toBe(404);
    const { ticket } = (await glass("POST", `/api/proposals/${plan.proposalId}/approve`, yes)).body;
    expect((await glass("POST", `/api/tickets/${ticket.ticketId}/verify`)).body.verification.verdict).toBe("not_met");

    const tickets = async (shop?: string) => (await ask(shop)("GET", "/api/tickets")).body.tickets.length;
    expect([await tickets("shop-glass"), await tickets(), await tickets("shop-toys")]).toEqual([1, 0, 0]);
    expect((await ask()("GET", "/api/activity")).body.entries).toEqual([]);
    expect((await glass("GET", "/api/activity")).body.entries.length).toBeGreaterThan(0);
  });

  it("never give a reason for a fall where profit went up", async () => {
    const { ask } = await start();
    const plan = (await ask("shop-toys")("POST", "/api/proposals")).body;
    expect(plan.status).toBe("awaiting_approval");
    expect(plan.draft.problem).toContain("Profit per order went from");
    expect(plan.draft.problem).not.toContain("biggest reason");
  });

  it("write no plan where nothing is worth trying", async () => {
    const { ask } = await start();
    expect((await ask("shop-linen")("POST", "/api/proposals")).status).toBeGreaterThanOrEqual(400);
  });

  it("don't exist under a made-up name", async () => {
    const { ask } = await start();
    expect((await ask("shop-none")("GET", "/api/analysis")).status).toBe(410);
  });
});
