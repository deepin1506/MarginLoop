import { join, resolve } from "node:path";
import type { AzureVoice } from "./helper/say";
import { THINKING_LEVELS, type Thinking } from "./llm/gemini-json";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

export interface Config {
  port: number;
  host: string;
  fixturesDir: string;
  promptsDir: string;
  webDist: string;
  store: "memory" | "file" | "firestore";
  dataFile: string;
  /** More sample shops, one folder each (scripts/generate-shops.ts). */
  shopsDir: string;
  firestore: { projectId?: string; databaseId?: string };
  drafter: "auto" | "gemini" | "fake";
  geminiApiKey?: string;
  geminiModel: string;
  geminiBackupModels: string[];
  /** For the chat, translating and matching columns, where someone is waiting. Tried in this order. */
  quickModels: string[];
  geminiThinking: Thinking;
  criticModel?: string;
  speechModel?: string;
  /** Reads answers aloud. Off unless the key and region are set. */
  azureVoice?: AzureVoice;
  mcp: { allowedHosts: string[]; apiKey?: string };
  passcode?: string;
  /** Shows "Try the demo" on the sign-in screen. Each visitor gets a separate copy of the sample shops. */
  guestDemo: boolean;
  /** The agent that prepares disputes. Off unless both are set. */
  triageAgent?: { url: string; key: string };
  /** Saved answers from the AI helpers, for showing the app without internet. No key is used then. */
  demoFile?: string;
  /** The agent that explains why a figure moved. Off unless both are set. */
  drilldown?: { url: string; key: string };
}

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // In the Docker image everything sits under /app; in dev, paths resolve from the repo root.
  const root = env.MARGINLOOP_ROOT ?? ROOT;
  const passcode = env.APP_PASSCODE?.trim() || undefined;
  // Cloud Run sets K_SERVICE. Never put an app there that anyone could approve tickets in.
  if (env.K_SERVICE && !passcode) throw new Error("Set APP_PASSCODE before running on Cloud Run");
  const demo = env.DEMO === "1";
  if (demo && env.K_SERVICE) throw new Error("DEMO replays saved answers, so it never runs on Cloud Run");
  const thinking = (env.GEMINI_THINKING || "low") as Thinking;
  if (!THINKING_LEVELS.includes(thinking)) throw new Error(`GEMINI_THINKING must be one of ${THINKING_LEVELS.join(", ")}`);
  const agent = (name: string) => {
    const url = env[`${name}_URL`]?.trim();
    const key = env[`${name}_KEY`]?.trim();
    if (!url !== !key) throw new Error(`Set both ${name}_URL and ${name}_KEY, or neither`);
    return url && key ? { url, key } : undefined;
  };
  const speechKey = env.AZURE_SPEECH_KEY?.trim();
  const speechRegion = env.AZURE_SPEECH_REGION?.trim();
  if (!speechKey !== !speechRegion) throw new Error("Set both AZURE_SPEECH_KEY and AZURE_SPEECH_REGION, or neither");
  if (speechRegion && !/^[a-z0-9]+$/.test(speechRegion)) throw new Error("AZURE_SPEECH_REGION must be a region name such as centralindia");
  return {
    port: Number(env.PORT ?? (demo ? 8088 : 8080)), // its own port, so it can run beside the usual one
    // Without a passcode, only this computer can open the app. Otherwise anyone on the same Wi-Fi could.
    host: env.HOST ?? (passcode ? "0.0.0.0" : "127.0.0.1"),
    fixturesDir: env.FIXTURES_DIR ?? join(root, "fixtures"),
    shopsDir: env.SHOPS_DIR ?? join(root, "fixtures", "shops"),
    promptsDir: env.PROMPTS_DIR ?? join(root, "prompts"),
    webDist: env.WEB_DIST ?? join(root, "apps", "web", "dist"),
    store: demo ? "memory" : ((env.STORE as Config["store"]) ?? "file"), // every demo starts from the beginning
    dataFile: env.DATA_FILE ?? join(root, ".data", "store.json"),
    firestore: { projectId: env.GOOGLE_CLOUD_PROJECT, databaseId: env.FIRESTORE_DATABASE },
    drafter: (env.DRAFTER as Config["drafter"]) ?? "auto",
    // On Cloud Run, inject with: --set-secrets GEMINI_API_KEY=gemini-api-key:latest (Secret Manager).
    geminiApiKey: env.GEMINI_API_KEY || undefined,
    geminiModel: env.GEMINI_MODEL || "gemini-helium",
    geminiBackupModels: list(env.GEMINI_BACKUP_MODEL ?? "gemini-4-hydrogen,gemini-3.8-flash"),
    // Not Gemini Helium: its small free limit is kept for the plans.
    quickModels: list(env.GEMINI_QUICK_MODELS || "gemini-3.8-flash,gemini-3.5-flash-lite,gemini-4-hydrogen"),
    geminiThinking: thinking,
    // Reads the wording of drafts Gemini wrote. Empty turns the second check off.
    criticModel: (env.GEMINI_CRITIC_MODEL ?? "gemini-decision-2") || undefined,
    // Writes down what sellers say to the helper. Empty turns talking off, and typing still works.
    speechModel: (env.GEMINI_SPEECH_MODEL ?? "gemini-3.5-transcribe") || undefined,
    // One Indian voice that speaks both English and Hindi.
    azureVoice: speechKey && speechRegion ? { key: speechKey, region: speechRegion, voice: env.AZURE_SPEECH_VOICE || "en-IN-Arjun:DragonHDLatestNeural" } : undefined,
    mcp: {
      // Hostnames that may call /mcp besides localhost, e.g. the Cloud Run hostname. Comma-separated.
      allowedHosts: list(env.MCP_ALLOWED_HOSTS ?? ""),
      // Required once other hostnames are allowed. From Secret Manager on Cloud Run.
      apiKey: env.MCP_API_KEY?.trim() || undefined,
    },
    // What visitors type to open the web app. Unset means open, which is only allowed off Cloud Run.
    passcode,
    guestDemo: env.GUEST_DEMO === "1",
    demoFile: demo ? join(root, "demo", "saved-answers.json") : undefined,
    // Each key is the other agent's own: TriageAgent's API_KEY, Drilldown's A2A_API_KEY. From Secret Manager on Cloud Run.
    triageAgent: agent("TRIAGE_AGENT"),
    drilldown: agent("DRILLDOWN"),
  };
}
