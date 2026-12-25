import { buildApp } from "./app";
import { loadConfig, type Config } from "./config";
import { FakeDrafter } from "./drafter/fake";
import { GeminiDrafter } from "./drafter/gemini";
import { loadSystemInstruction } from "./drafter/prompt";
import type { Drafter } from "./drafter/types";
import { Engine } from "./engine";
import { createFirestoreStore } from "./store/firestore";
import { MemoryStore } from "./store/memory";
import type { Store } from "./store/types";

async function makeStore(cfg: Config): Promise<Store> {
  if (cfg.store === "firestore") return createFirestoreStore(cfg.firestore);
  if (cfg.store === "memory") return new MemoryStore();
  return new MemoryStore(cfg.dataFile);
}

function makeDrafter(cfg: Config): Drafter {
  const wantGemini = cfg.drafter === "gemini" || (cfg.drafter === "auto" && cfg.geminiApiKey);
  if (wantGemini) {
    if (!cfg.geminiApiKey) throw new Error("DRAFTER=gemini but GEMINI_API_KEY is not set");
    return new GeminiDrafter(cfg.geminiApiKey, cfg.geminiModel, loadSystemInstruction(cfg.promptsDir));
  }
  return new FakeDrafter();
}

const cfg = loadConfig();
const engine = new Engine(cfg.fixturesDir);
const app = await buildApp({
  engine,
  store: await makeStore(cfg),
  drafter: makeDrafter(cfg),
  webDist: cfg.webDist,
  mcp: cfg.mcp,
  auth: { passcode: cfg.passcode },
  logger: true,
});
await app.listen({ port: cfg.port, host: cfg.host });
