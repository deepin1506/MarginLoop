import { createHash, timingSafeEqual } from "node:crypto";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, hostHeaderValidationResponse, localhostAllowedHostnames, originValidationResponse } from "@modelcontextprotocol/server";
import type { FastifyInstance } from "fastify";
import type { Engine } from "../engine";
import { mcpServerFactory } from "./server";

export interface McpHttpOptions {
  /** Hostnames that may call /mcp besides localhost. */
  allowedHosts?: string[];
  /** When set, every caller must send it as `Authorization: Bearer <key>`. */
  apiKey?: string;
}

export const MIN_KEY_LENGTH = 32;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// Comparing digests keeps the comparison constant-time for keys of any length.
const digest = (s: string) => createHash("sha256").update(s).digest();

function bearerMatches(header: string | undefined, key: Buffer): boolean {
  const token = /^Bearer +(\S+)$/i.exec(header ?? "")?.[1];
  return token !== undefined && timingSafeEqual(digest(token), key);
}

/**
 * Serves the MCP tools at /mcp for agents that can't start MarginLoop as a local process.
 *
 * - With a key, every caller must send it.
 * - Without a key, only programs on this computer can connect. That is judged by the network
 *   address, because a caller can put anything in the Host header.
 * - The Host and Origin check applies either way. It stops a web page from reaching a local
 *   MarginLoop through DNS rebinding.
 */
export function registerMcp(app: FastifyInstance, engine: Engine, { allowedHosts = [], apiKey }: McpHttpOptions = {}): void {
  if (apiKey && apiKey.length < MIN_KEY_LENGTH) throw new Error(`MCP_API_KEY must have at least ${MIN_KEY_LENGTH} characters. Create one with: openssl rand -hex 32`);
  if (allowedHosts.length && !apiKey) throw new Error("MCP_ALLOWED_HOSTS opens /mcp to other machines, so MCP_API_KEY must be set too");

  const key = apiKey ? digest(apiKey) : undefined;
  const hosts = [...localhostAllowedHostnames(), ...allowedHosts];
  const onerror = (err: Error) => app.log.warn({ err }, "mcp");
  const handler = createMcpHandler(mcpServerFactory(engine), { onerror });
  const node = toNodeHandler(
    {
      fetch: async (req, options) =>
        hostHeaderValidationResponse(req, hosts) ?? originValidationResponse(req, hosts) ?? handler.fetch(req, options),
    },
    { onerror },
  );

  app.all(
    "/mcp",
    {
      // Runs before the body is read.
      onRequest: async (req, reply) => {
        if (key) {
          if (bearerMatches(req.headers.authorization, key)) return;
          return reply.status(401).header("www-authenticate", 'Bearer realm="marginloop"').send({ error: "Send the MCP key as: Authorization: Bearer <key>" });
        }
        if (LOOPBACK.has(req.raw.socket.remoteAddress ?? "")) return;
        return reply.status(403).send({ error: "/mcp is limited to this computer until MCP_API_KEY is set" });
      },
    },
    async (req, reply) => {
      reply.hijack(); // the MCP handler writes the response itself
      await node(req.raw, reply.raw, req.body);
    },
  );
  app.addHook("onClose", async () => handler.close());
}
