import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, hostHeaderValidationResponse, localhostAllowedHostnames, originValidationResponse } from "@modelcontextprotocol/server";
import type { FastifyInstance } from "fastify";
import type { Engine } from "../engine";
import { mcpServerFactory } from "./server";

/**
 * Serves the same tools at /mcp for agents on other machines. Only localhost can reach it until
 * more hostnames are allowed (MCP_ALLOWED_HOSTS). The check stops a web page from reaching a local
 * MarginLoop through DNS rebinding. It is not a login: add one before exposing real seller data.
 */
export function registerMcp(app: FastifyInstance, engine: Engine, extraHosts: string[] = []): void {
  const hosts = [...localhostAllowedHostnames(), ...extraHosts];
  const onerror = (err: Error) => app.log.warn({ err }, "mcp");
  const handler = createMcpHandler(mcpServerFactory(engine), { onerror });
  const node = toNodeHandler(
    {
      fetch: async (req, options) =>
        hostHeaderValidationResponse(req, hosts) ?? originValidationResponse(req, hosts) ?? handler.fetch(req, options),
    },
    { onerror },
  );

  app.all("/mcp", async (req, reply) => {
    reply.hijack(); // the MCP handler writes the response itself
    await node(req.raw, reply.raw, req.body);
  });
  app.addHook("onClose", async () => handler.close());
}
