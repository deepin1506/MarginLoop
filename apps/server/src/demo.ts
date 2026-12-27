// The demo that works without internet (npm run demo).
//
// Every number is still calculated here and now. Only what the AI helpers said is replayed: real answers about the
// sample shop, saved with their dates in demo/saved-answers.json. They go through the same checks as new ones, so a
// saved answer that no longer fits the figures is stopped. The web app marks each of them as saved.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { A2AAgent, AgentError, type AgentReply, type CardSummary } from "./agents/a2a-client";
import { SPLIT_NAMES } from "./agents/explain";
import type { AppDeps } from "./app";
import type { Critic, WordingCheck } from "./critic/critic";
import type { Drafter } from "./drafter/types";
import type { TranslateSentences } from "./translate";

interface SavedAnswers {
  plan: { savedAt: string; model: string; draft: unknown; wordingCheck: WordingCheck & { state: "checked" } };
  triageagent: { savedAt: string; proposal: { proposal_hash: string } & Record<string, unknown>; filed: { number: string; team: string; assigned: boolean } };
  drilldown: { savedAt: string; answers: { request_id: string; answer: string; written_by: "gemini" | "rules"; model: string | null; look_at: string | null }[] };
  translations: Record<string, Record<string, string>>;
}

/** When each helper really said it. */
export interface SavedDates {
  plan: string;
  triageagent: string;
  drilldown: string;
}

/** Stands where another agent would, without a connection. */
abstract class SavedAgent extends A2AAgent {
  override readonly saved = true;
  private readonly tasks = new Map<string, AgentReply>();

  constructor(name: string) {
    super({ name, url: "http://localhost", key: "none", fetch: () => Promise.reject(new Error("the demo never connects")) });
  }

  protected abstract answer(data: unknown, before: AgentReply | undefined): Pick<AgentReply, "state" | "data">;

  override check(): Promise<CardSummary> {
    return Promise.reject(new AgentError("unreachable", "This demo works without internet, so it isn't connected."));
  }
  override async wake() {}
  override async send(data: unknown, to?: { taskId: string; contextId: string }): Promise<AgentReply> {
    const reply = { taskId: to?.taskId ?? randomUUID(), contextId: to?.contextId ?? randomUUID(), said: "", ...this.answer(data, to && this.tasks.get(to.taskId)) };
    this.tasks.set(reply.taskId, reply);
    return reply;
  }
  override async task(taskId: string): Promise<AgentReply> {
    const known = this.tasks.get(taskId);
    if (!known) throw new AgentError("lost", `${this.name} restarted and no longer has this job.`);
    return known;
  }
}

class SavedTriageAgent extends SavedAgent {
  constructor(private readonly s: SavedAnswers["triageagent"]) {
    super("TriageAgent");
  }
  protected answer(data: unknown): Pick<AgentReply, "state" | "data"> {
    const d = data as { kind?: string; approved?: boolean; proposal_hash?: string };
    if (d.kind !== "decision") return { state: "input", data: [this.s.proposal] };
    if (!d.approved) return { state: "canceled", data: [] };
    return { state: "completed", data: [{ kind: "filed_ticket", practice: true, proposal_hash: d.proposal_hash, ...this.s.filed }] };
  }
}

class SavedDrilldown extends SavedAgent {
  constructor(private readonly s: SavedAnswers["drilldown"]) {
    super("Drilldown");
  }
  protected answer(data: unknown): Pick<AgentReply, "state" | "data"> {
    const id = (data as { request_id?: string }).request_id;
    const x = this.s.answers.find((a) => a.request_id === id);
    if (!x) throw new AgentError("answer", "There is no saved answer to this question. Drilldown needs the internet for it.");
    const split = SPLIT_NAMES[x.look_at as keyof typeof SPLIT_NAMES] ?? null;
    return { state: "completed", data: [{ kind: "explanation", request_id: id, answer: x.answer, written_by: x.written_by, model: x.model, plain_answer: x.answer, best_split: split }] };
  }
}

export type DemoDeps = Pick<AppDeps, "drafter" | "critic" | "triageAgent" | "drilldown" | "translate" | "saved">;

export function demoDeps(file: string): DemoDeps {
  const s = JSON.parse(readFileSync(file, "utf8")) as SavedAnswers;
  const drafter: Drafter = {
    kind: "gemini",
    model: s.plan.model,
    draft: async () => ({ raw: structuredClone(s.plan.draft), drafter: { kind: "gemini", model: s.plan.model } }),
  };
  const critic: Critic = { model: s.plan.wordingCheck.model, check: async () => structuredClone(s.plan.wordingCheck) };
  const translate: TranslateSentences = async (sentences, _language, code) => sentences.map((x) => s.translations[code ?? ""]?.[x] ?? "");
  return {
    drafter,
    critic,
    triageAgent: new SavedTriageAgent(s.triageagent),
    drilldown: new SavedDrilldown(s.drilldown),
    translate,
    saved: { plan: s.plan.savedAt, triageagent: s.triageagent.savedAt, drilldown: s.drilldown.savedAt },
  };
}
