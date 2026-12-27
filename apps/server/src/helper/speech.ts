// Turns a seller's spoken question into text, with Gemini. The recording is only passed on: it's never saved or logged,
// and Google is asked not to store it either.

import { LlmError } from "../llm/errors";
import { withRetries, type RetryClock, type TryLog } from "../llm/retry";

/** The web app always sends the same kind of recording: 16-bit WAV, one channel, 16,000 samples a second. */
const RATE = 16_000;
const HEADER = 44;
/** A little more than the web app records, so a full recording is never turned away. */
export const MAX_SECONDS = 25;
export const MAX_AUDIO_BYTES = HEADER + MAX_SECONDS * RATE * 2;
export const MAX_QUESTION = 300;

export const SPEECH_LANGUAGES = { en: "en-IN", hi: "hi-IN" } as const;
export type SpeechLang = keyof typeof SPEECH_LANGUAGES;
export const isSpeechLang = (x: unknown): x is SpeechLang => typeof x === "string" && Object.hasOwn(SPEECH_LANGUAGES, x);

/** Empty when nothing was said. */
export type Transcribe = (wav: Buffer, lang: SpeechLang) => Promise<string>;

/** Turns away anything that isn't a short recording from the app, before it goes anywhere. */
export function isRecording(b: Buffer): boolean {
  return (
    b.length > HEADER && b.length <= MAX_AUDIO_BYTES && b.length % 2 === 0 &&
    b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 16) === "WAVEfmt " &&
    b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 && b.readUInt32LE(24) === RATE && b.readUInt16LE(34) === 16 &&
    b.toString("latin1", 36, 40) === "data" && b.readUInt32LE(40) === b.length - HEADER
  );
}

const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const PER_TRY_MS = 15_000;
const TOTAL_MS = 40_000;
const ASK = "Write down exactly what is said in this recording, in the language and script it's spoken in. Write nothing else. If nobody speaks, write nothing.";

export interface SpeechOptions {
  /** A general model for when the speech model is busy or this key can't use it. It needs to be told what to do. */
  backupModel?: string;
  fetch?: typeof fetch;
  clock?: RetryClock;
  log?: (entry: TryLog) => void;
}

interface Interaction {
  steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
}

export function geminiSpeech(apiKey: string, model: string, opts: SpeechOptions = {}): Transcribe {
  const send = opts.fetch ?? fetch;
  const ask = async (use: string, wav: Buffer, lang: SpeechLang, signal: AbortSignal): Promise<string> => {
    const audio = { type: "audio", data: wav.toString("base64"), mime_type: "audio/wav" };
    // Sellers mix English words into every language, so English is always a second choice.
    const codes = [...new Set([SPEECH_LANGUAGES[lang], SPEECH_LANGUAGES.en])];
    const res = await send(URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model: use,
        store: false,
        ...(use === model ? { input: [audio], generation_config: { transcription_config: { language_codes: codes } } } : { input: [{ type: "text", text: ASK }, audio] }),
      }),
      signal,
    });
    if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
    const answer = (await res.json()) as Interaction;
    return (answer.steps ?? [])
      .filter((s) => s.type === "model_output")
      .flatMap((s) => s.content ?? [])
      .map((c) => (c.type === "text" ? (c.text ?? "") : ""))
      .join("");
  };

  return async (wav, lang) => {
    const deadline = (opts.clock?.now() ?? Date.now()) + TOTAL_MS;
    let last: unknown;
    for (const use of [...new Set([model, opts.backupModel ?? model])]) {
      try {
        const text = await withRetries((signal) => ask(use, wav, lang, signal), { models: [use], maxTries: 2, perTryMs: PER_TRY_MS, deadline, clock: opts.clock, log: opts.log });
        return text.replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION);
      } catch (err) {
        if (err instanceof LlmError && err.kind === "auth") throw err; // the same key would be refused again
        last = err;
      }
    }
    throw last;
  };
}
