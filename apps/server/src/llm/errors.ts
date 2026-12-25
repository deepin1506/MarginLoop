// Every Gemini failure becomes one of these kinds. The kind decides whether we retry and what the seller sees.

export type LlmErrorKind = "busy" | "quota" | "timeout" | "auth" | "model" | "bad_request";

export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    message: string,
    readonly status?: number,
    /** How long the server asked us to wait, when it said so. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }

  /** True when trying later could work. False when someone has to fix a setting first. */
  get temporary(): boolean {
    return this.kind === "busy" || this.kind === "quota" || this.kind === "timeout";
  }
}

const RETRY_DELAY = /retryDelay\\?"\s*:\s*\\?"(\d+(?:\.\d+)?)s/;
const NETWORK = /fetch failed|network|socket|terminated|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE/i;

/** The SDK puts the JSON error body in the message. Pull out the readable part, short enough to show. */
function detail(message: string): string {
  try {
    const inner = (JSON.parse(message) as { error?: { message?: string } }).error?.message;
    if (inner) return detail(inner);
  } catch {
    // Already plain text.
  }
  return message.slice(0, 200);
}

export function toLlmError(err: unknown, model: string): LlmError {
  if (err instanceof LlmError) return err;
  const e = err as { status?: unknown; name?: string; message?: string; cause?: { code?: string; message?: string } };
  const message = String(e?.message ?? err);
  const status = typeof e?.status === "number" ? e.status : undefined;

  if (status === undefined) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return new LlmError("timeout", "Gemini took too long to answer.");
    if (NETWORK.test(`${message} ${e?.cause?.code ?? ""} ${e?.cause?.message ?? ""}`)) return new LlmError("busy", "Couldn't reach Gemini.");
    return new LlmError("bad_request", `The Gemini request failed: ${detail(message)}`);
  }
  if (status === 429) {
    const wait = RETRY_DELAY.exec(message)?.[1];
    return new LlmError("quota", "The Gemini usage limit was reached.", status, wait ? Number(wait) * 1000 : undefined);
  }
  if (status === 408 || status >= 500) return new LlmError("busy", "Gemini is busy.", status);
  if (status === 401 || status === 403 || (status === 400 && /api[ _]key/i.test(message))) {
    return new LlmError("auth", "Gemini refused the API key. Check GEMINI_API_KEY, then restart the server.", status);
  }
  if (status === 404) {
    return new LlmError("model", `Gemini has no model called "${model}" for this key. Check GEMINI_MODEL and GEMINI_BACKUP_MODEL. "npm run gemini:models" lists the ones you can use.`, status);
  }
  return new LlmError("bad_request", `Gemini rejected the request: ${detail(message)}`, status);
}
