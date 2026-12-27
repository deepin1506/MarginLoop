// Talks to one other agent over A2A (Agent2Agent) v1.0, with the official SDK.
//
// The other agent is outside our control, so this file limits what it can do to us: we only ever call the
// address in our own settings (a card that points elsewhere is refused, and so are redirects), the key goes
// only there, answers have a size and time limit, and errors become our own words.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { A2A_PROTOCOL_VERSION, AGENT_CARD_PATH, Role, TaskState, type AgentCard, type Part, type Task } from "@a2a-js/sdk";
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory, type Client } from "@a2a-js/sdk/client";
import { TaskNotFoundError } from "@a2a-js/sdk/errors";

const MAX_BYTES = 256 * 1024;
const CALL_MS = 20_000;
/** A free host that has gone to sleep takes about half a minute to answer its first request. */
export const WAKE_MS = 75_000;
/** A connection that is refused or dropped is worth trying again for as long as a restart takes. */
const RESTART_MS = 15_000;

export type AgentErrorKind = "unreachable" | "key" | "card" | "lost" | "answer";

/** Always safe to show: written here, never copied from the other agent. */
export class AgentError extends Error {
  constructor(
    readonly kind: AgentErrorKind,
    message: string,
    /** Asking again soon makes sense. starting: the host answered, but its app didn't. dropped: no connection at all. */
    readonly passing?: "starting" | "dropped",
    /** The host's HTTP status, for our own log. */
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface CardSummary {
  name: string;
  description: string;
  version: string;
  protocolVersion: string;
  skills: { id: string; name: string; description: string }[];
}

export interface AgentReply {
  taskId: string;
  contextId: string;
  state: "working" | "input" | "completed" | "canceled" | "failed";
  /** The other agent's own words. Show them as a quote, never act on them. */
  said: string;
  /** Structured parts, not checked yet. */
  data: unknown[];
}

export interface A2AOptions {
  name: string;
  url: string;
  key: string;
  fetch?: typeof fetch;
  wakeMs?: number;
  wakePauseMs?: number;
  restartMs?: number;
}

const cut = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");

const STATES: Partial<Record<TaskState, AgentReply["state"]>> = {
  [TaskState.TASK_STATE_SUBMITTED]: "working",
  [TaskState.TASK_STATE_WORKING]: "working",
  [TaskState.TASK_STATE_INPUT_REQUIRED]: "input",
  [TaskState.TASK_STATE_COMPLETED]: "completed",
  [TaskState.TASK_STATE_CANCELED]: "canceled",
};

/**
 * What an agent says it has done so far: [{ step, at }], sent beside its answer. It keeps short steps that end between
 * two of our looks. Its clock may be wrong, so no time falls before we asked or after now. Null when it tells nothing.
 */
export function stepsTold<S extends string>(data: unknown[], known: readonly S[], asked: string, now: string): { step: S; at: string }[] | null {
  const steps = data.map((d) => (d as { steps?: unknown } | null)?.steps).find(Array.isArray) as { step?: unknown; at?: unknown }[] | undefined;
  if (!steps) return null;
  let from = asked;
  return steps.slice(0, 20).flatMap((s) => {
    const at = typeof s?.at === "string" ? Date.parse(s.at) : NaN;
    if (!known.includes(s?.step as S) || Number.isNaN(at)) return [];
    const iso = new Date(at).toISOString();
    from = iso < from ? from : iso > now ? now : iso;
    return [{ step: s.step as S, at: from }];
  });
}

export class A2AAgent {
  readonly name: string;
  readonly origin: string;
  /** Replays saved answers instead of connecting (demo.ts). */
  readonly saved: boolean = false;
  /** When it last answered, so the seller can see whether it's awake. */
  answeredAt?: number;
  private readonly key: string;
  private readonly fetchImpl: typeof fetch;
  private readonly wakeMs: number;
  private readonly wakePauseMs: number;
  private readonly restartMs: number;
  private client?: Promise<{ client: Client; card: CardSummary }>;

  constructor(opts: A2AOptions) {
    const url = new URL(opts.url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error(`${opts.name}'s address must start with https://`);
    this.name = opts.name;
    this.origin = url.origin;
    this.key = opts.key;
    this.fetchImpl = opts.fetch ?? fetch;
    this.wakeMs = opts.wakeMs ?? WAKE_MS;
    this.wakePauseMs = opts.wakePauseMs ?? 2_500;
    this.restartMs = opts.restartMs ?? RESTART_MS;
  }

  /** Reads the card and proves the key works, without starting any work there. */
  async check(waitMs = this.wakeMs): Promise<CardSummary> {
    this.client = undefined; // always a fresh card
    const { client, card } = await this.connect(waitMs);
    try {
      await client.getTask({ tenant: "", id: `check-${randomUUID()}`, historyLength: 0 }, { signal: AbortSignal.timeout(CALL_MS) });
    } catch (err) {
      // "No such task" is the answer we hope for: the key was accepted and A2A works.
      if (!isUnknownTask(err)) throw this.known(err) ?? this.confused();
    }
    return card;
  }

  /** Reads the card again, which gives an agent that has gone to sleep the time it needs to wake up. */
  async wake(): Promise<void> {
    this.client = undefined;
    await this.connect();
  }

  /** Sends one structured message. Answers at once with the task; follow it with `task`. */
  async send(data: unknown, to?: { taskId: string; contextId: string }): Promise<AgentReply> {
    const { client } = await this.connect();
    const part: Part = { content: { $case: "data", value: data }, metadata: undefined, filename: "", mediaType: "application/json" };
    const result = await this.call(() =>
      client.sendMessage(
        {
          tenant: "",
          message: {
            messageId: randomUUID(),
            role: Role.ROLE_USER,
            taskId: to?.taskId ?? "",
            contextId: to?.contextId ?? "",
            parts: [part],
            metadata: undefined,
            extensions: [],
            referenceTaskIds: [],
          },
          configuration: { acceptedOutputModes: ["application/json"], taskPushNotificationConfig: undefined, returnImmediately: true },
          metadata: undefined,
        },
        { signal: AbortSignal.timeout(CALL_MS) },
      ),
    );
    if (!("status" in result)) throw this.confused();
    return this.reply(result);
  }

  /** A link the other agent gave us, only if it leads to that agent itself. */
  ownLink(url: unknown): string | undefined {
    return typeof url === "string" && url.length <= 300 && URL.canParse(url) && new URL(url).origin === this.origin ? url : undefined;
  }

  async task(taskId: string): Promise<AgentReply> {
    const { client } = await this.connect();
    return this.reply(await this.call(() => client.getTask({ tenant: "", id: taskId, historyLength: 0 }, { signal: AbortSignal.timeout(CALL_MS) })));
  }

  /** Asks until the task stops working. A few unanswered questions in a row are fine: the other agent may be restarting. */
  async follow(reply: AgentReply, opts: { pollMs: number; giveUpMs: number; still?: (r: AgentReply) => boolean; onReply?: (r: AgentReply) => void }): Promise<AgentReply> {
    const { pollMs, giveUpMs, still = (r) => r.state === "working", onReply } = opts;
    const until = Date.now() + giveUpMs;
    let misses = 0;
    onReply?.(reply);
    while (still(reply)) {
      if (Date.now() > until) throw new AgentError("unreachable", `${this.name} took too long.`);
      await sleep(pollMs);
      try {
        reply = await this.task(reply.taskId);
        misses = 0;
        onReply?.(reply);
      } catch (err) {
        if (!(err instanceof AgentError) || err.kind !== "unreachable" || ++misses > 3) throw err;
      }
    }
    return reply;
  }

  private connect(waitMs = this.wakeMs) {
    const attempt = (this.client ??= this.open(waitMs));
    attempt.catch(() => {
      if (this.client === attempt) this.client = undefined; // try again next time
    });
    return attempt;
  }

  private async open(waitMs: number) {
    const deadline = AbortSignal.timeout(waitMs);
    const restartedBy = Date.now() + this.restartMs;
    const resolver = new DefaultAgentCardResolver({ fetchImpl: (input, init) => this.guarded(input, { ...init, signal: deadline }) });
    let card: AgentCard;
    for (;;) {
      try {
        card = await resolver.resolve(this.origin, `/${AGENT_CARD_PATH}`);
        break;
      } catch (err) {
        const known = this.known(err) ?? new AgentError("card", `${this.name}'s card can't be read.`);
        const again = known.passing === "starting" || (known.passing === "dropped" && Date.now() < restartedBy);
        if (!again || deadline.aborted) throw known;
        await sleep(known.status === 429 ? 2 * this.wakePauseMs : this.wakePauseMs);
      }
    }
    const usable = card.supportedInterfaces.filter((i) => i.protocolBinding === "JSONRPC" && i.protocolVersion === A2A_PROTOCOL_VERSION);
    if (!usable.length) throw new AgentError("card", `${this.name} doesn't offer A2A ${A2A_PROTOCOL_VERSION}.`);
    const ours = usable.filter((i) => URL.canParse(i.url) && new URL(i.url).origin === this.origin);
    if (!ours.length) throw new AgentError("card", `${this.name}'s card points to a different address, so MarginLoop won't use it.`);
    const factory = new ClientFactory({ transports: [new JsonRpcTransportFactory({ fetchImpl: (input, init) => this.guarded(input, init) })] });
    return {
      client: await factory.createFromAgentCard({ ...card, supportedInterfaces: ours }),
      card: {
        name: cut(card.name, 60) || this.name,
        description: cut(card.description, 500),
        version: cut(card.version, 30),
        protocolVersion: ours[0]!.protocolVersion,
        skills: card.skills.slice(0, 10).map((s) => ({ id: cut(s.id, 60), name: cut(s.name, 80), description: cut(s.description, 400) })),
      },
    };
  }

  /** Every request to the other agent goes through here. */
  private async guarded(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== this.origin) throw new AgentError("card", `${this.name}'s card points to a different address, so MarginLoop won't use it.`);
    const headers = new Headers(init.headers);
    if (init.method?.toUpperCase() === "POST") headers.set("x-api-key", this.key); // the card is public
    let res: Response;
    let body: string;
    try {
      res = await this.fetchImpl(url, { ...init, headers, redirect: "error" });
      body = await readUpTo(res, MAX_BYTES);
    } catch (err) {
      if (err instanceof AgentError) throw err;
      throw new AgentError("unreachable", `${this.name} isn't answering. It may still be waking up. Try again in a minute.`, init.signal?.aborted ? undefined : "dropped");
    }
    if (res.status === 401 || res.status === 403) throw new AgentError("key", `${this.name} refused MarginLoop's key.`);
    // Any of these can come from the host while it wakes the agent up. Only reading the card is tried again: a message never is.
    if (res.status === 429 || res.status >= 500) throw new AgentError("unreachable", `${this.name} isn't answering properly. Try again in a minute.`, "starting", res.status);
    this.answeredAt = Date.now();
    return new Response(res.status === 204 || res.status === 304 ? null : body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "" } });
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isUnknownTask(err)) throw new AgentError("lost", `${this.name} restarted and no longer has this job.`);
      throw this.known(err) ?? this.confused();
    }
  }

  private confused() {
    return new AgentError("answer", `${this.name} answered in a way MarginLoop doesn't understand.`);
  }

  /** Our own error, also when the SDK wrapped it. */
  private known(err: unknown): AgentError | undefined {
    for (let e = err, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
      if (e instanceof AgentError) return e;
      if (e.name === "TimeoutError" || e.name === "AbortError") return new AgentError("unreachable", `${this.name} took too long to answer. Try again in a minute.`);
    }
    return undefined;
  }

  private reply(task: Task): AgentReply {
    const parts = [...(task.status?.message?.parts ?? []), ...task.artifacts.flatMap((a) => a.parts)];
    return {
      taskId: task.id,
      contextId: task.contextId,
      state: STATES[task.status?.state ?? TaskState.TASK_STATE_UNSPECIFIED] ?? "failed",
      said: cut((task.status?.message?.parts ?? []).map((p) => (p.content?.$case === "text" ? p.content.value : "")).join(" "), 400),
      data: parts.flatMap((p) => (p.content?.$case === "data" ? [p.content.value as unknown] : [])),
    };
  }
}

function isUnknownTask(err: unknown): boolean {
  for (let e = err, i = 0; e instanceof Error && i < 5; e = e.cause, i++) if (e instanceof TaskNotFoundError) return true;
  return false;
}

async function readUpTo(res: Response, max: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > max) throw new Error("answer too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
