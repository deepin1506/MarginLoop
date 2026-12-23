import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Proposal, Store, Ticket } from "./types";

/**
 * In-process store. createTicketOnce does its check-and-set with no await in between, so it is
 * atomic within one Node process (enough for local dev and a single Cloud Run instance in demos).
 * Pass `file` to persist to JSON so restarts keep state.
 */
export class MemoryStore implements Store {
  readonly kind: string;
  private proposals = new Map<string, Proposal>();
  private tickets = new Map<string, Ticket>();

  constructor(private file?: string) {
    this.kind = file ? `file (${file})` : "memory";
    if (file && existsSync(file)) {
      const data = JSON.parse(readFileSync(file, "utf8")) as { proposals: Proposal[]; tickets: Ticket[] };
      for (const p of data.proposals) this.proposals.set(p.proposalId, p);
      for (const t of data.tickets) this.tickets.set(t.ticketId, t);
    }
  }

  private flush() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ proposals: [...this.proposals.values()], tickets: [...this.tickets.values()] }, null, 2));
    renameSync(tmp, this.file);
  }

  async putProposal(p: Proposal) {
    this.proposals.set(p.proposalId, structuredClone(p));
    this.flush();
  }

  async getProposal(id: string) {
    const p = this.proposals.get(id);
    return p ? structuredClone(p) : null;
  }

  async createTicketOnce(t: Ticket) {
    const existing = this.tickets.get(t.ticketId);
    if (existing) return { ticket: structuredClone(existing), created: false };
    this.tickets.set(t.ticketId, structuredClone(t));
    this.flush();
    return { ticket: structuredClone(t), created: true };
  }

  async getTicket(id: string) {
    const t = this.tickets.get(id);
    return t ? structuredClone(t) : null;
  }

  async putTicket(t: Ticket) {
    this.tickets.set(t.ticketId, structuredClone(t));
    this.flush();
  }

  async listTickets() {
    return [...this.tickets.values()].map((t) => structuredClone(t)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}
