// What happened, when, and who did it. Failures are here too.
//
// Entries are whole English sentences that the web app translates. What a seller says or types to the helper is never
// written here, and neither are keys or passcodes. A log that can't be saved never stops the work it describes.

import { randomBytes } from "node:crypto";
import type { Store } from "./store/types";

export type Who = "seller" | "marginloop" | "gemini" | "triageagent" | "drilldown";

export interface ActivityEntry {
  id: string;
  at: string;
  who: Who;
  /** "done" worked, "note" is worth knowing, "problem" failed. */
  tone: "done" | "note" | "problem";
  text: string;
  /** The screen that shows more about it. */
  page?: "analyze" | "plan" | "verify" | "agents";
}

export type NewEntry = Pick<ActivityEntry, "who" | "tone" | "text" | "page">;

/** As many as are kept, and as many as one answer holds. */
export const MAX_ENTRIES = 200;
/** The same problem over and over is one entry, so a guesser at the sign-in can't fill the log or the database. */
const SAME_AGAIN_MS = 10 * 60_000;

/** Ends a reason that came from somewhere else, so two sentences never run together. */
export const sentence = (s: string) => (/[.?!]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

export class Activity {
  /** Newest last. Read from the store once: there is only ever one server (see the README). */
  private entries?: Promise<ActivityEntry[]>;
  private readonly lastProblem = new Map<string, number>();

  constructor(
    private readonly store: Pick<Store, "putActivity" | "listActivity">,
    private readonly now: () => Date = () => new Date(),
    private readonly onError: (err: unknown) => void = () => {},
    /** What the AI helpers say is replayed, so their lines say so. */
    private readonly replayed = false,
  ) {}

  private load(): Promise<ActivityEntry[]> {
    this.entries ??= this.store.listActivity(MAX_ENTRIES).catch((err: unknown) => {
      this.entries = undefined; // the next look tries again
      throw err;
    });
    return this.entries;
  }

  /** Never throws. Callers don't have to wait for it. */
  async add(e: NewEntry): Promise<void> {
    const at = this.now();
    if (e.tone === "problem") {
      const last = this.lastProblem.get(e.text);
      if (last !== undefined && at.getTime() - last < SAME_AGAIN_MS) return;
      if (this.lastProblem.size > 100) this.lastProblem.clear();
      this.lastProblem.set(e.text, at.getTime());
    }
    const saved = this.replayed && e.tone === "done" && e.who !== "seller" && e.who !== "marginloop";
    const text = saved ? `${e.text} This is a saved answer.` : e.text;
    const entry: ActivityEntry = { ...e, text, id: `${at.getTime().toString(36)}-${randomBytes(4).toString("hex")}`, at: at.toISOString() };
    try {
      const list = await this.load();
      list.push(entry);
      if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
      await this.store.putActivity(entry);
    } catch (err) {
      this.onError(err);
    }
  }

  /** Newest first. */
  async list(): Promise<ActivityEntry[]> {
    return [...(await this.load())].reverse();
  }
}
