import { GoogleGenAI } from "@google/genai";
import { withRetries, type RetryClock, type TryLog } from "./retry";

/** The slice of the SDK we use, so tests can pass a stub client instead of calling the API. */
export type GenerateContentClient = Pick<GoogleGenAI["models"], "generateContent">;

export interface GeminiOptions {
  client?: GenerateContentClient;
  timeoutMs?: number;
  clock?: RetryClock;
  log?: (entry: TryLog) => void;
}

export interface JsonRequest {
  system: string;
  prompt: string;
  schema: unknown;
  temperature?: number;
  deadline?: number;
}

/** One structured-output call to Gemini, with the shared retry rules. */
export class GeminiJson {
  private readonly models: GenerateContentClient;

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly opts: GeminiOptions = {},
  ) {
    this.models = opts.client ?? new GoogleGenAI({ apiKey }).models;
  }

  async ask(req: JsonRequest): Promise<{ raw: unknown; model: string }> {
    const res = await withRetries(
      (abortSignal) =>
        this.models.generateContent({
          model: this.model,
          contents: req.prompt,
          config: {
            systemInstruction: req.system,
            responseMimeType: "application/json",
            responseJsonSchema: req.schema,
            temperature: req.temperature ?? 0.2,
            abortSignal,
          },
        }),
      {
        model: this.model,
        deadline: req.deadline,
        perTryMs: this.opts.timeoutMs,
        clock: this.opts.clock,
        log: this.opts.log,
        usage: (r: Awaited<ReturnType<GenerateContentClient["generateContent"]>>) => ({
          inputTokens: r.usageMetadata?.promptTokenCount,
          outputTokens: r.usageMetadata?.candidatesTokenCount,
        }),
      },
    );
    const text = res.text ?? "";
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = { _unparseable: text.slice(0, 500) };
    }
    return { raw, model: res.modelVersion || this.model };
  }
}
