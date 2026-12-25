import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app";
import { ClaimBook, coreFigures, type Claim, type ClaimCheck } from "../src/claims";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import { MemoryStore } from "../src/store/memory";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const engine = new Engine(join(ROOT, "fixtures"));
const TOOLS = ["analyze", "check_claim", "forecast", "verify"];

describe("claims and receipts", () => {
  const book = new ClaimBook(engine);
  const claim = book.claims(["projected_savings_per_order"])[0]!;
  const status = (c: Parameters<ClaimBook["check"]>[0]) => book.check(c).status;

  it("verifies every figure it issues", () => {
    for (const c of book.claims(coreFigures(engine).map((f) => f.key))) {
      expect(book.check({ figure: c.figure, value: c.value, unit: c.unit, receipt: c.receipt, orderIds: c.sampleOrderIds })).toMatchObject({
        status: "verified",
        receiptChecked: true,
      });
    }
  });

  it("rejects made-up, altered and unsupported claims, and says why", () => {
    expect(status({ figure: "projected_gst_savings", value: 12 })).toBe("unknown_figure");
    expect(status({ ...claim, value: claim.value + 0.01 })).toBe("value_mismatch");
    expect(status({ ...claim, unit: "percent" })).toBe("unit_mismatch");
    expect(status({ ...claim, orderIds: ["KGS-9999-001"] })).toBe("unsupported_orders");
    expect(status({ ...claim, receipt: "mlr1-000000000000000000000000" })).toBe("receipt_mismatch");
    const shipping = book.claims(["driver_shipping"])[0]!;
    expect(book.check({ figure: "driver_shipping", value: -shipping.value }).reason).toMatch(/wrong sign/i);
  });

  it("doesn't let one figure's receipt vouch for another", () => {
    const other = book.claims(["projected_shipping_savings_per_order"])[0]!;
    expect(status({ ...claim, receipt: other.receipt })).toBe("receipt_mismatch");
  });

  it("rejects a receipt from older data even when the value is the same", () => {
    const changed = new Engine(join(ROOT, "fixtures"));
    changed.ds.current.settlements[0]!.settlementDate = "2026-11-30";
    expect(new ClaimBook(changed).check(claim)).toMatchObject({ status: "receipt_mismatch", computedValue: claim.value });
  });

  it("never lists a pending order behind an observed saving", () => {
    const pending = engine.verify().pending[0]!.orderId;
    const observed = book.claims(["observed_savings_per_order"])[0]!;
    expect(observed.sourceOrderCount).toBe(engine.verify().settledOrders);
    expect(status({ ...observed, orderIds: [pending] })).toBe("unsupported_orders");
  });
});

type Structured = Record<string, unknown> & { claims: Claim[]; allVerified: boolean; results: ClaimCheck[] };
async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Structured> {
  const res = await client.callTool({ name, arguments: args });
  expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
  // Apps that ignore structuredContent must still see the same data as text.
  expect(JSON.parse((res.content[0] as { text: string }).text)).toEqual(res.structuredContent);
  return res.structuredContent as Structured;
}

/** What an agent does: read the figures, hand the claims on, and have the receiver check them. */
async function exercise(client: Client) {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
  for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);

  const analysis = await call(client, "analyze", { component: "shipping", splitBy: "zone", orderLimit: 2 });
  const forecast = await call(client, "forecast");
  const trial = await call(client, "verify");
  expect(analysis).toMatchObject({ detail: { component: "shipping", splitBy: "zone" } });
  expect((analysis.detail as { topOrders: unknown[] }).topOrders).toHaveLength(2);
  expect(forecast).toMatchObject({ eligibleOrders: engine.forecast.eligibleOrders });
  expect(trial).toMatchObject({ verdict: "met", pendingOrders: engine.verify().pending.length });

  const claims = [...analysis.claims, ...forecast.claims, ...trial.claims].map(({ figure, value, unit, receipt }) => ({ figure, value, unit, receipt }));
  expect((await call(client, "check_claim", { claims })).allVerified).toBe(true);

  claims[0]!.value += 5;
  const bad = await call(client, "check_claim", { claims });
  expect(bad.allVerified).toBe(false);
  expect(bad.results.filter((r) => !r.verified).map((r) => r.status)).toEqual(["value_mismatch"]);

  const invalid = await client.callTool({ name: "analyze", arguments: { component: "gst" } });
  expect(invalid.isError).toBe(true);
}

// "legacy" is the 2025 handshake many AI apps still use; "auto" picks the 2026-07-28 protocol.
describe.each(["legacy", "auto"] as const)("MCP server, %s protocol", (mode) => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter() });
    await app.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(() => app.close());
  const newClient = () => new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });

  it("serves the tools to a client that starts it over stdio", async () => {
    const client = newClient();
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "apps/server/src/mcp/stdio.ts"], cwd: ROOT }));
    try {
      expect(client.getInstructions()).toMatch(/check_claim/);
      await exercise(client);
    } finally {
      await client.close();
    }
  }, 20_000);

  it("serves the tools over HTTP at /mcp", async () => {
    const client = newClient();
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`)));
    try {
      await exercise(client);
    } finally {
      await client.close();
    }
  }, 20_000);
});

describe("/mcp host check", () => {
  const post = (port: number, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const req = request(
        { port, host: "127.0.0.1", path: "/mcp", method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      );
      req.on("error", reject);
      req.end(body);
    });

  it("refuses unknown hosts and origins until they are allowed", async () => {
    const start = async (mcpAllowedHosts?: string[]) => {
      const app = await buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), mcpAllowedHosts });
      await app.listen({ port: 0, host: "127.0.0.1" });
      return { app, port: (app.server.address() as AddressInfo).port };
    };
    const closed = await start();
    const open = await start(["marginloop.example"]);
    try {
      expect(await post(closed.port, { host: "localhost" })).toBe(200);
      expect(await post(closed.port, { host: "marginloop.example" })).toBe(403);
      expect(await post(closed.port, { host: "localhost", origin: "https://evil.example" })).toBe(403);
      expect(await post(open.port, { host: "marginloop.example" })).toBe(200);
    } finally {
      await closed.app.close();
      await open.app.close();
    }
  });
});
