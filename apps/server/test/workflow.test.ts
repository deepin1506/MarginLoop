import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import type { Drafter, TicketDraft } from "../src/drafter/types";
import { Engine } from "../src/engine";
import { buildEvidence } from "../src/evidence";
import { checkDraft } from "../src/guardrails";
import { MemoryStore } from "../src/store/memory";

const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const engine = new Engine(FIXTURES);

async function setup(drafter: Drafter = new FakeDrafter()) {
  const store = new MemoryStore();
  const app = await buildApp({ engine, store, drafter });
  return { app, store, drafter };
}

async function newProposal(app: Awaited<ReturnType<typeof setup>>["app"]) {
  const res = await app.inject({ method: "POST", url: "/api/proposals" });
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe("ticket approval workflow", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("drafts a grounded proposal that is awaiting approval", async () => {
    const p = await newProposal(ctx.app);
    expect(p.status).toBe("awaiting_approval");
    expect(p.drafter.kind).toBe("fake");
    const sourceIds = new Set(p.evidence.sourceOrders.map((o: { orderId: string }) => o.orderId));
    for (const id of p.draft.cited_order_ids) expect(sourceIds.has(id)).toBe(true);
    expect(p.target.minSavingsPerOrder).toBe(engine.forecast.target.minSavingsPerOrder);
    expect(p.draftHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("creates one ticket on approval, and retrying returns the same ticket", async () => {
    const p = await newProposal(ctx.app);
    const approve = () =>
      ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash, approvedBy: "Asha" } });

    const first = await approve();
    expect(first.statusCode).toBe(201);
    expect(first.json().created).toBe(true);

    const retry = await approve();
    expect(retry.statusCode).toBe(200);
    expect(retry.json().created).toBe(false);
    expect(retry.json().ticket.ticketId).toBe(first.json().ticket.ticketId);
    expect(retry.json().ticket.createdAt).toBe(first.json().ticket.createdAt);

    expect(await ctx.store.listTickets()).toHaveLength(1);
  });

  it("concurrent duplicate approvals still produce exactly one ticket", async () => {
    const p = await newProposal(ctx.app);
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash } }),
      ),
    );
    const bodies = results.map((r) => r.json());
    expect(bodies.filter((b) => b.created)).toHaveLength(1);
    expect(new Set(bodies.map((b) => b.ticket.ticketId)).size).toBe(1);
    expect(await ctx.store.listTickets()).toHaveLength(1);
  });

  it("approving a second proposal for the same trial returns the existing ticket", async () => {
    const p1 = await newProposal(ctx.app);
    const p2 = await newProposal(ctx.app);
    const a1 = await ctx.app.inject({ method: "POST", url: `/api/proposals/${p1.proposalId}/approve`, payload: { draftHash: p1.draftHash } });
    const a2 = await ctx.app.inject({ method: "POST", url: `/api/proposals/${p2.proposalId}/approve`, payload: { draftHash: p2.draftHash } });
    expect(a2.json().created).toBe(false);
    expect(a2.json().ticket.ticketId).toBe(a1.json().ticket.ticketId);
    expect(a2.json().note).toMatch(/already exists for this trial/);
    expect(await ctx.store.listTickets()).toHaveLength(1);
  });

  it("refuses approval of a draft the seller did not preview", async () => {
    const p = await newProposal(ctx.app);
    const res = await ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: "stale" } });
    expect(res.statusCode).toBe(409);
    expect(await ctx.store.listTickets()).toHaveLength(0);
  });

  it("refuses approval after rejection", async () => {
    const p = await newProposal(ctx.app);
    await ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/reject`, payload: { reason: "not now" } });
    const res = await ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash } });
    expect(res.statusCode).toBe(409);
  });

  it("verifies the trial and keeps pending orders out of the comparison", async () => {
    const p = await newProposal(ctx.app);
    const a = await ctx.app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash } });
    const id = a.json().ticket.ticketId;
    const v = await ctx.app.inject({ method: "POST", url: `/api/tickets/${id}/verify` });
    expect(v.statusCode).toBe(200);
    const { ticket, verification } = v.json();
    expect(ticket.status).toBe("trial_met");
    expect(verification.pending.length).toBeGreaterThan(0);
    const settled = new Set(verification.rows.map((r: { orderId: string }) => r.orderId));
    for (const pend of verification.pending) expect(settled.has(pend.orderId)).toBe(false);
    expect(ticket.verification.pendingOrderIds).toHaveLength(verification.pending.length);
  });
});

describe("guardrails", () => {
  const evidence = buildEvidence(engine);
  const good = async () => (await new FakeDrafter().draft(evidence)).raw as TicketDraft;

  it("accepts the grounded template draft", async () => {
    expect(checkDraft(await good(), evidence)).toMatchObject({ ok: true, issues: [] });
  });

  it("rejects invented amounts, percentages, order IDs and promises", async () => {
    const d = await good();
    d.expected_impact = "This will save ₹99 per order, a 45% gain, guaranteed.";
    d.cited_order_ids = [...d.cited_order_ids.slice(0, 3), "KGS-9999-001"];
    d.figures_used.push({ key: "projected_savings_per_order", value: 50 });
    const r = checkDraft(d, evidence);
    expect(r.ok).toBe(false);
    const all = r.issues.join("\n");
    expect(all).toMatch(/₹99/);
    expect(all).toMatch(/45%/);
    expect(all).toMatch(/KGS-9999-001/);
    expect(all).toMatch(/does not match computed/);
    expect(all).toMatch(/guarantee/);
  });

  it("rejects output that does not match the schema", () => {
    expect(checkDraft({ title: "x" }, evidence).ok).toBe(false);
    expect(checkDraft({ _unparseable: "not json" }, evidence).ok).toBe(false);
  });

  it("retries once with feedback, then accepts a fixed draft", async () => {
    const drafter = new FakeDrafter((d, call) => {
      if (call === 1) d.problem += " Profit fell by ₹1,000 per order.";
      return d;
    });
    const { app } = await setup(drafter);
    const p = await newProposal(app);
    expect(drafter.calls).toBe(2);
    expect(p.attempts).toBe(2);
    expect(p.status).toBe("awaiting_approval");
  });

  it("marks the proposal needs_revision when drafts keep failing, and blocks approval", async () => {
    const drafter = new FakeDrafter((d) => ({ ...d, cited_order_ids: ["FAKE-1", "FAKE-2", "FAKE-3"] }));
    const { app, store } = await setup(drafter);
    const p = await newProposal(app);
    expect(p.status).toBe("needs_revision");
    expect(p.issues.join(" ")).toMatch(/FAKE-1/);
    const res = await app.inject({ method: "POST", url: `/api/proposals/${p.proposalId}/approve`, payload: { draftHash: p.draftHash } });
    expect(res.statusCode).toBe(409);
    expect(await store.listTickets()).toHaveLength(0);
  });

  it("surfaces drafter errors without crashing", async () => {
    const failing: Drafter = { kind: "gemini", model: "test", draft: async () => Promise.reject(new Error("API key not valid")) };
    const { app } = await setup(failing);
    const p = await newProposal(app);
    expect(p.status).toBe("needs_revision");
    expect(p.issues[0]).toMatch(/API key not valid/);
  });
});

describe("analysis API", () => {
  it("serves source orders for a component, filterable by zone", async () => {
    const { app } = await setup();
    const res = await app.inject({ url: "/api/analysis/orders?component=shipping&period=2026-10&dimension=zone&segment=national" });
    const body = res.json();
    expect(body.count).toBeGreaterThan(0);
    for (const r of body.rows) {
      expect(r.zone).toBe("national");
      expect(r.period).toBe("2026-10");
    }
  });

  it("rejects unknown components", async () => {
    const { app } = await setup();
    expect((await app.inject({ url: "/api/analysis/orders?component=nope" })).statusCode).toBe(400);
  });
});
