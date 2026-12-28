import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { COMPONENTS, DataError, DIMENSIONS, sourceOrders, type ComponentKey, type DimensionKey } from "@marginloop/core";
import { Activity, sentence, type NewEntry, type Working } from "./activity";
import type { A2AAgent } from "./agents/a2a-client";
import { Disputes, type DisputeOptions, type DisputeState } from "./agents/disputes";
import { Explanations } from "./agents/explanations";
import { Roster } from "./agents/roster";
import { registerAuth, type AuthOptions } from "./auth";
import type { Critic } from "./critic/critic";
import type { SavedDates } from "./demo";
import { DraftJobs, MAX_WAIT_MS } from "./draft-jobs";
import { FakeDrafter } from "./drafter/fake";
import type { Drafter, TicketDraft } from "./drafter/types";
import type { Engine } from "./engine";
import { Guests } from "./guests";
import { ShopMemory } from "./helper/memory";
import { HEAR_ROUTE, registerHelper, type HelperDeps } from "./helper/routes";
import type { AgentShop } from "./helper/tools";
import { complaintJob, inOrder, nameOf, planJob, questionJob } from "./jobs";
import { registerMcp, type McpHttpOptions } from "./mcp/http";
import type { Proposal, Store, Ticket } from "./store/types";
import { MemoryStore } from "./store/memory";
import { isTranslationLang, Translations, type TranslateSentences } from "./translate";
import { NameMapper, type SheetMapper } from "./upload/mapper";
import { registerUploads } from "./upload/routes";
import { Uploads, type Dataset } from "./upload/uploads";
import { HttpError } from "./http-error";
import { Workflow } from "./workflow";

export interface AppDeps {
  engine: Engine;
  store: Store;
  /** More sample shops to switch to. Each has its own store, so nothing of one shop shows up in another. */
  shops?: { id: string; engine: Engine; store: Store }[];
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
  saved?: SavedDates; // what the AI helpers say is replayed, from these dates (demo.ts)
  disputes?: Pick<DisputeOptions, "pollMs" | "giveUpMs">; // shorter waits for other agents, for tests
  logger?: boolean;
  now?: () => Date;
}

const VERDICT: Record<Ticket["status"], string> = {
  open: "The result isn't known yet.",
  trial_met: "The goal was reached.",
  trial_not_met: "The goal was not reached.",
  awaiting_settlements: "Some payments are still missing.",
};
/** Who did it, in a dispute. TriageAgent's own failures are its own. */
const DISPUTE_WHO: Record<DisputeState, NewEntry["who"]> = {
  asking: "seller", awaiting_approval: "triageagent", filing: "seller", filed: "triageagent", rejected: "seller", failed: "triageagent", unconfirmed: "triageagent",
};

/** How a finished draft reads in the log. */
function draftEntries(p: Proposal): NewEntry[] {
  const page = "plan";
  if (p.status !== "awaiting_approval") return [{ who: "marginloop", tone: "problem", text: "The plan was stopped, because it didn't pass the checks.", page }];
  if (p.drafter.kind !== "gemini") return [...(p.notice ? [{ who: "gemini", tone: "problem", text: `Gemini didn't write the plan. ${sentence(p.notice)}`, page } as const] : []), { who: "marginloop", tone: "done", text: "MarginLoop wrote the plan without AI.", page }];
  const checked = p.wordingCheck;
  return [
    { who: "gemini", tone: "done", text: "Gemini wrote the plan, and MarginLoop checked every number in it.", page },
    ...(!checked ? [] : [checked.state === "checked"
      ? ({ who: "gemini", tone: "done", text: "A second AI check read the words of the plan.", page } as const)
      : ({ who: "gemini", tone: "problem", text: "The second AI check of the plan didn't run.", page } as const)]),
  ];
}

/** A sample shop. Only its made-up orders are ever sent to the other agents, never an upload's. */
interface Shop extends Dataset {
  disputes: Disputes;
  explanations: Explanations;
  /** False where the other agents have nothing saved about this shop, in the demo without internet. */
  hasAgents: boolean;
  memory: ShopMemory;
}
const SHOP = "shop-";
/** An upload has no other agents. */
const asShop = (d: Dataset): Shop | undefined => ("disputes" in d ? (d as Shop) : undefined);

const COMPONENT_KEYS = COMPONENTS.map((c) => c.key) as string[];

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false });
  const { engine } = deps;
  const uploads = new Uploads(engine, deps.drafter, deps.mapper ?? new NameMapper(), deps.now, deps.critic);
  const drafts = new DraftJobs(undefined, (err) => app.log.error(err));
  const openShop = (id: string, engine: Engine, store: Store, by: Pick<AppDeps, "drafter" | "critic" | "triageAgent" | "drilldown" | "saved">): Shop => {
    const activity = new Activity(store, deps.now, (err) => app.log.error(err), by.saved !== undefined);
    const agentOptions = { ...deps.disputes, now: deps.now, onError: (err: unknown) => app.log.error(err) };
    const disputes = new Disputes(engine, store, by.triageAgent, {
      ...agentOptions,
      onEvent: (e) => void activity.add({ who: DISPUTE_WHO[e.state], tone: e.state === "failed" || e.state === "unconfirmed" ? "problem" : "done", text: e.text, page: "verify" }),
    });
    const explanations = new Explanations(engine, store, by.drilldown, {
      ...agentOptions,
      onEvent: (question, x) =>
        void activity.add(
          x.state === "asking"
            ? { who: "seller", tone: "done", text: `You asked Drilldown: “${question}”`, page: "analyze" }
            : x.state === "done"
              ? { who: "drilldown", tone: "done", text: `Drilldown answered: “${question}”`, page: "analyze" }
              : { who: "drilldown", tone: "problem", text: `Drilldown couldn't answer. ${sentence(x.error ?? "Something went wrong.")}`, page: "analyze" },
        ),
    });
    const workflow = new Workflow(engine, store, by.drafter, deps.now, by.critic);
    return { id, engine, workflow, told: [], notes: [], files: [], activity, disputes, explanations, hasAgents: !deps.saved || by.saved !== undefined, memory: new ShopMemory(store, deps.now) };
  };
  // What the AI helpers said was saved for the first shop only, so without internet the others do without them.
  const helpers = deps.saved ? { drafter: new FakeDrafter() } : deps;
  const openShops = (storeFor: (own: Store) => Store) =>
    new Map([openShop("demo", engine, storeFor(deps.store), deps), ...(deps.shops ?? []).map((x) => openShop(`${SHOP}${x.id}`, x.engine, storeFor(x.store), helpers))].map((x) => [x.id, x]));
  const shops = openShops((own) => own);
  const demo = shops.get("demo")!;
  const guests = new Guests(() => openShops(() => new MemoryStore()), deps.now);
  const { activity } = demo; // also holds what belongs to no shop, such as signing in
  const roster = new Roster({ triageagent: deps.triageAgent, drilldown: deps.drilldown }, deps.critic, deps.now);
  const translations = new Translations(deps.translate, (err) => app.log.error(err));
  const draft = async (d: Dataset, opts?: { offline?: boolean }) => {
    let p: Proposal;
    const over = d.workflow.drafterInfo.kind === "gemini" && !opts?.offline ? d.activity.begin({ who: "gemini", text: "Gemini is writing the plan.", page: "plan" }) : undefined;
    try {
      p = await d.workflow.createProposal(opts);
    } catch (err) {
      // "There's no plan to write" is an answer, not a failure.
      if (!(err instanceof HttpError) || err.status >= 500) void d.activity.add({ who: "gemini", tone: "problem", text: `Gemini didn't write the plan. ${err instanceof HttpError ? sentence(err.message) : "Something went wrong."}`, page: "plan" });
      throw err;
    } finally {
      over?.();
    }
    roster.drafted(p);
    // The quick version that fills the wait for Gemini isn't news.
    if (!(opts?.offline && d.workflow.drafterInfo.kind === "gemini")) for (const e of draftEntries(p)) void d.activity.add(e);
    return p;
  };

  /** The sample shops of whoever is asking. A guest has a copy that nobody else sees. */
  const shopsOf = (req: FastifyRequest): Map<string, Shop> => {
    const guest = guestOf(req);
    return guest ? guests.room(guest) : shops;
  };
  /** The demo seller, or the upload named in the request. In a header, so the ID stays out of URLs and logs. */
  const dataset = (req: FastifyRequest): Dataset => {
    const id = req.headers["x-dataset-id"];
    const shops = shopsOf(req);
    if (id === undefined) return shops.get("demo")!;
    const found = typeof id === "string" ? (shops.get(id) ?? uploads.get(id)) : undefined;
    if (!found) throw new HttpError(410, "That upload is no longer available. Upload your sheets again.");
    return found;
  };

  /** The sample shop in the request, or undefined for an upload. */
  const shopOf = (req: FastifyRequest): Shop | undefined => asShop(dataset(req));
  const sampleOnly = (req: FastifyRequest, what = "Disputes work"): Shop => {
    const shop = shopOf(req);
    if (!shop) throw new HttpError(409, `${what} only with the demo seller's sample orders.`);
    return shop;
  };

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err instanceof DataError) return reply.status(422).send({ error: err.message, details: err.issues });
    if ((err as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE") {
      return reply.status(413).send({ error: req.routeOptions.url === HEAR_ROUTE ? "That recording is too long. Ask in a few words." : "That file is over 5 MB. Export one month at a time." });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) {
      app.log.error(err);
      void activity.add({ who: "marginloop", tone: "problem", text: "Something went wrong inside MarginLoop." });
    }
    return reply.status(status).send({ error: status >= 500 ? "Internal error" : (err as Error).message });
  });

  // Must come before the routes: every /api route after this needs a signed-in visitor.
  const { guestOf } = registerAuth(app, {
    ...deps.auth,
    onTry: (ok) => void activity.add(ok ? { who: "seller", tone: "note", text: "Someone signed in with the passcode." } : { who: "seller", tone: "problem", text: "Someone tried a wrong passcode." }),
  });
  app.addHook("preHandler", async (req) => {
    const guest = guestOf(req);
    if (guest) guests.spend(guest, req.method, req.routeOptions.url ?? "", req.body);
  });

  app.get("/api/health", async (req) => ({
    ok: true,
    store: deps.store.kind,
    // Who writes the plans of this shop. Works for anyone who asks, so a health check never fails over a missing upload.
    drafter: (shopsOf(req).get(String(req.headers["x-dataset-id"])) ?? demo).workflow.drafterInfo,
    seller: engine.ds.seller.name,
    voice: deps.helper?.transcribe !== undefined,
    naturalVoice: deps.helper?.say !== undefined,
    saved: deps.saved,
  }));

  app.get("/api/dataset", async (req) => {
    const d = dataset(req);
    return { kind: asShop(d) ? "demo" : "upload", told: d.told, notes: d.notes, files: d.files };
  });
  // The sample shops to choose from, the first one first.
  app.get("/api/shops", async () => ({
    shops: [...shops.values()].map(({ id, engine: { ds, analysis } }) => ({
      id, name: ds.seller.name, city: ds.seller.city, product: ds.sku.title,
      change: analysis.current.profitPerOrder - analysis.baseline.profitPerOrder,
    })),
  }));
  registerUploads(app, uploads, engine.ds.boxes, (byGemini) => roster.readColumns(byGemini), (d) => void d.activity.add({ who: "seller", tone: "done", text: "You added your own sheets.", page: "analyze" }));

  // 1. Analyze the margin drop.
  app.get("/api/analysis", async (req) => dataset(req).engine.analysis);
  app.get("/api/checks", async (req) => dataset(req).engine.checks);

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
  // Every guest has a shop called "demo", so a draft belongs to the visitor as well.
  const draftsOf = (req: FastifyRequest) => `${guestOf(req) ?? ""}/${dataset(req).id}`;
  // The same draft for browsers, which can't hold one request open as long as Gemini may need.
  app.post("/api/drafts", async (req, reply) => {
    const d = dataset(req);
    return reply.status(202).send(drafts.start(draftsOf(req), () => draft(d)));
  });
  app.get<{ Params: { id: string }; Querystring: { waitMs?: string } }>("/api/drafts/:id", async (req) =>
    drafts.wait(draftsOf(req), req.params.id, Number(req.query.waitMs ?? MAX_WAIT_MS) || 0),
  );
  app.get<{ Params: { id: string } }>("/api/proposals/:id", async (req) => dataset(req).workflow.getProposal(req.params.id));
  app.post<{ Params: { id: string }; Body: { draftHash?: string; approvedBy?: string } }>(
    "/api/proposals/:id/approve",
    async (req, reply) => {
      const d = dataset(req);
      const res = await d.workflow.approve(req.params.id, req.body ?? {}).catch((err: unknown) => {
        if (err instanceof HttpError) void d.activity.add({ who: "marginloop", tone: "problem", text: `The plan wasn't saved. ${sentence(err.message)}`, page: "plan" });
        throw err;
      });
      if (res.created) void d.activity.add({ who: "seller", tone: "done", text: `${res.ticket.approvedBy} said yes to the plan. It was saved as ${res.ticket.ticketId}.`, page: "plan" });
      return reply.status(res.created ? 201 : 200).send(res);
    },
  );
  app.post<{ Params: { id: string }; Body: { reason?: string } }>("/api/proposals/:id/reject", async (req) => {
    const d = dataset(req);
    const p = await d.workflow.reject(req.params.id, req.body?.reason);
    void d.activity.add({ who: "seller", tone: "done", text: "You said no to the plan. Nothing was started.", page: "plan" });
    return p;
  });

  app.get("/api/tickets", async (req) => ({ tickets: await dataset(req).workflow.listTickets() }));
  app.get<{ Params: { id: string } }>("/api/tickets/:id", async (req) => dataset(req).workflow.getTicket(req.params.id));

  // 4. Verify the trial against the later settlement.
  app.post<{ Params: { id: string } }>("/api/tickets/:id/verify", async (req) => {
    const d = dataset(req);
    // An upload has no later sheet yet, and must never be checked against the demo's trial.
    if (!asShop(d)) throw new HttpError(409, "Verify isn't available for uploaded sheets yet.");
    const before = await d.workflow.getTicket(req.params.id);
    const res = await d.workflow.verifyTicket(req.params.id);
    // Opening the result screen checks again. Only a new answer is news.
    if (before.verification?.verdict !== res.verification.verdict) void d.activity.add({ who: "marginloop", tone: "done", text: `MarginLoop checked the payments. ${VERDICT[res.ticket.status]}`, page: "verify" });
    return res;
  });

  // 5. Ask TriageAgent to dispute the overcharged shipping. Only the demo's made-up orders are ever sent.
  app.get<{ Querystring: { waitMs?: string } }>("/api/dispute", async (req) => {
    const { disputes } = sampleOnly(req);
    return disputes.view(Number(req.query.waitMs ?? 0) || 0);
  });
  app.post("/api/dispute", async (req, reply) => {
    const { disputes } = sampleOnly(req);
    return reply.status(202).send(await disputes.ask());
  });
  app.post<{ Body: { approved?: unknown; proposalHash?: unknown; approvedBy?: unknown } | null }>("/api/dispute/decision", async (req) => {
    const { disputes } = sampleOnly(req);
    return disputes.decide(req.body ?? {});
  });

  // 6. Ask Drilldown why a figure moved. Only totals of the demo's made-up orders are ever sent.
  app.get<{ Querystring: { waitMs?: string } }>("/api/explain", async (req) => {
    const { explanations } = sampleOnly(req, "Drilldown works");
    return explanations.view(Number(req.query.waitMs ?? 0) || 0);
  });
  app.post<{ Body: { question?: unknown; again?: unknown } | null }>("/api/explain", async (req, reply) => {
    const { explanations } = sampleOnly(req, "Drilldown works");
    return reply.status(202).send(await explanations.ask(req.body?.question, req.body?.again === true));
  });

  // 7. Text an AI wrote, in the seller's language. Named by where it is, so this can't be used to translate anything else.
  const aiTexts = async (req: FastifyRequest, kind: unknown, id: string): Promise<string[]> => {
    const ofDraft = (d: TicketDraft | null) => (d ? [d.title, d.problem, d.proposal, d.expected_impact, ...d.risks] : []);
    if (kind === "proposal") return ofDraft((await dataset(req).workflow.getProposal(id)).draft);
    if (kind === "ticket") return ofDraft((await dataset(req).workflow.getTicket(id)).draft);
    if (kind === "explanation") {
      const { explanations } = sampleOnly(req, "Drilldown works");
      const answer = (await explanations.view()).questions.find((q) => q.id === id)?.explanation?.result?.answer;
      return answer ? [answer] : [];
    }
    if (kind === "dispute") {
      const { disputes } = sampleOnly(req);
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
  // What is remembered about an upload is kept beside it, and is gone when it is.
  const uploadMemory = new WeakMap<Dataset, ShopMemory>();
  const memoryOf = (d: Dataset): ShopMemory => {
    const known = asShop(d)?.memory ?? uploadMemory.get(d);
    if (known) return known;
    const made = new ShopMemory(new MemoryStore(), deps.now);
    uploadMemory.set(d, made);
    return made;
  };
  const readable = async (d: Dataset): Promise<AgentShop> => {
    const shop = asShop(d);
    const ticket = (await d.workflow.listTickets())[0] ?? null;
    if (!shop) return { engine: d.engine, isUpload: true, ticket, complaint: null, drilldown: [] };
    const explain = await shop.explanations.view();
    const complaint = ticket ? await shop.disputes.view() : null; // it comes from the test's payments, which open after the yes
    return {
      engine: d.engine,
      isUpload: false,
      ticket,
      complaint: complaint && { state: complaint.dispute?.state ?? "not asked", overcharged: complaint.request?.total_overcharged ?? 0, orders: complaint.request?.orders.length ?? 0 },
      drilldown: explain.connected ? explain.questions.map((q) => q.id) : [],
    };
  };
  registerHelper(app, (req) => dataset(req).engine, (req) => ({ shop: () => readable(dataset(req)), memory: memoryOf(dataset(req)) }), deps.helper ?? {}, {
    notHeard: (req, why) => void dataset(req).activity.add({ who: "gemini", tone: "problem", text: why }),
    advised: (req) => void dataset(req).activity.add({ who: "gemini", tone: "done", text: "Gemini gave advice in the chat, and MarginLoop put in your numbers." }),
    answered: (req, steps) => void dataset(req).activity.add({ who: "gemini", tone: "done", text: steps ? "Gemini looked things up and answered you in the chat. MarginLoop put in your numbers." : "Gemini answered you in the chat." }),
    silent: (req) => void dataset(req).activity.add({ who: "gemini", tone: "problem", text: "Gemini didn't answer a question in the chat. It's busy or over its free limit." }),
    heard: (req) => void dataset(req).activity.add({ who: "seller", tone: "note", text: "You asked the helper something by voice." }),
    thinking: (req) => dataset(req).activity.begin({ who: "gemini", text: "Gemini is thinking about your question." }),
  });

  // 9. What happened, when, and who did it.
  // The page asks every few seconds, so it names the newest line it has. Without a newer one, only what's running is sent.
  const working = (d: Dataset): Working[] => {
    const shop = asShop(d);
    if (!shop) return d.activity.working();
    const { disputes, explanations } = shop;
    const since = (at: string) => Math.max(0, (deps.now?.() ?? new Date()).getTime() - Date.parse(at));
    const dispute = disputes.working();
    return [
      ...d.activity.working(),
      ...(dispute ? [{ id: "dispute", who: "triageagent" as const, text: dispute.state === "filing" ? "TriageAgent is filing your complaint." : "TriageAgent is writing your complaint.", elapsedMs: since(dispute.since), page: "verify" as const }] : []),
      ...explanations.working().map((x) => ({ id: x.explanationId, who: "drilldown" as const, text: "Drilldown is looking into your numbers.", elapsedMs: since(x.startedAt), page: "analyze" as const, steps: x.steps.map((s) => s.text) })),
    ];
  };
  app.get<{ Querystring: { after?: string; have?: string } }>("/api/activity", { logLevel: "warn" }, async (req) => {
    const d = dataset(req);
    const entries = await d.activity.list();
    const running = working(d);
    const shop = asShop(d);
    const now = (deps.now?.() ?? new Date()).toISOString();
    const plan = planJob(entries, running, now, shop !== undefined);
    const [complaint, asked] = shop ? await Promise.all([shop.disputes.latest(), shop.explanations.asked()]) : [null, []];
    const board = {
      jobs: inOrder([...(plan ? [plan] : []), ...(complaint ? [complaintJob(complaint)] : []), ...asked.map((x) => questionJob(x.question, x.explanation))]),
      team: !shop ? [] : shop.hasAgents ? roster.team() : roster.team().map(({ id }) => ({ id, state: "off" as const })),
    };
    const name = nameOf(board);
    return { entries: req.query.after && entries[0]?.id === req.query.after ? null : entries, working: running, now, board: req.query.have === name ? null : { name, ...board } };
  });

  // Who works with MarginLoop. The check wakes the other agents, so it's separate from the quick answer.
  const agents = async ({ disputes, explanations }: Shop) => ({
    helpers: roster.helpers(
      demo.workflow.drafterInfo.kind === "gemini" ? demo.workflow.drafterInfo.model : null,
      deps.mapper && !(deps.mapper instanceof NameMapper) ? "Gemini" : null,
    ),
    agents: [roster.triageAgent(await disputes.current()), roster.drilldown(await explanations.latest())],
  });
  app.get("/api/agents", async (req) => agents(shopOf(req) ?? shopsOf(req).get("demo")!));
  app.post("/api/agents/check", async (req) => {
    await roster.check();
    return agents(shopOf(req) ?? shopsOf(req).get("demo")!);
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
