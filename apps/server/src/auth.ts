// Sign-in for the web app: one shared passcode, then a signed session cookie.
//
// This is enough to keep strangers off a prototype. It isn't seller accounts: everyone with the
// passcode sees and approves the same things. /mcp has its own key and doesn't use this.
//
// With `demo` on, one press also lets a visitor in as a guest, without the passcode. A guest's cookie
// names a separate copy of the sample shops (guests.ts), and can never stand in for the passcode's.

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./http-error";

export const MIN_PASSCODE_LENGTH = 12;
export const SESSION_HOURS = 12;
const COOKIE = "ml_session";
/** From one address, in an hour. A whole room of people can share one. */
export const MAX_DEMO_STARTS = 60;
const OPEN_ROUTES = new Set(["/api/session", "/api/session/demo", "/api/session/sign-out"]);

export interface AuthOptions {
  /** When unset, the app is open. Only for running on your own computer. */
  passcode?: string;
  /** Lets visitors try the sample shops without the passcode. Means nothing without a passcode. */
  demo?: boolean;
  now?: () => Date;
  /** Slows down guessing. Tests set it to 0. */
  failureDelayMs?: number;
  /** Told about each try. The passcode itself is never passed on. */
  onTry?: (ok: boolean) => void;
}

const sameText = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

function cookieValue(req: FastifyRequest): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Who is asking. Cloud Run adds the visitor's own address at the end, so what the visitor wrote there doesn't count. */
const addressOf = (req: FastifyRequest) => String(req.headers["x-forwarded-for"] ?? req.ip).split(",").at(-1)!.trim();

export interface Auth {
  /** The guest's ID, or undefined for someone with the passcode. */
  guestOf: (req: FastifyRequest) => string | undefined;
}

export function registerAuth(app: FastifyInstance, { passcode, demo = false, now = () => new Date(), failureDelayMs = 500, onTry }: AuthOptions = {}): Auth {
  if (passcode && passcode.length < MIN_PASSCODE_LENGTH) throw new Error(`APP_PASSCODE must have at least ${MIN_PASSCODE_LENGTH} characters`);

  // Derived from the passcode, so changing the passcode signs everyone out.
  const key = passcode ? scryptSync(passcode, "marginloop-session-v1", 32) : undefined;
  const sign = (text: string) => createHmac("sha256", key!).update(text).digest("base64url");
  const guests = key !== undefined && demo;

  /** `expires.signature` with the passcode, `expires.guest.signature` for a guest. Null when it isn't a good session. */
  const sessionOf = (req: FastifyRequest): { guest?: string } | null => {
    if (!key) return {};
    const parts = (cookieValue(req) ?? "").split(".");
    const [expires, signature] = [parts[0]!, parts.at(-1)!];
    const guest = parts.length === 3 && guests ? parts[1]! : undefined;
    if (parts.length !== 2 && !guest) return null;
    if (!sameText(signature, sign(guest ? `guest.${guest}.${expires}` : expires)) || !(Number(expires) > now().getTime())) return null;
    return { guest };
  };
  const signedIn = (req: FastifyRequest) => sessionOf(req) !== null;
  const expiry = () => String(now().getTime() + SESSION_HOURS * 3_600_000);
  const about = (signedIn: boolean) => ({ required: key !== undefined, signedIn, ...(guests && { demo: true }) });

  const cookie = (req: FastifyRequest, value: string, maxAge: number) => {
    const https = req.protocol === "https" || req.headers["x-forwarded-proto"] === "https"; // Cloud Run ends TLS in front of us
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${https ? "; Secure" : ""}`;
  };

  app.addHook("onRequest", async (req, reply) => {
    // The matched route, not the raw URL: /%61pi/tickets reaches the same handler as /api/tickets.
    const route = req.routeOptions.url ?? "";
    if (!route.startsWith("/api/") || OPEN_ROUTES.has(route) || signedIn(req)) return;
    return reply.status(401).send({ error: "Sign in to continue" });
  });

  app.get("/api/session", async (req) => about(signedIn(req)));

  app.post<{ Body: { passcode?: unknown } | null }>("/api/session", { bodyLimit: 2048 }, async (req, reply) => {
    const given = req.body?.passcode;
    if (passcode && (typeof given !== "string" || !sameText(given.trim(), passcode))) {
      onTry?.(false);
      await sleep(failureDelayMs);
      return reply.status(401).send({ error: "That passcode isn't right" });
    }
    if (key) {
      const expires = expiry();
      reply.header("set-cookie", cookie(req, `${expires}.${sign(expires)}`, SESSION_HOURS * 3600));
      onTry?.(true);
    }
    return about(true);
  });

  let starts = { hour: 0, by: new Map<string, number>() };
  app.post("/api/session/demo", { bodyLimit: 2048 }, async (req, reply) => {
    if (!guests) throw new HttpError(404, "Not found");
    const hour = Math.floor(now().getTime() / 3_600_000);
    if (starts.hour !== hour) starts = { hour, by: new Map() };
    const from = addressOf(req);
    const before = starts.by.get(from) ?? 0;
    if (before >= MAX_DEMO_STARTS) throw new HttpError(429, "Too many tries. Wait a few minutes, then try again.");
    starts.by.set(from, before + 1);
    const [expires, guest] = [expiry(), randomBytes(16).toString("hex")];
    reply.header("set-cookie", cookie(req, `${expires}.${guest}.${sign(`guest.${guest}.${expires}`)}`, SESSION_HOURS * 3600));
    return about(true);
  });

  app.post("/api/session/sign-out", async (req, reply) => {
    reply.header("set-cookie", cookie(req, "", 0));
    return about(key === undefined);
  });

  return { guestOf: (req) => sessionOf(req)?.guest };
}
