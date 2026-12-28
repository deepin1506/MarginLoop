import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { withRetries, type RetryClock, type TryLog } from "./retry";

/** The slice of the SDK we use, so tests can pass a stub client instead of calling the API. */
export type GenerateContentClient = Pick<GoogleGenAI["models"], "generateContent">;

export const THINKING_LEVELS = ["minimal", "low", "medium", "high"] as const;
export type Thinking = (typeof THINKING_LEVELS)[number];

export interface GeminiOptions {
  /** Used in turn when the main model is busy, over its limit or too slow. */
  backupModel?: string | string[];
  /** Gemini 4 thinks at "high" unless told otherwise, which is slow. Code checks every figure, so "low" is enough. */
  thinking?: Thinking;
  client?: GenerateContentClient;
  timeoutMs?: number;
  maxTries?: number;
  clock?: RetryClock;
  log?: (entry: TryLog) => void;
}

export interface JsonRequest {
  system: string;
  prompt: string;
  schema: unknown;
  deadline?: number;
}

/** One structured-output call to Gemini, with the shared retry rules. */
export class GeminiJson {
  private readonly client: GenerateContentClient;
  private readonly models: string[];

  constructor(
    apiKey: string,
    readonly model: string,
    private readonly opts: GeminiOptions = {},
  ) {
    this.client = opts.client ?? new GoogleGenAI({ apiKey }).models;
    this.models = [...new Set([model, ...[opts.backupModel ?? []].flat()])];
  }

  async ask(req: JsonRequest): Promise<{ raw: unknown; model: string }> {
    const thinking = this.opts.thinking ?? "low";
    let answeredBy = this.model;
    const res = await withRetries(
      (abortSignal, model) => {
        answeredBy = model;
        return this.client.generateContent({
          model,
          contents: req.prompt,
          config: {
            systemInstruction: req.system,
            responseMimeType: "application/json",
            responseJsonSchema: req.schema,
            // No temperature: Gemini 4 ignores it, and Google says to leave it out.
            thinkingConfig: { thinkingLevel: ThinkingLevel[thinking.toUpperCase() as Uppercase<Thinking>] },
            abortSignal,
          },
        });
      },
      {
        models: this.models,
        deadline: req.deadline,
        perTryMs: this.opts.timeoutMs,
        maxTries: this.opts.maxTries,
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
    return { raw, model: res.modelVersion || answeredBy };
  }
}
