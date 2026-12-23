// Quick local benchmark: starts the API in-process on a random port (in-memory store, offline drafter),
// times each endpoint over real HTTP, then shuts down. Usage: npx tsx scripts/bench.ts
import { join } from "node:path";
import { buildApp } from "../apps/server/src/app";
import { FakeDrafter } from "../apps/server/src/drafter/fake";
import { Engine } from "../apps/server/src/engine";
import { MemoryStore } from "../apps/server/src/store/memory";

const t0 = performance.now();
const engine = new Engine(join(import.meta.dirname, "..", "fixtures"));
const loadMs = performance.now() - t0;
const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
await app.listen({ port: 0, host: "127.0.0.1" });
const addr = app.server.address();
const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

async function time(label: string, n: number, fn: () => Promise<Response>) {
  const ms: number[] = [];
  let bytes = 0;
  for (let i = 0; i < n; i++) {
    const s = performance.now();
    const r = await fn();
    bytes = (await r.arrayBuffer()).byteLength;
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  const p = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]!.toFixed(1);
  console.log(`${label.padEnd(34)} n=${String(n).padEnd(4)} p50=${p(0.5)}ms p95=${p(0.95)}ms size=${(bytes / 1024).toFixed(1)}KB`);
}
const post = (u: string, b: unknown = {}) => fetch(base + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });

console.log(`Load + compute fixtures (once at startup): ${loadMs.toFixed(1)}ms`);
await time("GET /api/analysis", 200, () => fetch(base + "/api/analysis"));
await time("GET /api/forecast", 200, () => fetch(base + "/api/forecast"));
await time("GET /api/analysis/orders (shipping)", 200, () => fetch(base + "/api/analysis/orders?component=shipping"));
await time("POST /api/proposals (offline drafter)", 100, () => post("/api/proposals"));
const p = await (await post("/api/proposals")).json();
await time("POST approve (retries, same ticket)", 200, () => post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash }));
const tid = (await (await post(`/api/proposals/${p.proposalId}/approve`, { draftHash: p.draftHash })).json()).ticket.ticketId;

const burst = await Promise.all(Array.from({ length: 50 }, async () => {
  const q = await (await post("/api/proposals")).json();
  return (await post(`/api/proposals/${q.proposalId}/approve`, { draftHash: q.draftHash })).json();
}));
console.log(`50 concurrent proposals+approvals -> tickets created: ${burst.filter((b) => b.created).length + 1 - 1}, distinct ticket IDs: ${new Set(burst.map((b) => b.ticket.ticketId)).size} (same as ${tid}: ${burst.every((b) => b.ticket.ticketId === tid)})`);
await time("POST /api/tickets/:id/verify", 100, () => post(`/api/tickets/${tid}/verify`));
await app.close();
