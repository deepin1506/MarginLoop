import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { COMPONENTS, DataError, DIMENSIONS, sourceOrders, type ComponentKey, type DimensionKey } from "@marginloop/core";
import { registerAuth, type AuthOptions } from "./auth";
import type { Critic } from "./critic/critic";
import { DraftJobs, MAX_WAIT_MS } from "./draft-jobs";
import type { Drafter } from "./drafter/types";
import type { Engine } from "./engine";
import { registerMcp, type McpHttpOptions } from "./mcp/http";
import type { Store } from "./store/types";
import { NameMapper, type SheetMapper } from "./upload/mapper";
import { registerUploads } from "./upload/routes";
import { Uploads, type Dataset } from "./upload/uploads";
import { HttpError } from "./http-error";
import { Workflow } from "./workflow";

export interface AppDeps {
  engine: Engine;
  store: Store;
  drafter: Drafter;
  critic?: Critic; // reads the wording of drafts Gemini wrote. Skipped when unset
  webDist?: string;
  mcp?: McpHttpOptions;
  auth?: AuthOptions;
  mapper?: SheetMapper; // suggests columns for uploaded sheets. By name when unset
  logger?: boolean;
  now?: () => Date;
}

const COMPONENT_KEYS = COMPONENTS.map((c) => c.key) as string[];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  const { engine } = deps;
  const uploads = new Uploads(engine, deps.drafter, deps.mapper ?? new NameMapper(), deps.now, deps.critic);
  const drafts = new DraftJobs(undefined, (err) => app.log.error(err));
  const demo: Dataset = { id: "demo", engine, workflow: new Workflow(engine, deps.store, deps.drafter, deps.now, deps.critic), told: [], notes: [], files: [] };

  /** The demo seller, or the upload named in the request. In a header, so the ID stays out of URLs and logs. */
  const dataset = (req: FastifyRequest): Dataset => {
    const id = req.headers["x-dataset-id"];
    if (id === undefined || id === demo.id) return demo;
    const found = typeof id === "string" ? uploads.get(id) : undefined;
    if (!found) throw new HttpError(410, "That upload is no longer available. Upload your sheets again.");
    return found;
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err instanceof DataError) return reply.status(422).send({ error: err.message, details: err.issues });
    if ((err as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") return reply.status(413).send({ error: "That file is over 5 MB. Export one month at a time." });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.status(status).send({ error: status >= 500 ? "Internal error" : (err as Error).message });
  });

  // Must come before the routes: every /api route after this needs a signed-in visitor.
  registerAuth(app, deps.auth);

  app.get("/api/health", async () => ({
    ok: true,
    store: deps.store.kind,
    drafter: demo.workflow.drafterInfo,
    seller: engine.ds.seller.name,
  }));

  app.get("/api/dataset", async (req) => {
    const { id, told, notes, files } = dataset(req);
    return { kind: id === demo.id ? "demo" : "upload", told, notes, files };
  });
  registerUploads(app, uploads, engine.ds.boxes);

  // 1. Analyze the margin drop.
  app.get("/api/analysis", async (req) => dataset(req).engine.analysis);

  app.get<{ Querystring: { component?: string; period?: string; dimension?: string; segment?: string } }>(
    "/api/analysis/orders",
    async (req) => {
      const { engine } = dataset(req);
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
  app.get("/api/forecast", async (req) => dataset(req).engine.forecast);

  // 3. Draft, preview and approve a ticket.
  app.post<{ Body: { offline?: boolean } | null }>("/api/proposals", async (req, reply) =>
    reply.status(201).send(await dataset(req).workflow.createProposal({ offline: req.body?.offline === true })),
  );
  // The same draft for browsers, which can't hold one request open as long as Gemini may need.
  app.post("/api/drafts", async (req, reply) => {
    const d = dataset(req);
    return reply.status(202).send(drafts.start(d.id, () => d.workflow.createProposal()));
  });
  app.get<{ Params: { id: string }; Querystring: { waitMs?: string } }>("/api/drafts/:id", async (req) =>
    drafts.wait(dataset(req).id, req.params.id, Number(req.query.waitMs ?? MAX_WAIT_MS) || 0),
  );
  app.get<{ Params: { id: string } }>("/api/proposals/:id", async (req) => dataset(req).workflow.getProposal(req.params.id));
  app.post<{ Params: { id: string }; Body: { draftHash?: string; approvedBy?: string } }>(
    "/api/proposals/:id/approve",
    async (req, reply) => {
      const res = await dataset(req).workflow.approve(req.params.id, req.body ?? {});
      return reply.status(res.created ? 201 : 200).send(res);
    },
  );
  app.post<{ Params: { id: string }; Body: { reason?: string } }>("/api/proposals/:id/reject", async (req) =>
    dataset(req).workflow.reject(req.params.id, req.body?.reason),
  );

  app.get("/api/tickets", async (req) => ({ tickets: await dataset(req).workflow.listTickets() }));
  app.get<{ Params: { id: string } }>("/api/tickets/:id", async (req) => dataset(req).workflow.getTicket(req.params.id));

  // 4. Verify the trial against the later settlement.
  app.post<{ Params: { id: string } }>("/api/tickets/:id/verify", async (req) => {
    const d = dataset(req);
    // An upload has no later sheet yet, and must never be checked against the demo's trial.
    if (d.id !== demo.id) throw new HttpError(409, "Verify isn't available for uploaded sheets yet.");
    return d.workflow.verifyTicket(req.params.id);
  });

  // The same calculations for other agents, over MCP.
  registerMcp(app, engine, deps.mcp);

  if (deps.webDist && existsSync(deps.webDist)) {
    await app.register(fastifyStatic, { root: deps.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (/^\/(api|assets)\//.test(req.url)) return reply.status(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
