import { GeminiJson, type GeminiOptions } from "../llm/gemini-json";
import { buildUserPrompt } from "./prompt";
import { TICKET_DRAFT_JSON_SCHEMA, type Drafter, type DraftOptions, type DraftResult, type EvidencePack } from "./types";

export type { GenerateContentClient } from "../llm/gemini-json";

export class GeminiDrafter implements Drafter {
  readonly kind = "gemini" as const;
  private readonly gemini: GeminiJson;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly systemInstruction: string,
    opts: GeminiOptions = {},
  ) {
    this.gemini = new GeminiJson(apiKey, model, opts);
  }

  async draft(evidence: EvidencePack, feedback?: string[], opts: DraftOptions = {}): Promise<DraftResult> {
    const { raw, model } = await this.gemini.ask({
      system: this.systemInstruction,
      prompt: buildUserPrompt(evidence, feedback),
      schema: TICKET_DRAFT_JSON_SCHEMA,
      deadline: opts.deadline,
    });
    return { raw, drafter: { kind: this.kind, model } };
  }
}
