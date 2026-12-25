import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { COMPONENTS, DataError, DIMENSIONS, sourceOrders, type ComponentKey, type DimensionKey } from "@marginloop/core";
import { registerAuth, type AuthOptions } from "./auth";
import type { Drafter } from "./drafter/types";
import type { Engine } from "./engine";
import { registerMcp, type McpHttpOptions } from "./mcp/http";
import type { Store } from "./store/types";
import { HttpError, Workflow } from "./workflow";

export interface AppDeps {
  engine: Engine;
  store: Store;
  drafter: Drafter;
  webDist?: string;
  mcp?: McpHttpOptions;
  auth?: AuthOptions;
  logger?: boolean;
  now?: () => Date;
}

const COMPONENT_KEYS = COMPONENTS.map((c) => c.key) as string[];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  const wf = new Workflow(deps.engine, deps.store, deps.drafter, deps.now);
  const { engine } = deps;

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err instanceof DataError) return reply.status(422).send({ error: err.message, details: err.issues });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.status(status).send({ error: status >= 500 ? "Internal error" : (err as Error).message });
  });

  // Must come before the routes: every /api route after this needs a signed-in visitor.
  registerAuth(app, deps.auth);

  app.get("/api/health", async () => ({
    ok: true,
    store: deps.store.kind,
    drafter: wf.drafterInfo,
    seller: engine.ds.seller.name,
  }));

  // 1. Analyze the margin drop.
  app.get("/api/analysis", async () => engine.analysis);

  app.get<{ Querystring: { component?: string; period?: string; dimension?: string; segment?: string } }>(
    "/api/analysis/orders",
    async (req) => {
      const { component = "returns", period, dimension, segment } = req.query;
      if (!COMPONENT_KEYS.includes(component)) throw new HttpError(400, `Unknown component ${component}`);
      let rows = sourceOrders(engine.base, engine.cur, component as ComponentKey);
      if (period) rows = rows.filter((r) => r.period === period);
      if (dimension && segment) {
        const fn = DIMENSIONS[dimension as DimensionKey];
        if (!fn) throw new HttpError(400, `Unknown dimension ${dimension}`);
        const ids = new Set(
          [...engine.base.lines, ...engine.cur.lines].filter((l) => fn(l) === segment).map((l) => l.order.orderId),
        );
        rows = rows.filter((r) => ids.has(r.orderId));
      }
      return { component, count: rows.length, rows };
    },
  );

  // 2. Forecast the smaller-box trial.
  app.get("/api/forecast", async () => engine.forecast);

  // 3. Draft, preview and approve a ticket.
  app.post("/api/proposals", async (_req, reply) => reply.status(201).send(await wf.createProposal()));
  app.get<{ Params: { id: string } }>("/api/proposals/:id", async (req) => wf.getProposal(req.params.id));
  app.post<{ Params: { id: string }; Body: { draftHash?: string; approvedBy?: string } }>(
    "/api/proposals/:id/approve",
    async (req, reply) => {
      const res = await wf.approve(req.params.id, req.body ?? {});
      return reply.status(res.created ? 201 : 200).send(res);
    },
  );
  app.post<{ Params: { id: string }; Body: { reason?: string } }>("/api/proposals/:id/reject", async (req) =>
    wf.reject(req.params.id, req.body?.reason),
  );

  app.get("/api/tickets", async () => ({ tickets: await deps.store.listTickets() }));
  app.get<{ Params: { id: string } }>("/api/tickets/:id", async (req) => wf.getTicket(req.params.id));

  // 4. Verify the trial against the later settlement.
  app.post<{ Params: { id: string } }>("/api/tickets/:id/verify", async (req) => wf.verifyTicket(req.params.id));

  // The same calculations for other agents, over MCP.
  registerMcp(app, engine, deps.mcp);

  if (deps.webDist && existsSync(deps.webDist)) {
    await app.register(fastifyStatic, { root: deps.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
