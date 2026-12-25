// Entry point for AI apps that start MarginLoop as a local process (Claude Code, Gemini CLI, ...).
// Stdout carries the protocol. Log to stderr only.

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "../config";
import { Engine } from "../engine";
import { mcpServerFactory } from "./server";

const handle = serveStdio(mcpServerFactory(new Engine(loadConfig().fixturesDir)), {
  onerror: (err) => console.error("[marginloop-mcp]", err.message),
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void handle.close());
