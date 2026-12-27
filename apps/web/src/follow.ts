// When Drilldown or TriageAgent starts on something, the Activity screen opens by itself, so the seller can watch.
// When it's done, the seller is taken back to the screen with the answer. Going anywhere else ends it.

import type { Job } from "./types";

export type FollowKind = "question" | "complaint";

/** Sent when an agent starts, with what it's working on. */
export const FOLLOW_EVENT = "marginloop:follow";
/** Sent when it didn't start after all. */
export const UNFOLLOW_EVENT = "marginloop:unfollow";
export const unfollow = () => void window.dispatchEvent(new Event(UNFOLLOW_EVENT));
export const follow = (kind: FollowKind) => void window.dispatchEvent(new CustomEvent<FollowKind>(FOLLOW_EVENT, { detail: kind }));

/** Where the answer is, and the card it's in. */
export const HOME = {
  question: { page: "analyze", card: ".explain" },
  complaint: { page: "verify", card: ".dispute" },
} as const satisfies Record<FollowKind, { page: Job["page"]; card: string }>;

/** How the jobs of this kind stood before, because the first look after asking may still show the old ones. */
export const standing = (kind: FollowKind, jobs: Job[]) => new Map(jobs.filter((j) => j.kind === kind).map((j) => [j.id, `${j.state} ${j.updatedAt}`]));

/** The job that ended last, or null while one is still running or hasn't shown up yet. */
export function ended(kind: FollowKind, before: Map<string, string>, jobs: Job[]): Job | null {
  const mine = jobs.filter((j) => j.kind === kind);
  if (mine.some((j) => j.state === "running")) return null;
  const changed = mine.filter((j) => before.get(j.id) !== `${j.state} ${j.updatedAt}`);
  return changed.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

let away = false;
/** While true, the seller sees the end on the Activity screen, so no message has to say it. */
export const isFollowing = () => away;
export const setFollowing = (on: boolean) => void (away = on);
