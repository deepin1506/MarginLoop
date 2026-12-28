import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { MAX_DEMO_STARTS, type AuthOptions } from "../src/auth";
import { loadConfig } from "../src/config";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { DEMO_LIMIT, GUEST_LIMITS, Guests, MAX_ROOMS } from "../src/guests";
import { MemoryStore } from "../src/store/memory";

const FIXTURES = join(import.meta.dirname, "..", "..", "..", "fixtures");
const engine = new Engine(FIXTURES);
const glass = new Engine(join(FIXTURES, "shops", "glass"));
const PASSCODE = "correct-horse-mug";

const start = async (auth: AuthOptions = {}) => {
  const [store, glassStore] = [new MemoryStore(), new MemoryStore()];
  const app = await buildApp({ engine, store, shops: [{ id: "glass", engine: glass, store: glassStore }], drafter: new FakeDrafter(), auth: { passcode: PASSCODE, demo: true, failureDelayMs: 0, ...auth }, now: auth.now });
  const open = async (url: string, payload: object = {}, from = "203.0.113.5") => {
    const res = await app.inject({ method: "POST", url, payload, headers: { "x-forwarded-for": from } });
    const cookie = String(res.headers["set-cookie"] ?? "").split(";")[0]!;
    const ask = async (method: "GET" | "POST", url: string, body?: object, shop?: string) => {
      const r = await app.inject({ method, url, headers: { cookie, ...(shop && { "x-dataset-id": shop }) }, ...(method === "POST" && { payload: body ?? {} }) });
      return { status: r.statusCode, body: r.json() };
    };
    return { status: res.statusCode, body: res.json(), cookie, header: String(res.headers["set-cookie"]), ask };
  };
  return { app, store, glassStore, guest: (from?: string) => open("/api/session/demo", {}, from), owner: () => open("/api/session", { passcode: PASSCODE }) };
};
type Visitor = Awaited<ReturnType<Awaited<ReturnType<typeof start>>["guest"]>>;

const sayYes = async (v: Visitor, shop?: string) => {
  const plan = (await v.ask("POST", "/api/proposals", {}, shop)).body;
  return v.ask("POST", `/api/proposals/${plan.proposalId}/approve`, { draftHash: plan.draftHash, approvedBy: "Judge" }, shop);
};
const tickets = async (v: Visitor, shop?: string) => (await v.ask("GET", "/api/tickets", undefined, shop)).body.tickets.length;

describe("trying the demo without the passcode", () => {
  it("opens with one press, and the sign-in screen is told about it", async () => {
    const { app, guest } = await start();
    expect((await app.inject("/api/session")).json()).toEqual({ required: true, signedIn: false, demo: true });
    const v = await guest();
    expect(v.status).toBe(200);
    expect(v.header).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await v.ask("GET", "/api/analysis")).status).toBe(200);
    expect((await v.ask("GET", "/api/session")).body.signedIn).toBe(true);
    expect((await v.ask("GET", "/api/shops")).body.shops).toHaveLength(2);
  });

  it("is off unless it's switched on", async () => {
    const { app, guest } = await start({ demo: false });
    expect((await app.inject("/api/session")).json()).toEqual({ required: true, signedIn: false });
    expect((await guest()).status).toBe(404);
    const open = await start({ passcode: undefined });
    expect((await open.guest()).status).toBe(404);
    expect(loadConfig({}).guestDemo).toBe(false);
    expect(loadConfig({ GUEST_DEMO: "1" }).guestDemo).toBe(true);
    expect(() => loadConfig({ K_SERVICE: "marginloop", GUEST_DEMO: "1" })).toThrow(/APP_PASSCODE/);
  });

  it("lets a guest go through the whole story, one ticket per trial", async () => {
    const { guest } = await start();
    const v = await guest();
    const first = await sayYes(v);
    expect(first.status).toBe(201);
    expect((await sayYes(v)).status).toBe(200);
    expect(await tickets(v)).toBe(1);
    expect((await v.ask("POST", `/api/tickets/${first.body.ticket.ticketId}/verify`)).body.ticket.status).toBe("trial_met");
  });

  it("keeps each guest apart from other guests and from the owner", async () => {
    const { store, glassStore, guest, owner } = await start();
    const [a, b, own] = [await guest(), await guest(), await owner()];
    await sayYes(a);
    await sayYes(a, "shop-glass");
    expect([await tickets(a), await tickets(a, "shop-glass")]).toEqual([1, 1]);
    for (const other of [b, own]) expect([await tickets(other), await tickets(other, "shop-glass")]).toEqual([0, 0]);
    expect([await store.listTickets(), await glassStore.listTickets()]).toEqual([[], []]);
    expect(await store.listActivity(50)).toHaveLength(1); // only the owner's own sign-in

    await sayYes(own);
    expect(await store.listTickets()).toHaveLength(1);
    expect(await tickets(b)).toBe(0);
    expect(JSON.stringify((await b.ask("GET", "/api/activity")).body.entries)).not.toContain("Judge");
  });

  it("doesn't hand one visitor's draft or plan to another", async () => {
    const { guest, owner } = await start();
    const [a, b, own] = [await guest(), await guest(), await owner()];
    const { draftId } = (await a.ask("POST", "/api/drafts")).body;
    const done = (await a.ask("GET", `/api/drafts/${draftId}`)).body;
    expect(done.state).toBe("done");
    for (const other of [b, own]) {
      expect((await other.ask("GET", `/api/drafts/${draftId}`)).status).toBe(404);
      expect((await other.ask("GET", `/api/proposals/${done.proposal.proposalId}`)).status).toBe(404);
      expect((await other.ask("POST", `/api/proposals/${done.proposal.proposalId}/approve`, { draftHash: done.proposal.draftHash, approvedBy: "X" })).status).toBe(404);
    }
  });

  it("refuses a guest cookie that was changed, has run out, or poses as the owner's", async () => {
    let now = new Date("2026-12-28T09:00:00Z");
    const { app, guest } = await start({ now: () => now });
    const status = async (value: string, target = app) => (await target.inject({ url: "/api/analysis", headers: { cookie: `ml_session=${value}` } })).statusCode;
    const good = (await guest()).cookie.slice("ml_session=".length);
    const [expires, id, signature] = good.split(".") as [string, string, string];
    expect(await status(good)).toBe(200);
    for (const bad of [`${expires}.${signature}`, `${expires}.someone-else.${signature}`, `${Number(expires) + 1}.${id}.${signature}`, `${expires}..${signature}`, `${expires}.${id}.x.${signature}`, `${expires}.${id}.`]) expect(await status(bad), bad).toBe(401);
    expect(await status(good, (await start({ demo: false, now: () => now })).app)).toBe(401); // switching the demo off ends every guest's visit
    now = new Date("2026-12-28T21:00:01Z");
    expect(await status(good)).toBe(401);
  });

  it("limits how often one address can start, whatever it writes in front", async () => {
    let now = new Date("2026-12-28T09:10:00Z");
    const { guest } = await start({ now: () => now });
    for (let i = 0; i < MAX_DEMO_STARTS; i++) expect((await guest(`10.0.0.${i}, 203.0.113.5`)).status).toBe(200);
    expect((await guest("203.0.113.5")).status).toBe(429);
    expect((await guest("203.0.113.6")).status).toBe(200);
    now = new Date("2026-12-28T10:00:00Z");
    expect((await guest("203.0.113.5")).status).toBe(200);
  });

  it("stops a guest at the limit, but not other guests, the arithmetic or the owner", async () => {
    const { guest, owner } = await start();
    const [a, b, own] = [await guest(), await guest(), await owner()];
    for (let i = 0; i < GUEST_LIMITS.plan.each; i++) expect((await a.ask("POST", "/api/proposals")).status).toBe(201);
    expect(await a.ask("POST", "/api/drafts")).toMatchObject({ status: 429, body: { error: DEMO_LIMIT } });
    expect((await a.ask("POST", "/api/proposals", { offline: true })).status).toBe(201); // the template costs nothing
    expect((await a.ask("GET", "/api/checks")).status).toBe(200);
    expect((await b.ask("POST", "/api/drafts")).status).toBe(202);
    for (let i = 0; i <= GUEST_LIMITS.plan.each; i++) expect((await own.ask("POST", "/api/proposals")).status).toBe(201);
  });
});

describe("the guests' rooms", () => {
  const few = { ...GUEST_LIMITS, agent: { each: 2, all: 3 } };

  it("share one limit a day, which starts again the next day", () => {
    let now = new Date("2026-12-28T23:00:00Z");
    const g = new Guests(() => ({}), () => now, few);
    const ask = (id: string) => () => g.spend(id, "POST", "/api/explain", {});
    ask("a")(), ask("a")(), ask("b")();
    expect(ask("a")).toThrow(DEMO_LIMIT);
    expect(ask("c")).toThrow(DEMO_LIMIT);
    expect(() => g.spend("c", "GET", "/api/explain", null)).not.toThrow();
    now = new Date("2026-12-29T00:00:00Z");
    expect(ask("c")).not.toThrow();
  });

  it("forget the visitor who left longest ago when there are too many", () => {
    let made = 0;
    const g = new Guests(() => ++made);
    for (let i = 0; i < MAX_ROOMS; i++) g.room(`v${i}`);
    expect(g.room("v0")).toBe(1);
    g.room("one more");
    expect(g.room("v0")).toBe(1);
    expect(g.room("v1")).toBe(MAX_ROOMS + 2);
  });

  it("have a limit on every request that makes an AI work", async () => {
    const { app } = await start();
    const g = new Guests(() => ({}), undefined, { plan: { each: 0, all: 0 }, agent: { each: 0, all: 0 }, sheet: { each: 0, all: 0 }, quick: { each: 0, all: 0 } });
    // Each POST route is either limited, or known to be arithmetic, a decision or a setting.
    const free = ["/api/session", "/api/session/demo", "/api/session/sign-out", "/api/proposals/:id/approve", "/api/proposals/:id/reject", "/api/tickets/:id/verify", "/api/helper/lookup", "/api/helper/forget", "/api/agents/check"];
    const routes = app.printRoutes({ commonPrefix: false }).split("\n");
    const posts: string[] = [];
    const path: string[] = [];
    for (const line of routes) {
      const m = /^([│ ]*)[├└]── (\S+)(?: \((.*)\))?/.exec(line);
      if (!m) continue;
      const depth = m[1]!.length / 4;
      path.length = depth;
      path[depth] = m[2]!;
      if (m[3]?.includes("POST")) posts.push(path.join(""));
    }
    const api = posts.filter((p) => p.startsWith("/api/"));
    expect(api.length).toBeGreaterThan(18);
    const unlimited = api.filter((route) => {
      try {
        g.spend("x", "POST", route, {});
        return true;
      } catch {
        return false;
      }
    });
    expect(unlimited.sort()).toEqual(free.sort());
  });
});
