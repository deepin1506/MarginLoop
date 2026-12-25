import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeDrafter } from "../src/drafter/fake";
import { GeminiDrafter, type GenerateContentClient } from "../src/drafter/gemini";
import { loadSystemInstruction } from "../src/drafter/prompt";
import { TICKET_DRAFT_JSON_SCHEMA } from "../src/drafter/types";
import { Engine } from "../src/engine";
import { buildEvidence } from "../src/evidence";
import { checkDraft } from "../src/guardrails";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const engine = new Engine(join(ROOT, "fixtures"));
const evidence = buildEvidence(engine);

/** Stub SDK client: records the request and replies with canned JSON text, like the real API. */
function stubClient(reply: string, modelVersion?: string) {
  const calls: Parameters<GenerateContentClient["generateContent"]>[0][] = [];
  const client = {
    generateContent: async (req: (typeof calls)[number]) => {
      calls.push(req);
      return { text: reply, modelVersion } as Awaited<ReturnType<GenerateContentClient["generateContent"]>>;
    },
  } as GenerateContentClient;
  return { client, calls };
}

describe("GeminiDrafter (stubbed SDK)", () => {
  it("requests structured JSON with the schema, the system prompt and grounded evidence", async () => {
    const good = (await new FakeDrafter().draft(evidence)).raw;
    const { client, calls } = stubClient(JSON.stringify(good));
    const system = loadSystemInstruction(join(ROOT, "prompts"));
    const d = new GeminiDrafter("test-key", "gemini-test", system, { client });

    const res = await d.draft(evidence);

    expect(calls).toHaveLength(1);
    const req = calls[0]!;
    expect(req.model).toBe("gemini-test");
    expect(req.config?.responseMimeType).toBe("application/json");
    expect(req.config?.responseJsonSchema).toBe(TICKET_DRAFT_JSON_SCHEMA);
    expect(req.config?.systemInstruction).toContain("Use ONLY the figures in `allowed_figures`");
    const prompt = String(req.contents);
    for (const o of evidence.sourceOrders) expect(prompt).toContain(o.orderId);
    expect(prompt).toContain("target_min_savings_per_order");

    expect(res.drafter).toEqual({ kind: "gemini", model: "gemini-test" });
    expect(checkDraft(res.raw, evidence).ok).toBe(true);
  });

  it("passes guardrail feedback back to the model on retry", async () => {
    const { client, calls } = stubClient("{}");
    const d = new GeminiDrafter("k", "m", "sys", { client });
    await d.draft(evidence, ["amount \"₹99\" does not match any computed figure"]);
    expect(String(calls[0]!.contents)).toContain("failed validation");
    expect(String(calls[0]!.contents)).toContain("₹99");
  });

  it("turns non-JSON output into a value the guardrails reject", async () => {
    const { client } = stubClient("Sure! Here is your ticket:");
    const res = await new GeminiDrafter("k", "m", "sys", { client }).draft(evidence);
    expect(checkDraft(res.raw, evidence).ok).toBe(false);
  });

  it("records modelVersion when returned and falls back to requested model otherwise", async () => {
    const good = JSON.stringify((await new FakeDrafter().draft(evidence)).raw);
    const redirected = stubClient(good, "gemini-helium-001");
    const res1 = await new GeminiDrafter("k", "gemini-helium", "sys", { client: redirected.client }).draft(evidence);
    expect(res1.drafter).toEqual({ kind: "gemini", model: "gemini-helium-001" });

    const missing = stubClient(good);
    const res2 = await new GeminiDrafter("k", "gemini-helium", "sys", { client: missing.client }).draft(evidence);
    expect(res2.drafter).toEqual({ kind: "gemini", model: "gemini-helium" });
  });
});
