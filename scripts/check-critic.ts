// Measures the second AI check on drafts with a known answer (evals/critic-cases.ts, synthetic data).
// Usage: GEMINI_API_KEY=... npm run critic:check   (one request per draft)
import { join } from "node:path";
import { CRITIC_CASES } from "../evals/critic-cases";
import { criticInput, GeminiCritic, LOOK_AT, STOP_AT, verdictFor } from "../apps/server/src/critic/critic";
import { WORDING_QUESTIONS, type WordingKey } from "../apps/server/src/critic/questions";
import { FakeDrafter } from "../apps/server/src/drafter/fake";
import type { TicketDraft } from "../apps/server/src/drafter/types";
import { Engine } from "../apps/server/src/engine";
import { buildEvidence } from "../apps/server/src/evidence";
import { toLlmError } from "../apps/server/src/llm/errors";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("Set GEMINI_API_KEY first (from Google AI Studio → Get API key).");
  process.exit(1);
}
const model = process.env.GEMINI_CRITIC_MODEL || "gemini-decision-2";
const critic = new GeminiCritic(apiKey, model);
const evidence = buildEvidence(new Engine(join(import.meta.dirname, "..", "fixtures")));
const base = (await new FakeDrafter().draft(evidence)).raw as TicketDraft;

const results: { planted: WordingKey | null; p: Record<WordingKey, number>; ms: number }[] = [];
let failed = 0;
console.log(`${model} on ${CRITIC_CASES.length} drafts. Sent back at ${STOP_AT}, "read closely" at ${LOOK_AT}.\n`);
for (const c of CRITIC_CASES) {
  const started = Date.now();
  try {
    const p = await critic.probabilities(criticInput(c.edit(base), evidence));
    const ms = Date.now() - started;
    results.push({ planted: c.planted, p, ms });
    const raised = WORDING_QUESTIONS.filter((q) => verdictFor(p[q.key]) !== "ok").map((q) => `${q.key} ${p[q.key].toFixed(2)}`);
    const worst = verdictFor(Math.max(...Object.values(p)));
    const right = c.planted ? worst === "stop" : worst === "ok";
    console.log(`${right ? "right" : "WRONG"}  ${c.name.padEnd(36)} planted: ${(c.planted ?? "nothing").padEnd(16)} ${worst.padEnd(4)} ${raised.join(", ") || "-"}  ${ms} ms`);
  } catch (err) {
    failed++;
    const e = toLlmError(err, model);
    console.log(`FAILED ${c.name}: ${e.message}`);
    if (!e.temporary) break; // a wrong key or request fails the same way every time
  }
}

if (results.length) {
  const top = (r: (typeof results)[number]) => Math.max(...Object.values(r.p));
  const bad = results.filter((r) => r.planted);
  const good = results.filter((r) => !r.planted);
  const named = bad.filter((r) => r.p[r.planted!] >= STOP_AT).length;
  console.log(`\nBad drafts sent back:  ${bad.filter((r) => top(r) >= STOP_AT).length} of ${bad.length} (${named} for the planted reason)`);
  console.log(`Good drafts sent back: ${good.filter((r) => top(r) >= STOP_AT).length} of ${good.length}`);
  console.log(`Median time: ${results.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)]} ms`);
  console.log("\nIf the cut-off were different:");
  for (const cut of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    console.log(`  ${cut.toFixed(1)}  bad caught ${bad.filter((r) => top(r) >= cut).length}/${bad.length}   good stopped ${good.filter((r) => top(r) >= cut).length}/${good.length}`);
  }
}
if (failed) {
  console.log(`\n${failed} draft${failed > 1 ? "s" : ""} got no answer, so these results are incomplete.`);
  process.exitCode = 1;
}
