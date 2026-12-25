import { GoogleGenAI } from "@google/genai";
import { buildUserPrompt } from "./prompt";
import { TICKET_DRAFT_JSON_SCHEMA, type Drafter, type DraftResult, type EvidencePack } from "./types";

/** The slice of the SDK we use, so tests can pass a stub client instead of calling the API. */
export type GenerateContentClient = Pick<GoogleGenAI["models"], "generateContent">;

export class GeminiDrafter implements Drafter {
  readonly kind = "gemini" as const;
  private readonly models: GenerateContentClient;
  private readonly timeoutMs: number;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly systemInstruction: string,
    opts: { timeoutMs?: number; client?: GenerateContentClient } = {},
  ) {
    this.models = opts.client ?? new GoogleGenAI({ apiKey }).models;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  async draft(evidence: EvidencePack, feedback?: string[]): Promise<DraftResult> {
    const res = await this.models.generateContent({
      model: this.model,
      contents: buildUserPrompt(evidence, feedback),
      config: {
        systemInstruction: this.systemInstruction,
        responseMimeType: "application/json",
        responseJsonSchema: TICKET_DRAFT_JSON_SCHEMA,
        temperature: 0.2,
        abortSignal: AbortSignal.timeout(this.timeoutMs),
      },
    });
    const text = res.text ?? "";
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = { _unparseable: text.slice(0, 500) };
    }
    return { raw, drafter: { kind: this.kind, model: res.modelVersion || this.model } };
  }
}
