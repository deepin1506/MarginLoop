// Waits for a draft that takes longer than a browser lets one request last (see apps/server/src/draft-jobs.ts).

import { api, ApiError } from "./api";
import type { Proposal } from "./types";

type DraftJobState = { state: "writing"; elapsedMs: number } | { state: "done"; proposal: Proposal } | { state: "failed"; error: string };

const MAX_MISSES = 8;

/** Resolves after `ms`, or as soon as the connection is back. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener("online", done);
    signal.addEventListener("abort", done);
  });

/** A lost connection doesn't lose the draft: it keeps asking, with longer gaps, before giving up. */
export async function waitForDraft(draftId: string, signal: AbortSignal, onProgress: (p: { elapsedMs?: number; reconnecting: boolean }) => void): Promise<Proposal> {
  let first = true; // answered at once, so the clock is right after a refresh
  for (let misses = 0; ; ) {
    try {
      const job = await api.get<DraftJobState>(`/api/drafts/${draftId}${first ? "?waitMs=0" : ""}`, signal);
      first = false;
      if (job.state === "done") return job.proposal;
      if (job.state === "failed") throw new ApiError(500, job.error);
      misses = 0;
      onProgress({ elapsedMs: job.elapsedMs, reconnecting: false });
    } catch (e) {
      if (signal.aborted || !(e instanceof ApiError) || !e.passing || ++misses > MAX_MISSES) throw e;
      onProgress({ reconnecting: true });
      await pause(Math.min(1000 * 2 ** (misses - 1), 15_000), signal);
    }
  }
}
