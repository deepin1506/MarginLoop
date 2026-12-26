import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { COMPONENTS, DataError, DIMENSIONS, sourceOrders, type ComponentKey, type DimensionKey } from "@marginloop/core";
import type { A2AAgent } from "./agents/a2a-client";
import { Disputes, type DisputeOptions } from "./agents/disputes";
import { Explanations } from "./agents/explanations";
import { Roster } from "./agents/roster";
import { registerAuth, type AuthOptions } from "./auth";
import type { Critic } from "./critic/critic";
import { DraftJobs, MAX_WAIT_MS } from "./draft-jobs";
import type { Drafter, TicketDraft } from "./drafter/types";
import type { Engine } from "./engine";
import { HEAR_ROUTE, registerHelper, type HelperDeps } from "./helper/routes";
import { registerMcp, type McpHttpOptions } from "./mcp/http";
import type { Store } from "./store/types";
import { isTranslationLang, Translations, type TranslateSentences } from "./translate";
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
  triageAgent?: A2AAgent; // prepares disputes, over A2A. Not connected when unset
  drilldown?: A2AAgent; // explains why a figure moved, over A2A. Not connected when unset
  translate?: TranslateSentences; // puts AI-written text into the seller's language. It stays in English when unset
  helper?: HelperDeps; // hears spoken questions and sorts unusual ones. Typing and the usual questions work without it
  disputes?: Pick<DisputeOptions, "pollMs" | "giveUpMs">; // shorter waits for other agents, for tests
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

  const disputes = new Disputes(engine, deps.store, deps.triageAgent, { ...deps.disputes, now: deps.now, onError: (err) => app.log.error(err) });
  const explanations = new Explanations(engine, deps.store, deps.drilldown, { ...deps.disputes, now: deps.now, onError: (err) => app.log.error(err) });
  const roster = new Roster({ triageagent: deps.triageAgent, drilldown: deps.drilldown }, deps.critic, deps.now);
  const translations = new Translations(deps.translate, (err) => app.log.error(err));
  const draft = async (d: Dataset, opts?: { offline?: boolean }) => {
    const p = await d.workflow.createProposal(opts);
    roster.drafted(p);
    return p;
  };

  /** The demo seller, or the upload named in the request. In a header, so the ID stays out of URLs and logs. */
  const dataset = (req: FastifyRequest): Dataset => {
    const id = req.headers["x-dataset-id"];
    if (id === undefined || id === demo.id) return demo;
    const found = typeof id === "string" ? uploads.get(id) : undefined;
    if (!found) throw new HttpError(410, "That upload is no longer available. Upload your sheets again.");
    return found;
  };

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err instanceof DataError) return reply.status(422).send({ error: err.message, details: err.issues });
    if ((err as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.status(413).send({ error: req.routeOptions.url === HEAR_ROUTE ? "That recording is too long. Ask in a few words." : "That file is over 5 MB. Export one month at a time." });
    }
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
    voice: deps.helper?.transcribe !== undefined,
    naturalVoice: deps.helper?.say !== undefined,
  }));

  app.get("/api/dataset", async (req) => {
    const { id, told, notes, files } = dataset(req);
    return { kind: id === demo.id ? "demo" : "upload", told, notes, files };
  });
  registerUploads(app, uploads, engine.ds.boxes, (byGemini) => roster.readColumns(byGemini));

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
    reply.status(201).send(await draft(dataset(req), { offline: req.body?.offline === true })),
  );
  // The same draft for browsers, which can't hold one request open as long as Gemini may need.
  app.post("/api/drafts", async (req, reply) => {
    const d = dataset(req);
    return reply.status(202).send(drafts.start(d.id, () => draft(d)));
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

  // 5. Ask TriageAgent to dispute the overcharged shipping. Only the demo's made-up orders are ever sent.
  const demoOnly = (req: FastifyRequest, what = "Disputes work") => {
    if (dataset(req).id !== demo.id) throw new HttpError(409, `${what} only with the demo seller's sample orders.`);
  };
  app.get<{ Querystring: { waitMs?: string } }>("/api/dispute", async (req) => {
    demoOnly(req);
    return disputes.view(Number(req.query.waitMs ?? 0) || 0);
  });
  app.post("/api/dispute", async (req, reply) => {
    demoOnly(req);
    return reply.status(202).send(await disputes.ask());
  });
  app.post<{ Body: { approved?: unknown; proposalHash?: unknown; approvedBy?: unknown } | null }>("/api/dispute/decision", async (req) => {
    demoOnly(req);
    return disputes.decide(req.body ?? {});
  });

  // 6. Ask Drilldown why a figure moved. Only totals of the demo's made-up orders are ever sent.
  app.get<{ Querystring: { waitMs?: string } }>("/api/explain", async (req) => {
    demoOnly(req, "Drilldown works");
    return explanations.view(Number(req.query.waitMs ?? 0) || 0);
  });
  app.post<{ Body: { question?: unknown; again?: unknown } | null }>("/api/explain", async (req, reply) => {
    demoOnly(req, "Drilldown works");
    return reply.status(202).send(await explanations.ask(req.body?.question, req.body?.again === true));
  });

  // 7. Text an AI wrote, in the seller's language. Named by where it is, so this can't be used to translate anything else.
  const aiTexts = async (req: FastifyRequest, kind: unknown, id: string): Promise<string[]> => {
    const ofDraft = (d: TicketDraft | null) => (d ? [d.title, d.problem, d.proposal, d.expected_impact, ...d.risks] : []);
    if (kind === "proposal") return ofDraft((await dataset(req).workflow.getProposal(id)).draft);
    if (kind === "ticket") return ofDraft((await dataset(req).workflow.getTicket(id)).draft);
    if (kind === "explanation") {
      demoOnly(req, "Drilldown works");
      const answer = (await explanations.view()).questions.find((q) => q.id === id)?.explanation?.result?.answer;
      return answer ? [answer] : [];
    }
    if (kind === "dispute") {
      demoOnly(req);
      const p = (await disputes.current())?.proposal;
      return p ? [p.ticket.short_description, p.ticket.description, p.why_this_team] : [];
    }
    throw new HttpError(400, "There is no such text to translate.");
  };
  app.post<{ Body: { lang?: unknown; kind?: unknown; id?: unknown } | null }>("/api/translations", async (req) => {
    const { lang, kind, id } = req.body ?? {};
    if (!isTranslationLang(lang)) throw new HttpError(400, "MarginLoop doesn't have that language yet.");
    return { items: await translations.translate((await aiTexts(req, kind, String(id ?? ""))).filter((x) => x.trim()), lang) };
  });

  // 8. The helper sellers talk or type to.
  registerHelper(app, (req) => dataset(req).engine, deps.helper ?? {});

  // Who works with MarginLoop. The check wakes the other agents, so it's separate from the quick answer.
  const agents = async () => ({
    helpers: roster.helpers(
      demo.workflow.drafterInfo.kind === "gemini" ? demo.workflow.drafterInfo.model : null,
      deps.mapper && !(deps.mapper instanceof NameMapper) ? "Gemini" : null,
    ),
    agents: [roster.triageAgent(await disputes.current()), roster.drilldown(await explanations.latest())],
  });
  app.get("/api/agents", agents);
  app.post("/api/agents/check", async () => {
    await roster.check();
    return agents();
  });

  // The same calculations for other agents, over MCP.
  registerMcp(app, engine, deps.mcp);

  if (deps.webDist && existsSync(deps.webDist)) {
    // Looks files up as they are asked for, so a rebuild doesn't leave a running server with a blank page.
    await app.register(fastifyStatic, { root: deps.webDist });
    app.setNotFoundHandler((req, reply) => {
      if (/^\/(api|assets)\//.test(req.url)) return reply.status(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }

  return app;
}
