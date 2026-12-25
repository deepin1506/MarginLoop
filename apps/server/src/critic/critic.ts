// The second AI check. Gemini Decision 2 answers yes/no questions about a draft's wording with a probability,
// and code decides what each probability means. It never sees or changes a calculation, and never approves.

import { z } from "zod";
import type { EvidencePack, TicketDraft } from "../drafter/types";
import { LlmError, toLlmError } from "../llm/errors";
import { withRetries, type RetryClock, type TryLog } from "../llm/retry";
import { WORDING_QUESTIONS, type WordingKey } from "./questions";

/** At or above STOP the draft goes back to Gemini. At or above LOOK the seller is asked to read that part closely. */
export const STOP_AT = 0.7;
export const LOOK_AT = 0.4;
const PER_TRY_MS = 8_000;
const TOTAL_MS = 20_000;
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";

export interface WordingFinding {
  key: WordingKey;
  verdict: "ok" | "look" | "stop";
  /** What was checked when it's ok, otherwise what's wrong. */
  text: string;
  /** How likely the problem is, from 0 to 1. */
  probability: number;
}
export type WordingCheck =
  | { state: "checked"; model: string; findings: WordingFinding[] }
  | { state: "unavailable"; why: string };

export interface Critic {
  readonly model: string;
  /** Never throws: a draft that passed the number checks can still be read without this one. */
  check(draft: TicketDraft, evidence: EvidencePack): Promise<WordingCheck>;
}

export const verdictFor = (p: number): WordingFinding["verdict"] => (p >= STOP_AT ? "stop" : p >= LOOK_AT ? "look" : "ok");

/** Only what the questions need. No seller name and no order IDs. */
export function criticInput(d: TicketDraft, e: EvidencePack): string {
  const facts = e.allowedFigures.map((f) => `- ${f.label}: ${f.unit === "inr" ? `₹${f.value}` : f.unit === "percent" ? `${f.value}%` : f.value}`);
  const f = e.forecast;
  return [
    "FACTS (computed by the application, always right):",
    ...facts,
    `- Cost parts that lowered profit per order most: ${e.drivers.map((x) => x.label.toLowerCase()).join(", ") || "none"}`,
    "",
    `TRIAL: move eligible single-unit orders from the ${f.fromBox} box to the smaller ${f.toBox} box, because a smaller parcel can be billed at a lower weight slab. Orders with more than one unit stay in ${f.fromBox}.`,
    `SUCCESS TARGET: ${e.target.description}`,
    ...f.assumptions.map((a) => `ASSUMPTION: ${a}`),
    "",
    "DRAFT (written by another AI, to be checked):",
    `Title: ${d.title}`,
    `Problem: ${d.problem}`,
    `Proposal: ${d.proposal}`,
    `Expected impact: ${d.expected_impact}`,
    ...d.risks.map((r) => `Risk: ${r}`),
  ].join("\n");
}

const Answers = z.object({ answers: z.record(z.string(), z.object({ noul: z.number().min(0).max(1) })) });

export interface CriticOptions {
  fetch?: typeof fetch;
  clock?: RetryClock;
  log?: (entry: TryLog) => void;
  timeoutMs?: number;
}

export class GeminiCritic implements Critic {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly opts: CriticOptions = {},
  ) {}

  async check(draft: TicketDraft, evidence: EvidencePack): Promise<WordingCheck> {
    try {
      const p = await this.probabilities(criticInput(draft, evidence));
      return {
        state: "checked",
        model: this.model,
        findings: WORDING_QUESTIONS.map((q) => {
          const verdict = verdictFor(p[q.key]);
          return { key: q.key, verdict, text: verdict === "ok" ? q.passed : q.problem, probability: p[q.key] };
        }),
      };
    } catch (err) {
      const e = toLlmError(err, this.model);
      // The shared message for an unknown model names the drafting settings, not this one.
      return { state: "unavailable", why: e.kind === "model" ? `Gemini has no model called "${this.model}" for this key. Check GEMINI_CRITIC_MODEL.` : e.message };
    }
  }

  /** Asks every question in one request. Throws when any answer is missing, so a gap never counts as a pass. */
  async probabilities(input: string): Promise<Record<WordingKey, number>> {
    const body = JSON.stringify({
      model: this.model,
      input,
      questions: Object.fromEntries(
        WORDING_QUESTIONS.map((q) => [
          q.key,
          // "noul" is the API's name for a yes/no question.
          { type: "noul", instructions: q.instructions, criteria: { true_description: q.yes, false_description: q.no } },
        ]),
      ),
    });
    const clock = this.opts.clock;
    const res = await withRetries(
      async (signal) => {
        const r = await (this.opts.fetch ?? fetch)(ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
          body,
          signal,
        });
        const text = await r.text();
        if (!r.ok) throw Object.assign(new Error(text.slice(0, 2_000)), { status: r.status });
        return text;
      },
      { models: [this.model], perTryMs: this.opts.timeoutMs ?? PER_TRY_MS, deadline: (clock?.now() ?? Date.now()) + TOTAL_MS, clock, log: this.opts.log },
    );
    let json: unknown;
    try {
      json = JSON.parse(res);
    } catch {
      json = undefined;
    }
    const parsed = Answers.safeParse(json);
    const missing = !parsed.success || WORDING_QUESTIONS.some((q) => parsed.data.answers[q.key] === undefined);
    if (missing) throw new LlmError("bad_request", "Gemini didn't answer every question.");
    return Object.fromEntries(WORDING_QUESTIONS.map((q) => [q.key, parsed.data.answers[q.key]!.noul])) as Record<WordingKey, number>;
  }
}
