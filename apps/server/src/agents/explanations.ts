// The questions the seller can ask Drilldown, and where each one stands.
//
// Asking changes nothing anywhere, so this is simpler than a dispute: if anything gets lost, ask again.
// A finished answer is saved under the figures it is about, so a refresh or restart brings it back, and
// new figures never show an old answer.

import { setTimeout as sleep } from "node:timers/promises";
import { MAX_WAIT_MS } from "../draft-jobs";
import type { Engine } from "../engine";
import { HttpError } from "../http-error";
import type { Store } from "../store/types";
import { AgentError, type A2AAgent, type AgentReply, stepsTold } from "./a2a-client";
import { checkAnswer, explainRequest, questions, type CheckedAnswer, type ExplainRequest, type Question, type QuestionId } from "./explain";

export interface Explanation {
  explanationId: string;
  question: QuestionId;
  state: "asking" | "done" | "failed";
  startedAt: string;
  updatedAt: string;
  /** What really happened, oldest first. */
  steps: { at: string; text: string }[];
  result?: CheckedAnswer;
  error?: string;
  /** Where the seller can see this question in Drilldown, with its charts. */
  link?: string;
}

export interface ExplanationsView {
  connected: boolean;
  questions: (Question & { explanation: Explanation | null })[];
}

export interface ExplainOptions {
  now?: () => Date;
  pollMs?: number;
  giveUpMs?: number;
  onError?: (err: unknown) => void;
  /** Told when a question is asked, and again when it's answered or fails. */
  onEvent?: (question: string, x: Explanation) => void;
}

/** Drilldown's progress, in our own words. Anything else it says while working is ignored. */
const PROGRESS: Record<string, string> = {
  comparing: "Drilldown is comparing the splits.",
  writing: "Gemini is writing the answer for Drilldown.",
  checking: "Drilldown is checking every number.",
};
const CONTACTING = "Contacting Drilldown.";
const OPENING = "Opening Drilldown's saved answer.";
const REWRITE = "Drilldown sent it back to Gemini for a second try.";
const CHECKING = "MarginLoop is checking every number against its own.";

/** Which step a line is, for the Activity screen (jobs.ts). */
export const EXPLAIN_STEP = {
  contacting: /^(Contacting|Opening) Drilldown|^MarginLoop added up/,
  opening: /^Opening Drilldown/,
  comparing: /^Drilldown is comparing/,
  writing: /^Gemini is writing|second try\.$/,
  rewrite: /second try\.$/,
  checking: /^Drilldown is checking/,
  own: /^MarginLoop is checking/,
};

export class Explanations {
  private readonly requests: Map<QuestionId, { question: Question; request: ExplainRequest }>;
  /** What is stored, plus the steps of running jobs. There is only ever one server (see the README). */
  private readonly known = new Map<QuestionId, Explanation | null>();
  private readonly jobs = new Map<QuestionId, Promise<void>>();
  private readonly now: () => Date;

  constructor(
    private readonly engine: Engine,
    private readonly store: Store,
    private readonly agent: A2AAgent | undefined,
    private readonly opts: ExplainOptions = {},
  ) {
    this.now = opts.now ?? (() => new Date());
    this.requests = new Map(questions(engine).map((question) => [question.id, { question, request: explainRequest(engine, question) }]));
  }

  async view(waitMs = 0): Promise<ExplanationsView> {
    await Promise.all([...this.requests.keys()].map((id) => this.find(id)));
    // Stopped halfway, by a restart: ask again. Nothing was changed by the first time.
    for (const [id, x] of this.known) if (x?.state === "asking" && !this.jobs.has(id) && this.agent) this.start(id);
    if (waitMs > 0 && this.jobs.size) {
      const stop = new AbortController();
      await Promise.race([...this.jobs.values(), sleep(Math.min(waitMs, MAX_WAIT_MS), undefined, { signal: stop.signal }).catch(() => {})]);
      stop.abort();
    }
    return { connected: this.agent !== undefined, questions: [...this.requests].map(([id, r]) => ({ ...r.question, explanation: this.known.get(id) ?? null })) };
  }

  /** `again` asks for a new answer when there already is one. */
  async ask(id: unknown, again = false): Promise<ExplanationsView> {
    const asked = this.requests.get(id as QuestionId)?.question.id;
    if (!asked) throw new HttpError(400, "That isn't one of the questions Drilldown can answer.");
    if (!this.agent) throw new HttpError(409, "Drilldown isn't connected to MarginLoop yet.");
    const before = await this.find(asked);
    if (!this.jobs.has(asked) && (again || before?.state !== "done")) this.start(asked);
    return this.view();
  }

  /** The newest answer or question, for the Agents screen. */
  async latest(): Promise<{ question: string; explanation: Explanation } | null> {
    const all = (await this.view()).questions.flatMap((q) => (q.explanation ? [{ question: q.text, explanation: q.explanation }] : []));
    return all.sort((a, b) => b.explanation.updatedAt.localeCompare(a.explanation.updatedAt))[0] ?? null;
  }

  /** Each question that was asked, for the Activity screen. Read from the store once. */
  async asked(): Promise<{ question: string; explanation: Explanation }[]> {
    await Promise.all([...this.requests.keys()].map((id) => this.find(id)));
    return [...this.requests].flatMap(([id, r]) => (this.known.get(id) ? [{ question: r.question.text, explanation: this.known.get(id)! }] : []));
  }

  /** What Drilldown is doing right now, without a look in the store. */
  working(): Explanation[] {
    return [...this.jobs.keys()].flatMap((id) => this.known.get(id) ?? []).filter((x) => x.state === "asking");
  }

  private explanationId(id: QuestionId): string {
    return `EX-${id}-${this.requests.get(id)!.request.request_id.slice(4)}`;
  }

  private async find(id: QuestionId): Promise<Explanation | null> {
    if (!this.known.has(id)) {
      const stored = await this.store.getExplanation(this.explanationId(id));
      if (!this.known.has(id)) this.known.set(id, stored); // a job may have started meanwhile
    }
    return this.known.get(id) ?? null;
  }

  private start(id: QuestionId) {
    const at = this.now().toISOString();
    const x: Explanation = { explanationId: this.explanationId(id), question: id, state: "asking", startedAt: at, updatedAt: at, steps: [] };
    this.known.set(id, x);
    this.opts.onEvent?.(this.requests.get(id)!.question.text, x);
    const job = this.run(x)
      .catch((err: unknown) => this.opts.onError?.(err))
      .finally(() => this.jobs.delete(id));
    this.jobs.set(id, job);
  }

  private step(x: Explanation, text: string) {
    x.updatedAt = this.now().toISOString();
    if (x.steps.at(-1)?.text !== text) x.steps.push({ at: x.updatedAt, text });
  }

  private async run(x: Explanation) {
    const { request } = this.requests.get(x.question)!;
    const orders = this.engine.base.settledOrders + this.engine.cur.settledOrders;
    const started = Date.now();
    const giveUpMs = this.opts.giveUpMs ?? 120_000;
    if (!this.agent!.saved) this.step(x, `MarginLoop added up ${orders} settled orders. Only the totals go to Drilldown.`);
    try {
      await this.store.putExplanation(x);
      this.step(x, this.agent!.saved ? OPENING : CONTACTING);
      let reply: AgentReply;
      try {
        reply = await this.once(x, request);
      } catch (err) {
        // It heard the question and then forgot it or went away, so it probably restarted. Asking twice does no harm.
        const heard = x.steps.at(-1)?.text !== CONTACTING;
        const gone = err instanceof AgentError && (err.kind === "lost" || (err.kind === "unreachable" && heard && Date.now() - started < giveUpMs));
        if (!gone) throw err;
        this.step(x, "Drilldown went away before it finished, so MarginLoop is asking again.");
        reply = await this.once(x, request);
      }
      if (reply.state !== "completed") throw new AgentError("answer", "Drilldown couldn't explain these figures.");
      this.step(x, CHECKING);
      const checked = checkAnswer(reply.data, request);
      if (!checked.ok) throw new AgentError("answer", `Drilldown's answer was stopped: ${checked.why}.`);
      x.result = checked.value;
      x.state = "done";
      this.step(x, checked.value.putAside ? "Gemini's wording didn't pass, so you see the version built from the numbers." : "Every number matches.");
    } catch (err) {
      if (!(err instanceof AgentError)) this.opts.onError?.(err);
      x.state = "failed";
      x.error = err instanceof AgentError ? err.message : "Something went wrong while talking to Drilldown.";
      this.step(x, "It stopped here.");
    }
    await this.store.putExplanation(x);
    this.opts.onEvent?.(this.requests.get(x.question)!.question.text, x);
  }

  private async once(x: Explanation, request: ExplainRequest): Promise<AgentReply> {
    await this.agent!.wake();
    let wrote = false;
    let last: unknown;
    const sent = x.steps.length;
    const asked = this.now().toISOString();
    const words = (step: string) => {
      const text = step === "writing" && wrote ? REWRITE : PROGRESS[step]!;
      wrote ||= step === "writing";
      return text;
    };
    return this.agent!.follow(await this.agent!.send(request), {
      pollMs: this.opts.pollMs ?? 700,
      giveUpMs: this.opts.giveUpMs ?? 120_000,
      onReply: (r) => {
        x.link ??= this.agent!.ownLink(r.data.map((d) => (d as { view_url?: unknown } | null)?.view_url).find((u) => typeof u === "string"));
        const told = stepsTold(r.data, Object.keys(PROGRESS), asked, this.now().toISOString());
        if (told?.length) {
          wrote = false;
          x.steps = [...x.steps.slice(0, sent), ...told.map((s) => ({ at: s.at, text: words(s.step) }))];
          x.updatedAt = this.now().toISOString();
          return;
        }
        const step = r.state === "working" ? r.data.map((d) => (d as { step?: unknown } | null)?.step).find((s) => typeof s === "string" && Object.hasOwn(PROGRESS, s)) : undefined;
        if (!step || step === last) return;
        this.step(x, words(step as string));
        last = step;
      },
    });
  }
}

