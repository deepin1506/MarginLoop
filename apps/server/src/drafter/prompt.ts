import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidencePack } from "./types";

const FALLBACK_SYSTEM = "You write short internal trial proposals. Use only the figures provided. Return JSON matching the schema.";

/** Loaded from prompts/ticket-draft.system.md so it can be refined in Google AI Studio and pasted back. */
export function loadSystemInstruction(promptsDir: string): string {
  const p = join(promptsDir, "ticket-draft.system.md");
  return existsSync(p) ? readFileSync(p, "utf8").trim() : FALLBACK_SYSTEM;
}

export const loadPrompt = (promptsDir: string, file: string): string => readFileSync(join(promptsDir, file), "utf8").trim();

export function buildUserPrompt(e: EvidencePack, feedback?: string[]): string {
  const payload = {
    task: "Draft a trial proposal ticket for moving eligible single-unit orders to the smaller box.",
    seller: e.seller,
    sku: e.sku,
    periods: e.periods,
    top_profit_drivers: e.drivers,
    forecast: e.forecast,
    trial_design: e.trialDesign,
    success_target: e.target,
    source_orders: e.sourceOrders,
    allowed_figures: e.allowedFigures,
  };
  let prompt = "Evidence (computed by the application, treat as ground truth):\n```json\n" + JSON.stringify(payload, null, 2) + "\n```";
  if (feedback?.length) {
    prompt +=
      "\n\nYour previous draft failed validation. Fix every issue and return the full JSON again:\n- " + feedback.join("\n- ");
  }
  return prompt;
}
