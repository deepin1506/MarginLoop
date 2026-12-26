// Reads the helper's answers in a natural voice, with Azure Speech. Without it, the app uses the device's own voice.
// The text goes to Microsoft only while it's being read. It's never logged here, and the sound is kept only in memory.

import { createHash } from "node:crypto";
import { SPEECH_LANGUAGES, type SpeechLang } from "./speech";

/** The web app sends longer texts in parts, so the first words are heard soon. */
export const MAX_SAY = 600;
const PER_TRY_MS = 8_000;
const MAX_KEPT = 80;
/** About a hundred answers a day, so this app can't use up a free allowance that other work shares. */
export const DAILY_CHARACTERS = 20_000;

/** An MP3. */
export type Say = (text: string, lang: SpeechLang) => Promise<Buffer>;

export interface AzureVoice {
  key: string;
  region: string;
  voice: string;
}
interface SayOptions {
  dailyCharacters?: number;
  fetch?: typeof fetch;
  now?: () => Date;
}

const inXml = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function azureSay({ key, region, voice }: AzureVoice, opts: SayOptions = {}): Say {
  const send = opts.fetch ?? fetch;
  const limit = opts.dailyCharacters ?? DAILY_CHARACTERS;
  const today = () => (opts.now?.() ?? new Date()).toISOString().slice(0, 10);
  const kept = new Map<string, Promise<Buffer>>();
  let day = "";
  let used = 0;

  const make = async (text: string, lang: SpeechLang): Promise<Buffer> => {
    if (day !== today()) [day, used] = [today(), 0];
    if (used + text.length > limit) throw new Error("The natural voice has reached its limit for today");
    used += text.length;
    const code = SPEECH_LANGUAGES[lang];
    const words = voice.startsWith(code) ? inXml(text) : `<lang xml:lang="${code}">${inXml(text)}</lang>`;
    const res = await send(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: { "Ocp-Apim-Subscription-Key": key, "content-type": "application/ssml+xml", "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3", "user-agent": "marginloop" },
      body: `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${code}"><voice name="${inXml(voice)}">${words}</voice></speak>`,
      signal: AbortSignal.timeout(PER_TRY_MS),
    });
    if (!res.ok) throw new Error(`Azure Speech answered ${res.status}`);
    const sound = Buffer.from(await res.arrayBuffer());
    if (sound.length < 500) throw new Error("Azure Speech sent no sound");
    return sound;
  };

  // The same answer is often heard twice, and by several people.
  return (text, lang) => {
    const id = createHash("sha256").update(`${lang}:${text}`).digest("hex");
    let sound = kept.get(id);
    if (!sound) {
      sound = make(text, lang);
      if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
      kept.set(id, sound);
      sound.catch(() => kept.delete(id));
    }
    return sound;
  };
}
