// Times real Gemini calls, so you can pick a model that answers quickly today.
// Sends the demo's own ticket request (synthetic data) once per setup and checks each draft like the app does.
// Usage: GEMINI_API_KEY=... npm run gemini:check   (5 jobs, up to 3 tries each)
import { join } from "node:path";
import { buildUserPrompt, loadPrompt, loadSystemInstruction } from "../apps/server/src/drafter/prompt";
import { TICKET_DRAFT_JSON_SCHEMA } from "../apps/server/src/drafter/types";
import { Engine } from "../apps/server/src/engine";
import { buildEvidence } from "../apps/server/src/evidence";
import { checkDraft } from "../apps/server/src/guardrails";
import { GeminiJson, type Thinking } from "../apps/server/src/llm/gemini-json";
import { toLlmError } from "../apps/server/src/llm/errors";
import type { TryLog } from "../apps/server/src/llm/retry";
import { GeminiMapper } from "../apps/server/src/upload/mapper";
import { readSheet } from "../apps/server/src/upload/read-sheet";
import { readFileSync } from "node:fs";

const ROOT = join(import.meta.dirname, "..");
const PATIENCE_MS = 90_000; // as long as the app waits for one ticket

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("Set GEMINI_API_KEY first (from Google AI Studio → Get API key).");
  process.exit(1);
}

const evidence = buildEvidence(new Engine(join(ROOT, "fixtures")));
const system = loadSystemInstruction(join(ROOT, "prompts"));

async function timed(label: string, model: string, thinking: Thinking, run: (g: GeminiJson) => Promise<string>) {
  let last: TryLog | undefined;
  const started = Date.now();
  const gemini = new GeminiJson(apiKey!, model, { thinking, timeoutMs: PATIENCE_MS, log: (l) => (last = l) });
  let result: string;
  try {
    result = await run(gemini);
  } catch (err) {
    result = `FAILED: ${toLlmError(err, model).message}`;
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1).padStart(5);
  console.log(`${label.padEnd(8)} ${model.padEnd(18)} ${thinking.padEnd(8)} ${seconds} s  tries ${last?.attempt ?? "-"}  ${result}`);
}

const draft = async (g: GeminiJson) => {
  const res = await g.ask({ system, prompt: buildUserPrompt(evidence), schema: TICKET_DRAFT_JSON_SCHEMA, deadline: Date.now() + PATIENCE_MS });
  const check = checkDraft(res.raw, evidence);
  return check.ok ? `OK, passed the number checks (${res.model})` : `answered, but failed the checks: ${check.issues.slice(0, 2).join("; ")}`;
};

console.log("job      model              thinking    time");
await timed("ticket", "gemini-helium", "low", draft);
await timed("ticket", "gemini-helium", "minimal", draft);
await timed("ticket", "gemini-4-hydrogen", "low", draft);
await timed("ticket", "gemini-3.6-flash", "low", draft);

const [tab] = await readSheet("sample.xlsx", readFileSync(join(ROOT, "fixtures", "upload-samples", "sample-september.xlsx")));
await timed("columns", "gemini-4-hydrogen", "low", async (g) => {
  const s = await new GeminiMapper(g, loadPrompt(join(ROOT, "prompts"), "sheet-mapping.system.md")).suggest(tab!);
  const found = Object.values(s.mapping).filter(Boolean).length;
  return s.by.kind === "gemini" ? `OK, matched ${found} of 19 columns` : `FAILED: ${s.notice}`;
});
