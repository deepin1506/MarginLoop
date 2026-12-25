// The only retry layer for Gemini calls. The SDK's own retries stay off: they drop the status code we sort errors by.

import { setTimeout as delay } from "node:timers/promises";
import { LlmError, toLlmError, type LlmErrorKind } from "./errors";

export const MAX_TRIES = 3;
export const PER_TRY_MS = 20_000;
export const TOTAL_MS = 45_000;
/** Tickets get longer: the seller already has the offline draft to read, and Gemini 4 can queue for about a minute. */
export const TICKET_PER_TRY_MS = 90_000;
export const TICKET_TOTAL_MS = 180_000;
/** Tickets also get more tries. On 25 Dec 2026, one used up 3 tries on a busy Gemini with 80 seconds still to go. */
export const TICKET_MAX_TRIES = 6;
export const MAX_SERVER_WAIT_MS = 10_000;

/** One line per try. Never holds the key, the prompt or the answer. */
export interface TryLog {
  model: string;
  attempt: number;
  ms: number;
  outcome: "ok" | LlmErrorKind;
  status?: number;
  waitMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** Replaced in tests so they don't really wait. */
export interface RetryClock {
  now(): number;
  sleep(ms: number): Promise<unknown>;
  random(): number;
}
const realClock: RetryClock = { now: Date.now, sleep: (ms) => delay(ms), random: Math.random };

export interface RetryOptions {
  /** Tried in turn: when one model is busy, the next try goes to the next model. One that never answers is then skipped. */
  models: readonly string[];
  /** When all tries and waits must be over, in clock time. */
  deadline?: number;
  perTryMs?: number;
  maxTries?: number;
  clock?: RetryClock;
  log?: (entry: TryLog) => void;
  usage?: (result: never) => Pick<TryLog, "inputTokens" | "outputTokens">;
}

/** Rejects when the signal fires, even if the call itself ignores the signal. */
function withSignal<T>(call: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new LlmError("timeout", "Gemini took too long to answer."));
    signal.addEventListener("abort", onAbort, { once: true });
    call.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export async function withRetries<T>(call: (signal: AbortSignal, model: string) => Promise<T>, opts: RetryOptions): Promise<T> {
  const clock = opts.clock ?? realClock;
  const deadline = opts.deadline ?? clock.now() + TOTAL_MS;
  const maxTries = opts.maxTries ?? MAX_TRIES;

  const silent = new Set<string>(); // models that used up a whole try without answering
  /** The next model in turn, leaving out silent ones while another is left. */
  const after = (model: string) => {
    const from = opts.models.indexOf(model) + 1;
    const turn = [...opts.models.slice(from), ...opts.models.slice(0, from)];
    return turn.find((m) => !silent.has(m)) ?? turn[0]!;
  };

  let model = opts.models[0]!;
  for (let attempt = 1; ; attempt++) {
    const started = clock.now();
    const timeLeft = deadline - started;
    if (timeLeft <= 0) throw new LlmError("timeout", "Gemini took too long to answer.");
    try {
      const signal = AbortSignal.timeout(Math.min(opts.perTryMs ?? PER_TRY_MS, timeLeft));
      const result = await withSignal(call(signal, model), signal);
      opts.log?.({ model, attempt, ms: clock.now() - started, outcome: "ok", ...opts.usage?.(result as never) });
      return result;
    } catch (raw) {
      const err = toLlmError(raw, model);
      if (err.kind === "timeout") silent.add(model);
      const next = after(model);
      const wait = attempt < maxTries ? waitBefore(err, attempt, clock, next !== model) : null;
      const retry = wait !== null && clock.now() + wait < deadline;
      opts.log?.({ model, attempt, ms: clock.now() - started, outcome: err.kind, status: err.status, waitMs: retry ? wait : undefined });
      if (!retry) throw err;
      await clock.sleep(wait);
      model = next;
    }
  }
}

/** Milliseconds to wait before the next try, or null when there's no point trying again. */
function waitBefore(err: LlmError, attempt: number, clock: RetryClock, otherModel: boolean): number | null {
  if (!err.temporary) return null;
  // Limits and overloads are per model, so another model doesn't have to sit out this one's wait.
  // From the third try on, every model has been asked, so give them time to recover: about 5 s, 10 s, then 20 s.
  if (otherModel && attempt >= 3) return Math.round(5000 * 2 ** (attempt - 3) * (0.75 + clock.random() * 0.5));
  if (otherModel) return Math.round(500 * (0.75 + clock.random() * 0.5));
  if (err.retryAfterMs !== undefined && err.retryAfterMs > MAX_SERVER_WAIT_MS) return null;
  const backoff = 1000 * 2 ** (attempt - 1) * (0.75 + clock.random() * 0.5); // about 1 s, then 2 s
  return Math.round(Math.max(backoff, err.retryAfterMs ?? 0));
}
