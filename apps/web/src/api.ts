export class ApiError extends Error {
  constructor(
    /** 0 when no answer arrived at all. */
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }

  /** True when the same request could work in a moment. */
  get passing(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 502;
  }
}

export const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

/** Sent when the server says the session is over, so the sign-in screen can take over. */
export const SIGNED_OUT_EVENT = "marginloop:signed-out";
/** Sent when the seller did something, so the list of what happened looks again at once. */
export const CHANGED_EVENT = "marginloop:changed";

/** Under a minute, because Safari drops a silent request after 60 seconds without saying why. */
const TIMEOUT_MS = 55_000;

const DATASET_KEY = "marginloop.dataset";
const DRAFT_KEY = "marginloop.draft";

/** Which data the app is showing: an upload's ID, or null for the demo seller. Kept for this tab only. */
export const currentDataset = {
  get: () => sessionStorage.getItem(DATASET_KEY),
  set: (id: string | null) => (id ? sessionStorage.setItem(DATASET_KEY, id) : sessionStorage.removeItem(DATASET_KEY)),
};

/** Everything this tab remembers about the last visitor: the shop, the draft and the chat. */
export const forgetVisit = () => sessionStorage.clear();

interface SavedDraft {
  proposalId: string;
  /** Gemini's version, while it's being written or waiting to be read. */
  draftId?: string;
}

/** The draft on screen, so a refresh brings it back. Only the IDs are kept: the text comes from the server again. */
export const savedDraft = {
  get(): SavedDraft | null {
    try {
      const { dataset, ...draft } = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null") ?? {};
      return draft.proposalId && dataset === currentDataset.get() ? draft : null;
    } catch {
      return null;
    }
  },
  set: (d: SavedDraft | null) =>
    d ? sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...d, dataset: currentDataset.get() })) : sessionStorage.removeItem(DRAFT_KEY),
};

async function send<T>(method: "GET" | "POST", url: string, headers: Record<string, string>, body?: BodyInit, signal?: AbortSignal): Promise<T> {
  const dataset = currentDataset.get();
  // By hand, because phones a few years old don't have AbortSignal.any.
  const stop = new AbortController();
  const cancel = () => stop.abort();
  let tooSlow = false;
  const timer = setTimeout(() => {
    tooSlow = true;
    stop.abort();
  }, TIMEOUT_MS);
  signal?.addEventListener("abort", cancel);
  if (signal?.aborted) cancel();
  let res: Response;
  let data: { error?: string; details?: unknown } | null;
  try {
    res = await fetch(url, {
      method,
      headers: dataset ? { ...headers, "x-dataset-id": dataset } : headers,
      body,
      signal: stop.signal,
    });
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = null; // an error page from something in front of the server
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (tooSlow) throw new ApiError(0, "MarginLoop took too long to answer. Try again.");
    throw new ApiError(0, navigator.onLine ? "Can't reach MarginLoop. Check your connection and try again." : "You're offline. Try again when you're connected.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
  if (method === "POST") window.dispatchEvent(new Event(CHANGED_EVENT));
  if (res.status === 401 && url !== "/api/session") window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "MarginLoop isn't answering properly right now. Try again in a minute.", data?.details);
  if (data === null) throw new ApiError(502, "MarginLoop isn't answering properly right now. Try again in a minute.");
  return data as T;
}

/** An answer that comes in parts, one JSON object to a line. `onPart` gets each one as it arrives. */
async function stream(url: string, body: unknown, onPart: (part: Record<string, unknown>) => void): Promise<void> {
  const dataset = currentDataset.get();
  const stop = new AbortController();
  let timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(dataset && { "x-dataset-id": dataset }) },
      body: JSON.stringify(body),
      signal: stop.signal,
    });
    if (res.status === 401) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    if (!res.ok || !res.body) throw new ApiError(res.status, "MarginLoop isn't answering properly right now. Try again in a minute.");
    const reader = res.body.getReader();
    const words = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      rest += done ? words.decode() : words.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line) onPart(JSON.parse(line) as Record<string, unknown>);
      if (done) return;
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
    }
  } finally {
    clearTimeout(timer);
    window.dispatchEvent(new Event(CHANGED_EVENT));
  }
}

export const api = {
  stream,
  get: <T>(url: string, signal?: AbortSignal) => send<T>("GET", url, {}, undefined, signal),
  post: <T>(url: string, body: unknown = {}, signal?: AbortSignal) => send<T>("POST", url, { "content-type": "application/json" }, JSON.stringify(body), signal),
  upload: <T>(url: string, file: File) => send<T>("POST", url, { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) }, file),
  sound: <T>(url: string, wav: ArrayBuffer) => send<T>("POST", url, { "content-type": "audio/wav" }, wav),
};
