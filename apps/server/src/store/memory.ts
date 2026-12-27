import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { MAX_ENTRIES, type ActivityEntry } from "../activity";
import type { Dispute } from "../agents/disputes";
import type { Explanation } from "../agents/explanations";
import type { ChatMemory } from "../helper/memory";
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
  private disputes = new Map<string, Dispute>();
  private explanations = new Map<string, Explanation>();
  private activity: ActivityEntry[] = [];
  private memory: ChatMemory | null = null;

  constructor(private file?: string) {
    this.kind = file ? `file (${file})` : "memory";
    if (file && existsSync(file)) {
      const data = JSON.parse(readFileSync(file, "utf8")) as { proposals: Proposal[]; tickets: Ticket[]; disputes?: Dispute[]; explanations?: Explanation[]; activity?: ActivityEntry[]; memory?: ChatMemory | null };
      for (const p of data.proposals) this.proposals.set(p.proposalId, p);
      for (const t of data.tickets) this.tickets.set(t.ticketId, t);
      for (const d of data.disputes ?? []) this.disputes.set(d.disputeId, d);
      for (const x of data.explanations ?? []) this.explanations.set(x.explanationId, x);
      this.activity = data.activity ?? [];
      this.memory = data.memory ?? null;
    }
  }

  private flush() {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    const [proposals, tickets, disputes, explanations] = [this.proposals, this.tickets, this.disputes, this.explanations].map((m) => [...m.values()]);
    writeFileSync(tmp, JSON.stringify({ proposals, tickets, disputes, explanations, activity: this.activity, memory: this.memory }, null, 2));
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

  async getDispute(id: string) {
    const d = this.disputes.get(id);
    return d ? structuredClone(d) : null;
  }

  async putDispute(d: Dispute) {
    this.disputes.set(d.disputeId, structuredClone(d));
    this.flush();
  }

  async getExplanation(id: string) {
    const x = this.explanations.get(id);
    return x ? structuredClone(x) : null;
  }

  async putExplanation(x: Explanation) {
    this.explanations.set(x.explanationId, structuredClone(x));
    this.flush();
  }

  async getMemory() {
    return structuredClone(this.memory);
  }

  async putMemory(m: ChatMemory) {
    this.memory = structuredClone(m);
    this.flush();
  }

  async putActivity(e: ActivityEntry) {
    this.activity = [...this.activity, { ...e }].slice(-MAX_ENTRIES);
    this.flush();
  }

  async listActivity(limit: number) {
    return this.activity.slice(-limit).map((e) => ({ ...e }));
  }
}
