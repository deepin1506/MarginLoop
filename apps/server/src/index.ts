import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { A2AAgent, type AgentError } from "./agents/a2a-client";
import { buildApp } from "./app";
import { loadConfig, type Config } from "./config";
import { demoDeps } from "./demo";
import { GeminiCritic, type Critic } from "./critic/critic";
import { FakeDrafter } from "./drafter/fake";
import { FallbackDrafter } from "./drafter/fallback";
import { GeminiDrafter } from "./drafter/gemini";
import { loadPrompt, loadSystemInstruction } from "./drafter/prompt";
import type { Drafter } from "./drafter/types";
import { Engine } from "./engine";
import { geminiAgent } from "./helper/agent";
import type { HelperDeps } from "./helper/routes";
import { azureSay } from "./helper/say";
import { geminiSpeech } from "./helper/speech";
import { geminiTopic } from "./helper/topics";
import { GeminiJson, type GeminiOptions } from "./llm/gemini-json";
import { QuickGemini, type Resting } from "./llm/quick-gemini";
import { TICKET_MAX_TRIES, TICKET_PER_TRY_MS, type TryLog } from "./llm/retry";
import { openFirestore } from "./store/firestore";
import { MemoryStore } from "./store/memory";
import type { Store } from "./store/types";
import { geminiSentences, type TranslateSentences } from "./translate";
import { GeminiMapper, NameMapper, type SheetMapper } from "./upload/mapper";

/** Every sample shop keeps its plans, tickets and complaints apart from the others'. "" is the first shop. */
async function makeStores(cfg: Config): Promise<(shop: string) => Store> {
  if (cfg.store === "firestore") {
    const open = await openFirestore(cfg.firestore);
    return (shop) => open(shop ? `marginloop_${shop}` : "marginloop");
  }
  if (cfg.store === "memory") return () => new MemoryStore();
  return (shop) => new MemoryStore(shop ? cfg.dataFile.replace(/(\.json)?$/, `-${shop}.json`) : cfg.dataFile);
}

const shopsIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => existsSync(join(dir, name, "manifest.json"))).sort() : []);

/** Gemini settings when it should be used, otherwise undefined. */
function geminiKey(cfg: Config): string | undefined {
  if (cfg.drafter === "gemini" && !cfg.geminiApiKey) throw new Error("DRAFTER=gemini but GEMINI_API_KEY is not set");
  return cfg.drafter === "fake" ? undefined : cfg.geminiApiKey;
}

const logTry = (entry: TryLog) => console.log(JSON.stringify({ msg: "gemini call", ...entry }));
const geminiOptions = (cfg: Config): GeminiOptions => ({ backupModel: cfg.geminiBackupModels, thinking: cfg.geminiThinking, log: logTry });

function makeMapper(cfg: Config): SheetMapper {
  const key = geminiKey(cfg);
  if (!key) return new NameMapper();
  return new GeminiMapper(quickGemini(cfg, key), loadPrompt(cfg.promptsDir, "sheet-mapping.system.md"));
}

const resting: Resting = new Map();
/** In a conversation, ten seconds of silence is long. Translating a whole plan may take a little more. */
const CHAT_PER_TRY_MS = 10_000;
function quickGemini(cfg: Config, key: string, perTryMs = 20_000): QuickGemini {
  const models = cfg.quickModels.map((name) => ({ name, gemini: new GeminiJson(key, name, { thinking: cfg.geminiThinking, log: logTry, maxTries: 1, timeoutMs: perTryMs }) }));
  return new QuickGemini(models, perTryMs, resting);
}

function makeTranslate(cfg: Config): TranslateSentences | undefined {
  const key = geminiKey(cfg);
  return key ? geminiSentences(quickGemini(cfg, key), loadPrompt(cfg.promptsDir, "translate.system.md")) : undefined;
}

function makeHelper(cfg: Config): HelperDeps {
  const say = cfg.azureVoice && azureSay(cfg.azureVoice);
  const key = geminiKey(cfg);
  if (!key) return { say };
  return {
    say,
    transcribe: cfg.speechModel ? geminiSpeech(key, cfg.speechModel, { backupModel: cfg.quickModels[0], log: logTry }) : undefined,
    agent: geminiAgent(quickGemini(cfg, key, CHAT_PER_TRY_MS), loadPrompt(cfg.promptsDir, "helper-agent.system.md")),
    findTopic: geminiTopic(quickGemini(cfg, key, CHAT_PER_TRY_MS), loadPrompt(cfg.promptsDir, "helper-topic.system.md")),
  };
}

function makeDrafter(cfg: Config): Drafter {
  const key = geminiKey(cfg);
  if (!key) return new FakeDrafter();
  const opts = { ...geminiOptions(cfg), timeoutMs: TICKET_PER_TRY_MS, maxTries: TICKET_MAX_TRIES };
  return new FallbackDrafter(new GeminiDrafter(key, cfg.geminiModel, loadSystemInstruction(cfg.promptsDir), opts), new FakeDrafter());
}

function makeCritic(cfg: Config): Critic | undefined {
  const key = geminiKey(cfg);
  return key && cfg.criticModel ? new GeminiCritic(key, cfg.criticModel, { log: logTry }) : undefined;
}

const cfg = loadConfig();
const engine = new Engine(cfg.fixturesDir);
const helper = cfg.demoFile ? {} : makeHelper(cfg);
const agents = {
  triageAgent: cfg.triageAgent && new A2AAgent({ name: "TriageAgent", ...cfg.triageAgent }),
  // Its host needs about a minute to wake it up, so it gets a little longer than the others.
  drilldown: cfg.drilldown && new A2AAgent({ name: "Drilldown", ...cfg.drilldown, wakeMs: 110_000 }),
};
const online = () => ({
  drafter: makeDrafter(cfg),
  critic: makeCritic(cfg),
  mapper: makeMapper(cfg),
  translate: makeTranslate(cfg),
  helper,
  ...agents,
});
const storeOf = await makeStores(cfg);
const app = await buildApp({
  engine,
  store: storeOf(""),
  shops: shopsIn(cfg.shopsDir).map((id) => ({ id, engine: new Engine(join(cfg.shopsDir, id)), store: storeOf(id) })),
  ...(cfg.demoFile ? demoDeps(cfg.demoFile) : online()),
  webDist: cfg.webDist,
  mcp: cfg.mcp,
  auth: { passcode: cfg.passcode, demo: cfg.guestDemo },
  logger: !cfg.demoFile,
});
await app.listen({ port: cfg.port, host: cfg.host });
if (cfg.demoFile) console.log(`\nMarginLoop demo, no internet needed: http://localhost:${cfg.port}\n  The numbers are calculated now. What the AI helpers say was saved earlier, and is marked.\n  Stop it with Ctrl+C. Each start begins from the first screen.\n`);
else console.log(
  `\nMarginLoop: http://localhost:${cfg.port}\n  Speaking to it: ${helper.transcribe ? "on" : "OFF, because GEMINI_API_KEY isn't set"}\n  Reading aloud: ${helper.say ? "natural voice" : "the device's own voice"}\n  TriageAgent: ${agents.triageAgent ? "waking it up" : "not connected"}\n  Drilldown: ${agents.drilldown ? "waking it up" : "not connected"}\n`,
);
// Their hosts put them to sleep, and waking takes up to a minute. Done now, the seller doesn't wait for it later.
if (!cfg.demoFile)
  for (const [name, agent] of [["TriageAgent", agents.triageAgent], ["Drilldown", agents.drilldown]] as const)
    agent?.wake().then(
      () => console.log(`  ✓ ${name} is awake`),
      (err: AgentError) => console.log(`  ✗ ${name}: ${err.message}${err.status ? ` (its host answered ${err.status})` : ""}`),
    );
