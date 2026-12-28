// What the chat remembers about a shop between visits: a few things the seller told it, and what they asked last.
// It's kept with the shop's plans and tickets. For an upload it's only in memory, and goes when the upload goes.

import type { Store } from "../store/types";

export interface ChatMemory {
  /** The newest last. `text` is one short sentence in the seller's language. */
  notes: { at: string; text: string }[];
  asked: { at: string; said: string }[];
}

export const MAX_NOTES = 12;
export const MAX_ASKED = 8;
const MAX_NOTE = 160;

/** Contact details, links and long numbers have no business in a memory. */
const PRIVATE = /https?:|www\.|\S@\S|[<>{}`]|\d(?:[\s-]?\d){7,}/i;

/** The note as it may be kept, or null. Every number in it must be one the seller said. */
export function noteOf(x: unknown, said: string): string | null {
  if (typeof x !== "string") return null;
  const text = x.replace(/\s+/g, " ").trim();
  if (text.length < 5 || text.length > MAX_NOTE || PRIVATE.test(text)) return null;
  const heard = new Set(said.match(/\d+/g) ?? []);
  return (text.match(/\d+/g) ?? []).every((n) => heard.has(n)) ? text : null;
}

export class ShopMemory {
  /** One change after the other, so two quick questions can't lose each other's. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Pick<Store, "getMemory" | "putMemory">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(): Promise<ChatMemory> {
    return (await this.store.getMemory()) ?? { notes: [], asked: [] };
  }

  /** `forget` are the texts of notes that no longer hold. */
  add(said: string, note: string | null, forget: string[] = []): Promise<void> {
    return this.change((m) => {
      const at = this.now().toISOString();
      const notes = m.notes.filter((n) => !forget.includes(n.text) && n.text !== note);
      return {
        notes: [...notes, ...(note ? [{ at, text: note }] : [])].slice(-MAX_NOTES),
        asked: [...m.asked, { at, said: said.slice(0, MAX_NOTE) }].slice(-MAX_ASKED),
      };
    });
  }

  clear(): Promise<void> {
    return this.change(() => ({ notes: [], asked: [] }));
  }

  private change(how: (m: ChatMemory) => ChatMemory): Promise<void> {
    const done = this.last.then(async () => this.store.putMemory(how(await this.read())));
    this.last = done.catch(() => {});
    return done;
  }
}
