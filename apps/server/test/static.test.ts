import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

it("serves files built after it started, and still says 404 for missing ones", async () => {
  const web = mkdtempSync(join(tmpdir(), "web-"));
  try {
    mkdirSync(join(web, "assets"));
    writeFileSync(join(web, "index.html"), "<p>app</p>");
    const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
    const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), webDist: web });
    const get = (url: string) => app.inject({ url });
    expect((await get("/assets/new.js")).statusCode).toBe(404);
    writeFileSync(join(web, "assets", "new.js"), "1");
    expect((await get("/assets/new.js")).statusCode).toBe(200);
    expect((await get("/")).body).toContain("app");
    expect((await get("/some-page")).body).toContain("app");
    expect((await get("/api/none")).json()).toEqual({ error: "Not found" });
    expect((await get("/assets/..%2f..%2fetc/passwd")).statusCode).not.toBe(200);
  } finally {
    rmSync(web, { recursive: true });
  }
});
