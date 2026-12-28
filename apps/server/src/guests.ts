// Visitors who pressed "Try the demo". Each one gets a separate copy of the sample shops, kept in memory
// only, so a visitor starts from the first screen and never sees or changes what anyone else saved.
//
// Anyone on the internet can become a guest, so what a guest can spend is limited: per visitor, and for
// all visitors together in a day. The counts are in memory too, so a restart sets them back to zero.

import { HttpError } from "./http-error";

export const MAX_ROOMS = 200;
export const DEMO_LIMIT = "The demo has reached its limit for now. Try again later.";

type Kind = "plan" | "agent" | "sheet" | "quick";
export type Limits = Record<Kind, { each: number; all: number }>;
export const GUEST_LIMITS: Limits = {
  plan: { each: 12, all: 150 },
  agent: { each: 20, all: 200 },
  sheet: { each: 12, all: 100 },
  quick: { each: 150, all: 1500 },
};

/** The requests that make Gemini, another agent or the sheet reader work. Everything else is only arithmetic. */
const COSTS: Record<string, Kind> = {
  "/api/proposals": "plan",
  "/api/drafts": "plan",
  "/api/explain": "agent",
  "/api/dispute": "agent",
  "/api/dispute/decision": "agent",
  "/api/uploads/files": "sheet",
  "/api/uploads/suggest": "sheet",
  "/api/uploads/inspect": "quick",
  "/api/uploads": "sheet",
  "/api/translations": "quick",
  "/api/helper/hear": "quick",
  "/api/helper/say": "quick",
  "/api/helper/topic": "quick",
  "/api/helper/ask": "quick",
};

type Spent = Partial<Record<Kind, number>>;

export class Guests<Room> {
  /** The one used longest ago comes first. */
  private readonly rooms = new Map<string, { room: Room; spent: Spent }>();
  private today = { day: "", spent: {} as Spent };

  constructor(
    private readonly open: () => Room,
    private readonly now: () => Date = () => new Date(),
    private readonly limits: Limits = GUEST_LIMITS,
  ) {}

  private visit(id: string) {
    const v = this.rooms.get(id) ?? { room: this.open(), spent: {} };
    this.rooms.delete(id);
    this.rooms.set(id, v);
    if (this.rooms.size > MAX_ROOMS) this.rooms.delete(this.rooms.keys().next().value!);
    return v;
  }

  room(id: string): Room {
    return this.visit(id).room;
  }

  /** Counts one request, or stops it when the visitor or the day has had enough. */
  spend(id: string, method: string, route: string, body: unknown): void {
    const kind = method === "POST" ? COSTS[route] : undefined;
    // The quick plan that fills the wait for Gemini is only a template.
    if (!kind || (route === "/api/proposals" && (body as { offline?: unknown } | null)?.offline === true)) return;
    const day = this.now().toISOString().slice(0, 10);
    if (this.today.day !== day) this.today = { day, spent: {} };
    const { spent } = this.visit(id);
    const all = this.today.spent;
    if ((spent[kind] ?? 0) >= this.limits[kind].each || (all[kind] ?? 0) >= this.limits[kind].all) throw new HttpError(429, DEMO_LIMIT);
    spent[kind] = (spent[kind] ?? 0) + 1;
    all[kind] = (all[kind] ?? 0) + 1;
  }
}
