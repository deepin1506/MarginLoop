// For quick jobs, where someone is waiting: the chat, translating and matching columns. It asks one model at a time and
// moves on at once when that one is busy, slow or over its limit. Free limits are small and counted for each model, so
// a model that just failed rests for a while, and the next question doesn't wait for it again.

import { LlmError } from "./errors";
import type { GeminiJson, JsonRequest } from "./gemini-json";

export type JsonAsker = Pick<GeminiJson, "ask">;

/** Until when each model rests, in clock time. Shared, so one job learns from another's failure. */
export type Resting = Map<string, number>;

const TOTAL_MS = 45_000;
const REST_MS = { timeout: 5 * 60_000, busy: 30_000, quota: 60_000, model: 60 * 60_000, bad_request: 60_000 } as const;
/** A model that rests longer than this is over its limit for the day. Asking it again is no use. */
const TODAY_MS = 10 * 60_000;

export class QuickGemini implements JsonAsker {
  constructor(
    /** In the order they're tried. Each one makes a single try. */
    private readonly models: { name: string; gemini: JsonAsker }[],
    private readonly perTryMs: number,
    private readonly resting: Resting = new Map(),
    private readonly now: () => number = Date.now,
  ) {}

  async ask(req: JsonRequest): Promise<{ raw: unknown; model: string }> {
    const deadline = req.deadline ?? this.now() + TOTAL_MS;
    let last: LlmError | undefined;
    for (const { name, gemini } of this.inOrder()) {
      const started = this.now();
      if (started >= deadline) break;
      try {
        const answer = await gemini.ask({ ...req, deadline: Math.min(deadline, started + this.perTryMs) });
        this.resting.delete(name);
        return answer;
      } catch (err) {
        if (!(err instanceof LlmError) || err.kind === "auth") throw err; // every model would refuse the same key
        // Being cut short by the caller's own deadline says nothing about the model. Timers can fire a little early.
        if (err.kind !== "timeout" || this.now() - started >= this.perTryMs * 0.95) this.resting.set(name, this.now() + Math.max(REST_MS[err.kind], err.retryAfterMs ?? 0));
        if (!last || err.temporary) last = err; // "busy" says more to a seller than a wrong model name
      }
    }
    throw last ?? new LlmError("quota", "The Gemini usage limit was reached.");
  }

  /** The rested ones first. The others follow, the soonest rested first, unless they're done for the day. */
  private inOrder() {
    const wait = (m: { name: string }) => Math.max(0, (this.resting.get(m.name) ?? 0) - this.now());
    return [...this.models].sort((a, b) => wait(a) - wait(b)).filter((m) => wait(m) <= TODAY_MS);
  }
}
