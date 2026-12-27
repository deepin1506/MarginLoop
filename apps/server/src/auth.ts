// Sign-in for the web app: one shared passcode, then a signed session cookie.
//
// This is enough to keep strangers off a prototype. It isn't seller accounts: everyone with the
// passcode sees and approves the same things. /mcp has its own key and doesn't use this.

import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";

export const MIN_PASSCODE_LENGTH = 12;
export const SESSION_HOURS = 12;
const COOKIE = "ml_session";
const OPEN_ROUTES = new Set(["/api/session", "/api/session/sign-out"]);

export interface AuthOptions {
  /** When unset, the app is open. Only for running on your own computer. */
  passcode?: string;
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

export function registerAuth(app: FastifyInstance, { passcode, now = () => new Date(), failureDelayMs = 500, onTry }: AuthOptions = {}): void {
  if (passcode && passcode.length < MIN_PASSCODE_LENGTH) throw new Error(`APP_PASSCODE must have at least ${MIN_PASSCODE_LENGTH} characters`);

  // Derived from the passcode, so changing the passcode signs everyone out.
  const key = passcode ? scryptSync(passcode, "marginloop-session-v1", 32) : undefined;
  const sign = (expires: string) => createHmac("sha256", key!).update(expires).digest("base64url");

  const signedIn = (req: FastifyRequest): boolean => {
    if (!key) return true;
    const [expires, signature, ...rest] = (cookieValue(req) ?? "").split(".");
    if (!expires || !signature || rest.length) return false;
    return sameText(signature, sign(expires)) && Number(expires) > now().getTime();
  };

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

  app.get("/api/session", async (req) => ({ required: key !== undefined, signedIn: signedIn(req) }));

  app.post<{ Body: { passcode?: unknown } | null }>("/api/session", { bodyLimit: 2048 }, async (req, reply) => {
    const given = req.body?.passcode;
    if (passcode && (typeof given !== "string" || !sameText(given.trim(), passcode))) {
      onTry?.(false);
      await sleep(failureDelayMs);
      return reply.status(401).send({ error: "That passcode isn't right" });
    }
    if (key) {
      const expires = String(now().getTime() + SESSION_HOURS * 3_600_000);
      reply.header("set-cookie", cookie(req, `${expires}.${sign(expires)}`, SESSION_HOURS * 3600));
      onTry?.(true);
    }
    return { required: key !== undefined, signedIn: true };
  });

  app.post("/api/session/sign-out", async (req, reply) => {
    reply.header("set-cookie", cookie(req, "", 0));
    return { required: key !== undefined, signedIn: key === undefined };
  });
}
