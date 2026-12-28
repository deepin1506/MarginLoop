import type { Firestore } from "@google-cloud/firestore";
import type { ActivityEntry } from "../activity";
import type { Dispute } from "../agents/disputes";
import type { Explanation } from "../agents/explanations";
import type { ChatMemory } from "../helper/memory";
import type { Proposal, Store, Ticket } from "./types";

// Firestore-backed store for Cloud Run. Checked by hand against a real database, not by the automated tests.
// Idempotency comes from DocumentReference.create(), which fails with ALREADY_EXISTS (gRPC 6)
// if the ticket document exists, across instances and concurrent requests.

const ALREADY_EXISTS = 6;

/** One connection, and a separate set of collections for each prefix. */
export async function openFirestore(opts: { projectId?: string; databaseId?: string }): Promise<(prefix: string) => Store> {
  const { Firestore } = await import("@google-cloud/firestore");
  const db = new Firestore({ projectId: opts.projectId, databaseId: opts.databaseId, ignoreUndefinedProperties: true });
  return (prefix) => storeIn(db, prefix, opts);
}

function storeIn(db: Firestore, prefix: string, opts: { projectId?: string; databaseId?: string }): Store {
  const proposals = db.collection(`${prefix}_proposals`);
  const tickets = db.collection(`${prefix}_tickets`);
  const disputes = db.collection(`${prefix}_disputes`);
  const activity = db.collection(`${prefix}_activity`);
  const explanations = db.collection(`${prefix}_explanations`);
  const memory = db.collection(`${prefix}_memory`).doc("chat");

  return {
    kind: `firestore (${opts.projectId ?? "default project"}/${opts.databaseId ?? "(default)"})`,
    async putProposal(p: Proposal) {
      await proposals.doc(p.proposalId).set(p);
    },
    async getProposal(id: string) {
      const snap = await proposals.doc(id).get();
      return snap.exists ? (snap.data() as Proposal) : null;
    },
    async createTicketOnce(t: Ticket) {
      const ref = tickets.doc(t.ticketId);
      try {
        await ref.create(t);
        return { ticket: t, created: true };
      } catch (err) {
        if ((err as { code?: number }).code !== ALREADY_EXISTS) throw err;
        const snap = await ref.get();
        return { ticket: snap.data() as Ticket, created: false };
      }
    },
    async getTicket(id: string) {
      const snap = await tickets.doc(id).get();
      return snap.exists ? (snap.data() as Ticket) : null;
    },
    async putTicket(t: Ticket) {
      await tickets.doc(t.ticketId).set(t);
    },
    async listTickets() {
      const snap = await tickets.orderBy("createdAt", "desc").limit(50).get();
      return snap.docs.map((d) => d.data() as Ticket);
    },
    async getDispute(id: string) {
      const snap = await disputes.doc(id).get();
      return snap.exists ? (snap.data() as Dispute) : null;
    },
    async putDispute(d: Dispute) {
      await disputes.doc(d.disputeId).set(d);
    },
    async getExplanation(id: string) {
      const snap = await explanations.doc(id).get();
      return snap.exists ? (snap.data() as Explanation) : null;
    },
    async putExplanation(x: Explanation) {
      await explanations.doc(x.explanationId).set(x);
    },
    async getMemory() {
      const snap = await memory.get();
      return snap.exists ? (snap.data() as ChatMemory) : null;
    },
    async putMemory(m: ChatMemory) {
      await memory.set(m);
    },
    async putActivity(e: ActivityEntry) {
      await activity.doc(e.id).set(e);
    },
    async listActivity(limit: number) {
      const snap = await activity.orderBy("at", "desc").limit(limit).get();
      return snap.docs.map((d) => d.data() as ActivityEntry).reverse();
    },
  };
}
