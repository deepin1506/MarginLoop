import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

export interface Config {
  port: number;
  host: string;
  fixturesDir: string;
  promptsDir: string;
  webDist: string;
  store: "memory" | "file" | "firestore";
  dataFile: string;
  firestore: { projectId?: string; databaseId?: string };
  drafter: "auto" | "gemini" | "fake";
  geminiApiKey?: string;
  geminiModel: string;
  mcp: { allowedHosts: string[]; apiKey?: string };
  passcode?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // In the Docker image everything sits under /app; in dev, paths resolve from the repo root.
  const root = env.MARGINLOOP_ROOT ?? ROOT;
  const passcode = env.APP_PASSCODE?.trim() || undefined;
  // Cloud Run sets K_SERVICE. Never put an app there that anyone could approve tickets in.
  if (env.K_SERVICE && !passcode) throw new Error("Set APP_PASSCODE before running on Cloud Run");
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? "0.0.0.0",
    fixturesDir: env.FIXTURES_DIR ?? join(root, "fixtures"),
    promptsDir: env.PROMPTS_DIR ?? join(root, "prompts"),
    webDist: env.WEB_DIST ?? join(root, "apps", "web", "dist"),
    store: (env.STORE as Config["store"]) ?? "file",
    dataFile: env.DATA_FILE ?? join(root, ".data", "store.json"),
    firestore: { projectId: env.GOOGLE_CLOUD_PROJECT, databaseId: env.FIRESTORE_DATABASE },
    drafter: (env.DRAFTER as Config["drafter"]) ?? "auto",
    // On Cloud Run, inject with: --set-secrets GEMINI_API_KEY=gemini-api-key:latest (Secret Manager).
    geminiApiKey: env.GEMINI_API_KEY || undefined,
    geminiModel: env.GEMINI_MODEL ?? "gemini-3.6-flash",
    mcp: {
      // Hostnames that may call /mcp besides localhost, e.g. the Cloud Run hostname. Comma-separated.
      allowedHosts: (env.MCP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
      // Required once other hostnames are allowed. From Secret Manager on Cloud Run.
      apiKey: env.MCP_API_KEY?.trim() || undefined,
    },
    // What visitors type to open the web app. Unset means open, which is only allowed off Cloud Run.
    passcode,
  };
}
