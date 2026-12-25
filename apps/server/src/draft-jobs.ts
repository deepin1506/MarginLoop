// Gemini can take minutes, but browsers drop a request that stays silent for about one (Safari after 60 s).
// So a draft is a job: start it, then ask for it. Each ask waits a little and then answers "writing".
// Those waiting requests also keep Cloud Run's CPU on, which it switches off between requests.

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { HttpError } from "./http-error";
import type { Proposal } from "./store/types";

export const MAX_WAIT_MS = 20_000;
export const MAX_WRITING = 10;
const KEEP_MS = 30 * 60_000;

export type DraftJobState =
  | { state: "writing"; elapsedMs: number }
  | { state: "done"; proposal: Proposal }
  | { state: "failed"; error: string };

interface Job {
  datasetId: string;
  startedAt: number;
  result?: Exclude<DraftJobState, { state: "writing" }>;
  finished: Promise<void>;
}

export class DraftJobs {
  private readonly jobs = new Map<string, Job>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly onError: (err: unknown) => void = () => {},
  ) {}

  start(datasetId: string, write: () => Promise<Proposal>): { draftId: string } {
    for (const [id, j] of this.jobs) if (this.now() - j.startedAt > KEEP_MS) this.jobs.delete(id);
    if ([...this.jobs.values()].filter((j) => !j.result).length >= MAX_WRITING) {
      throw new HttpError(503, "Gemini is already writing several drafts. Try again in a minute.");
    }
    const draftId = `draft_${randomBytes(16).toString("hex")}`;
    const job: Job = { datasetId, startedAt: this.now(), finished: Promise.resolve() };
    job.finished = write().then(
      (proposal) => void (job.result = { state: "done", proposal }),
      (err: unknown) => {
        const known = err instanceof HttpError;
        if (!known) this.onError(err);
        job.result = { state: "failed", error: known ? err.message : "Something went wrong while Gemini was writing." };
      },
    );
    this.jobs.set(draftId, job);
    return { draftId };
  }

  /** The finished draft, or "writing" once `waitMs` is over. */
  async wait(datasetId: string, draftId: string, waitMs: number): Promise<DraftJobState> {
    const job = this.jobs.get(draftId);
    if (!job || job.datasetId !== datasetId) throw new HttpError(404, "Gemini's draft was interrupted.");
    if (!job.result) {
      const stop = new AbortController();
      await Promise.race([job.finished, sleep(Math.min(Math.max(waitMs, 0), MAX_WAIT_MS), undefined, { signal: stop.signal }).catch(() => {})]);
      stop.abort();
    }
    return job.result ?? { state: "writing", elapsedMs: this.now() - job.startedAt };
  }
}
