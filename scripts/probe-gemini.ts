// Finds out why Gemini takes long to write a ticket. Streams the same request in three shapes, twice each,
// and shows when the first words arrived, so waiting in a queue can be told apart from slow writing.
// Sends only the synthetic demo data. The two models run side by side.
// Usage: GEMINI_API_KEY=... npm run gemini:probe   (12 calls, up to 6 minutes)
import { join } from "node:path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { buildUserPrompt, loadSystemInstruction } from "../apps/server/src/drafter/prompt";
import { TICKET_DRAFT_JSON_SCHEMA } from "../apps/server/src/drafter/types";
import { Engine } from "../apps/server/src/engine";
import { buildEvidence } from "../apps/server/src/evidence";
import { checkDraft } from "../apps/server/src/guardrails";
import { toLlmError } from "../apps/server/src/llm/errors";

const PATIENCE_MS = 60_000;
const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("Set GEMINI_API_KEY first (from Google AI Studio → Get API key).");
  process.exit(1);
}

const ROOT = join(import.meta.dirname, "..");
const evidence = buildEvidence(new Engine(join(ROOT, "fixtures")));
const system = loadSystemInstruction(join(ROOT, "prompts"));
const prompt = buildUserPrompt(evidence);

/** The same schema without list lengths. The app checks those itself. */
const withoutLimits = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(withoutLimits);
  if (typeof node !== "object" || node === null) return node;
  return Object.fromEntries(Object.entries(node).filter(([k]) => k !== "minItems" && k !== "maxItems").map(([k, v]) => [k, withoutLimits(v)]));
};

const SHAPES: { name: string; schema?: unknown; prompt: string }[] = [
  { name: "schema as now", schema: TICKET_DRAFT_JSON_SCHEMA, prompt },
  { name: "no list limits", schema: withoutLimits(TICKET_DRAFT_JSON_SCHEMA), prompt },
  { name: "schema in text", prompt: `${prompt}\n\nReturn JSON that follows this schema:\n${JSON.stringify(TICKET_DRAFT_JSON_SCHEMA)}` },
];

const models = new GoogleGenAI({ apiKey }).models;
const secs = (ms: number | undefined) => (ms === undefined ? "    –" : (ms / 1000).toFixed(1).padStart(5));

async function probe(model: string, shape: (typeof SHAPES)[number]) {
  const started = Date.now();
  const signal = AbortSignal.timeout(PATIENCE_MS);
  let first: number | undefined;
  let text = "";
  let thought = 0;
  let written = 0;
  let result: string;
  try {
    const stream = await models.generateContentStream({
      model,
      contents: shape.prompt,
      config: {
        systemInstruction: system,
        responseMimeType: "application/json",
        ...(shape.schema ? { responseJsonSchema: shape.schema } : {}),
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        abortSignal: signal,
      },
    });
    for await (const chunk of stream) {
      if (chunk.text) first ??= Date.now() - started;
      text += chunk.text ?? "";
      thought = chunk.usageMetadata?.thoughtsTokenCount ?? thought;
      written = chunk.usageMetadata?.candidatesTokenCount ?? written;
    }
    const check = checkDraft(JSON.parse(text), evidence);
    result = check.ok ? "OK, passed the checks" : `failed the checks: ${check.issues[0]}`;
  } catch (err) {
    result = signal.aborted ? "gave up after 60 s" : err instanceof SyntaxError ? "answer wasn't complete JSON" : `FAILED: ${toLlmError(err, model).message}`;
  }
  console.log(
    `${model.padEnd(18)} ${shape.name.padEnd(15)} ${secs(first)} s   ${secs(Date.now() - started)} s   ${String(thought).padStart(6)}  ${String(written).padStart(6)}  ${String(text.length).padStart(6)}  ${result}`,
  );
}

console.log("model              request         first words   total   thinking written   chars  result");
await Promise.all(
  ["gemini-helium", "gemini-4-hydrogen"].map(async (model) => {
    for (let round = 0; round < 2; round++) for (const shape of SHAPES) await probe(model, shape);
  }),
);
console.log("Done.");
