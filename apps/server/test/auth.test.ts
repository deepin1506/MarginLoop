import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import type { AuthOptions } from "../src/auth";
import { loadConfig } from "../src/config";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const PASSCODE = "correct-horse-mug";
const start = (auth?: AuthOptions) =>
  buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), auth: auth && { failureDelayMs: 0, ...auth } });
type App = Awaited<ReturnType<typeof start>>;

const signIn = (app: App, passcode: unknown = PASSCODE, headers = {}) => app.inject({ method: "POST", url: "/api/session", payload: { passcode }, headers });
const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"]).split(";")[0]!;

describe("web app sign-in", () => {
  it("closes every API route except the session ones", async () => {
    const app = await start({ passcode: PASSCODE });
    const routes = [
      ["GET", "/api/health"],
      ["GET", "/api/analysis"],
      ["GET", "/api/analysis/orders?component=shipping"],
      ["GET", "/api/forecast"],
      ["POST", "/api/proposals"],
      ["GET", "/api/proposals/x"],
      ["POST", "/api/proposals/x/approve"],
      ["POST", "/api/proposals/x/reject"],
      ["GET", "/api/tickets"],
      ["GET", "/api/tickets/x"],
      ["POST", "/api/tickets/x/verify"],
      ["HEAD", "/api/analysis"],
      ["GET", "/%61pi/analysis"], // the same route, written differently
    ] as const;
    for (const [method, url] of routes) expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(401);
    expect((await app.inject("/api/session")).json()).toEqual({ required: true, signedIn: false });
  });

  it("opens the app with the passcode and closes it on sign-out", async () => {
    const app = await start({ passcode: PASSCODE });
    const res = await signIn(app, ` ${PASSCODE} `);
    expect(res.statusCode).toBe(200);
    expect(res.headers["set-cookie"]).toMatch(/HttpOnly; SameSite=Strict/);
    expect(res.headers["set-cookie"]).not.toContain(PASSCODE);

    const headers = { cookie: `other=1; ${cookieOf(res)}` };
    expect((await app.inject({ url: "/api/analysis", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/proposals", headers })).statusCode).toBe(201);

    const out = await app.inject({ method: "POST", url: "/api/session/sign-out", headers });
    expect(out.json().signedIn).toBe(false);
    expect(out.headers["set-cookie"]).toMatch(/Max-Age=0/);
  });

  it("marks the cookie Secure behind Cloud Run's HTTPS", async () => {
    const app = await start({ passcode: PASSCODE });
    expect((await signIn(app, PASSCODE, { "x-forwarded-proto": "https" })).headers["set-cookie"]).toMatch(/; Secure/);
  });

  it("refuses wrong passcodes and odd input", async () => {
    const app = await start({ passcode: PASSCODE });
    for (const bad of ["wrong", "", PASSCODE + "x", null, 42, { a: 1 }, [PASSCODE]]) {
      const res = await signIn(app, bad);
      expect(res.statusCode).toBe(401);
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
  });

  it("refuses forged, stretched and expired cookies, and ones from an older passcode", async () => {
    let now = new Date("2026-12-28T09:00:00Z");
    const app = await start({ passcode: PASSCODE, now: () => now });
    const status = async (cookie: string, target = app) => (await target.inject({ url: "/api/analysis", headers: { cookie } })).statusCode;
    const good = cookieOf(await signIn(app));
    const [expires, signature] = good.slice("ml_session=".length).split(".");
    expect(await status(good)).toBe(200);
    expect(await status(`ml_session=${Number(expires) + 1000}.${signature}`)).toBe(401);
    expect(await status("ml_session=9999999999999.forged")).toBe(401);
    expect(await status("ml_session=")).toBe(401);
    expect(await status(good, await start({ passcode: "another-passcode", now: () => now }))).toBe(401);
    now = new Date("2026-12-28T21:00:01Z");
    expect(await status(good)).toBe(401);
  });

  it("stays open on your own computer when no passcode is set", async () => {
    const app = await start();
    expect((await app.inject("/api/analysis")).statusCode).toBe(200);
    expect((await app.inject("/api/session")).json()).toEqual({ required: false, signedIn: true });
  });

  it("won't start on Cloud Run without a passcode, or anywhere with a short one", async () => {
    expect(() => loadConfig({ K_SERVICE: "marginloop" })).toThrow(/APP_PASSCODE/);
    expect(loadConfig({ K_SERVICE: "marginloop", APP_PASSCODE: PASSCODE }).passcode).toBe(PASSCODE);
    await expect(start({ passcode: "short" })).rejects.toThrow(/at least 12/);
  });
});
