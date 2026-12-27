// The microphone and reading aloud. Recording starts only from a tap, and stops by itself when the seller stops talking.

import { useSyncExternalStore } from "react";
import { currentLang, t } from "./i18n";

/** Gemini's speech model takes this everywhere, while browsers each record their own format. */
export const RATE = 16_000;
export const MAX_SECONDS = 20;

/** One channel of sound at 16,000 samples a second. Averages the samples in between, which is plenty for speech. */
export function resample(sound: Float32Array, from: number, to = RATE): Float32Array {
  if (from <= to) {
    const out = new Float32Array(Math.floor((sound.length * to) / from));
    for (let i = 0; i < out.length; i++) out[i] = sound[Math.min(sound.length - 1, Math.floor((i * from) / to))]!;
    return out;
  }
  const step = from / to;
  const out = new Float32Array(Math.floor(sound.length / step));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(sound.length, Math.max(start + 1, Math.floor((i + 1) * step)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += sound[j]!;
    out[i] = sum / (end - start);
  }
  return out;
}

/** A 16-bit WAV file. */
export function toWav(sound: Float32Array, rate = RATE): ArrayBuffer {
  const file = new ArrayBuffer(44 + sound.length * 2);
  const v = new DataView(file);
  const word = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  v.setUint32(4, file.byteLength - 8, true);
  word(8, "WAVE");
  word(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  word(36, "data");
  v.setUint32(40, sound.length * 2, true);
  sound.forEach((x, i) => v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, x)) * 32_767), true));
  return file;
}

const QUIET_MS = 1500;
const NOTHING_MS = 8000;

/** Decides when the seller has finished, from how loud each moment is. Learns how noisy the shop is as it goes. */
export class Listener {
  heard = false;
  private floor = Infinity;
  private quietSince: number | null = null;
  /** True once it's time to stop. */
  hear(loudness: number, atMs: number): boolean {
    this.floor = Math.min(loudness, this.floor * 1.01 + 0.00001);
    // Never above 0.05, because someone who talks from the first moment would otherwise pass for the noise of the shop.
    const talking = loudness > Math.max(0.012, Math.min(this.floor * 3, 0.05));
    if (talking) {
      this.heard = true;
      this.quietSince = null;
    } else this.quietSince ??= atMs;
    if (atMs >= MAX_SECONDS * 1000) return true;
    return this.heard ? this.quietSince !== null && atMs - this.quietSince >= QUIET_MS : atMs >= NOTHING_MS;
  }
}

/** Something the seller can fix, in words they can act on. */
export class VoiceError extends Error {}

export interface Recording {
  /** Stops now and keeps what was said. */
  finish: () => void;
  /** Stops now and throws it away. */
  cancel: () => void;
  /** The WAV file, or null when nothing was said or it was cancelled. */
  sound: Promise<ArrayBuffer | null>;
  /** What the browser itself made out, once it has caught up with the end. Empty where it can't do that. */
  words: Promise<string>;
}

interface Hearing {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onend: (() => void) | null;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  start: (track?: MediaStreamTrack) => void;
  stop: () => void;
}

interface HearingClass {
  new (): Hearing;
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (o: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
}
const hearingClass = () => (window as unknown as { webkitSpeechRecognition?: HearingClass }).webkitSpeechRecognition;

/** Chrome has no Indian English for this, so American English does the job. */
const onDevice = () => ({ langs: [currentLang() === "hi" ? "hi-IN" : "en-US"], processLocally: true });

/** Whether this browser can turn the seller's language into text without internet. */
export async function deviceHearing(): Promise<"ready" | "needs_download" | "no"> {
  try {
    const state = canHearLive() ? await hearingClass()?.available?.(onDevice()) : undefined;
    return state === "available" ? "ready" : state === "downloadable" || state === "downloading" ? "needs_download" : "no";
  } catch {
    return "no";
  }
}

/** Chrome downloads the language once, and needs internet for that. Call this in a tap. */
export async function getDeviceHearing(): Promise<void> {
  try {
    if (await hearingClass()?.install?.(onDevice())) return;
  } catch {
    /* said below */
  }
  throw new VoiceError("Chrome couldn't download this language. Connect to the internet and try again.");
}

/** Everything heard so far, as one line. */
export const wordsSoFar = (results: ArrayLike<ArrayLike<{ transcript: string }>>): string =>
  Array.from(results, (r) => r[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim();

/**
 * Chrome on a computer can write words down while they're being said. Only there, because it uses Google, as the note beside
 * the mic says, and because a phone can't share its microphone between this and the recording.
 */
function canHearLive(): boolean {
  const about = (navigator as { userAgentData?: { mobile: boolean; brands: { brand: string }[] } }).userAgentData;
  return "webkitSpeechRecognition" in window && about?.mobile === false && about.brands.some((b) => b.brand === "Google Chrome");
}

/** How long the last words may take after the seller stops. */
const LAST_WORDS_MS = 2500;

/** Shows words as they're said. The recording is still what counts, so nothing is lost when this doesn't work. */
function hearLive(track: MediaStreamTrack | undefined, local: boolean, onWords: (text: string) => void): () => Promise<string> {
  let heard = "";
  if (!track || !canHearLive()) return async () => "";
  try {
    const hearing = new (hearingClass()!)();
    hearing.lang = local ? onDevice().langs[0]! : currentLang() === "hi" ? "hi-IN" : "en-IN";
    if (local) hearing.processLocally = true;
    const ended = new Promise<void>((resolve) => (hearing.onend = resolve));
    hearing.continuous = true;
    hearing.interimResults = true;
    hearing.onresult = (e) => onWords((heard = wordsSoFar(e.results)));
    hearing.onerror = () => {}; // the words then show once the recording is written down
    hearing.start(track);
    return async () => {
      hearing.stop();
      await Promise.race([ended, new Promise((r) => setTimeout(r, LAST_WORDS_MS))]);
      return heard;
    };
  } catch {
    return async () => "";
  }
}

export async function record(onLoudness: (x: number) => void, onWords: (text: string) => void = () => {}, local = false): Promise<Recording> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new VoiceError("This browser can't use the microphone here. Type your question instead.");
  }
  let mic: MediaStream;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") throw new VoiceError("The microphone is blocked. Allow it for this page in your browser's settings, or type your question.");
    if (name === "NotFoundError") throw new VoiceError("No microphone was found. Type your question instead.");
    throw new VoiceError("The microphone didn't start. Another app may be using it. Try again, or type your question.");
  }

  const sounds = new AudioContext();
  const release = () => {
    mic.getTracks().forEach((track) => track.stop()); // the browser's "recording" mark goes away at once
  };
  try {
    void sounds.resume();
    const meter = sounds.createAnalyser();
    meter.fftSize = 2048;
    sounds.createMediaStreamSource(mic).connect(meter);
    const recorder = new MediaRecorder(mic);
    const pieces: Blob[] = [];
    recorder.ondataavailable = (e) => void pieces.push(e.data);
    const listener = new Listener();
    let thrownAway = false;
    let early = false;
    const stopRecorder = () => recorder.state !== "inactive" && recorder.stop();
    const started = Date.now();
    const moment = new Float32Array(meter.fftSize);
    const timer = setInterval(() => {
      meter.getFloatTimeDomainData(moment);
      const loudness = Math.sqrt(moment.reduce((sum, x) => sum + x * x, 0) / moment.length);
      onLoudness(loudness);
      if (listener.hear(loudness, Date.now() - started)) stopRecorder();
    }, 100);
    mic.getAudioTracks()[0]?.addEventListener("ended", stopRecorder); // unplugged, or a phone call came in

    let stopWords = async () => "";
    let toldWords: (text: string) => void;
    const words = new Promise<string>((resolve) => (toldWords = resolve));
    const sound = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
      .then(async () => {
        clearInterval(timer);
        void stopWords().then(toldWords!);
        release();
        if (thrownAway || (!listener.heard && !early)) return null;
        const all = await new Blob(pieces, { type: recorder.mimeType }).arrayBuffer();
        if (!all.byteLength) return null;
        const decoded = await sounds.decodeAudioData(all).catch(() => {
          throw new VoiceError("That recording can't be read. Try again, or type your question.");
        });
        const whole = resample(decoded.getChannelData(0), decoded.sampleRate).subarray(0, MAX_SECONDS * RATE);
        return loudest(whole) < 0.01 ? null : toWav(whole);
      })
      .finally(() => void sounds.close());
    recorder.start();
    stopWords = hearLive(mic.getAudioTracks()[0], local, onWords);
    return {
      finish: () => {
        early = true; // a soft voice may not have reached the meter's limit
        stopRecorder();
      },
      cancel: () => {
        thrownAway = true;
        stopRecorder();
      },
      sound,
      words,
    };
  } catch {
    release();
    void sounds.close();
    throw new VoiceError("This browser can't use the microphone here. Type your question instead.");
  }
}

const loudest = (sound: Float32Array) => sound.reduce((max, x) => Math.max(max, Math.abs(x)), 0);

/** ₹61.71 is read as "61 rupees 71 paise" in every voice, and a minus sign is said, not skipped. */
export function speakable(text: string): string {
  return text
    .replace(/\u2060/g, "")
    .replace(/[−-]\s?(?=₹)/g, `${t("minus")} `)
    .replace(/₹\s?([\d,]+)(?:\.(\d{2}))?/g, (_, whole: string, paise?: string) => {
      const rupees = whole.replace(/,/g, "");
      return paise && Number(paise) ? t("{rupees} rupees {paise} paise", { rupees, paise: Number(paise) }) : t("{rupees} rupees", { rupees });
    })
    .replace(/(\d),(?=\d{2,3}\b)/g, "$1")
    .replace(/[“”"]/g, "");
}

/** Short pieces, because Chrome stops in the middle of a long one. */
export const piecesToSay = (text: string): string[] => text.split(/(?<=[.?!।])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

const canSpeak = () => typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined";
let speaking: string | null = null;
let turn = 0;
let holding: SpeechSynthesisUtterance[] = []; // Chrome forgets the end of one that nothing holds on to
const listeners = new Set<() => void>();
const now = (id: string | null) => {
  speaking = id;
  for (const l of listeners) l();
};

/** Browsers list their voices a moment after they're first asked. */
async function voiceFor(lang: string): Promise<SpeechSynthesisVoice | null> {
  const find = () => {
    const all = speechSynthesis.getVoices().filter((v) => v.lang.replace("_", "-").toLowerCase().startsWith(lang));
    return all.find((v) => /[-_]IN$/i.test(v.lang)) ?? all[0] ?? null;
  };
  for (let i = 0; i < 10 && !speechSynthesis.getVoices().length; i++) await new Promise((r) => setTimeout(r, 100));
  return find();
}

/** Set from the server's answer about what this copy can do. */
let natural = false;
export const setNaturalVoice = (on: boolean) => void (natural = on);

let player: HTMLAudioElement | null = null;
const SILENCE = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQQAAAAAAAAA";

/** Phones only let a page make sound later if it has already done so during a tap. Call this in the tap. */
export function allowSpeaking() {
  if (canSpeak()) speechSynthesis.speak(new SpeechSynthesisUtterance(""));
  if (!natural || player) return;
  player = new Audio(SILENCE);
  player.play().catch(() => {}); // reading aloud then falls back to the device's own voice
}

/** Short enough that the first words come soon, long enough to sound like one person talking. */
export function partsToSay(text: string, most = 300): string[] {
  const parts: string[] = [];
  for (const piece of piecesToSay(text)) {
    const last = parts.at(-1);
    if (last !== undefined && last.length + piece.length < most) parts[parts.length - 1] = `${last}\n${piece}`;
    else parts.push(piece);
  }
  return parts;
}

async function soundOf(text: string, lang: string): Promise<string> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10_000);
  try {
    const res = await fetch("/api/helper/say", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, lang }), signal: stop.signal });
    if (!res.ok) throw new Error(String(res.status));
    return URL.createObjectURL(await res.blob());
  } finally {
    clearTimeout(timer);
  }
}

/** Plays to the end. False when something else stopped it, such as a phone call. */
function play(url: string): Promise<boolean> {
  const p = player!;
  return new Promise((resolve, reject) => {
    p.onended = () => resolve(true);
    p.onpause = () => !p.ended && resolve(false);
    p.onerror = () => reject(new Error("can't play"));
    p.src = url;
    p.play().catch(reject);
  });
}

/** Reads with the natural voice. Gives back whatever it couldn't read, so the device's own voice can go on from there. Null when it was cut off. */
async function sayNaturally(text: string, mine: number): Promise<string | null> {
  const lang = currentLang();
  const parts = partsToSay(text);
  const next = (i: number) => (i < parts.length ? soundOf(parts[i]!, lang) : null);
  let coming = next(0);
  for (let i = 0; i < parts.length; i++) {
    let url: string | null = null;
    try {
      url = await coming!;
      if (mine !== turn) return null;
      coming = next(i + 1);
      coming?.catch(() => {}); // it's looked at when its turn comes
      if (!(await play(url))) return null;
    } catch {
      return mine === turn ? parts.slice(i).join("\n") : null;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  return "";
}

function hush() {
  if (canSpeak()) speechSynthesis.cancel();
  if (player && !player.paused) player.pause();
}

/** Told once: true when everything was read, false when it was stopped. */
let finished: ((all: boolean) => void) | null = null;

/** Reads a text aloud in the seller's language. Whatever was being read before stops. Resolves to true once all of it was read. */
export async function speak(id: string, text: string): Promise<boolean> {
  const mine = ++turn;
  finished?.(false);
  finished = null;
  hush();
  now(id);
  allowSpeaking();
  const end = (all: boolean) => {
    if (mine === turn) now(null);
    return all && mine === turn;
  };
  let rest: string | null = speakable(text);
  if (natural && navigator.onLine) {
    rest = await sayNaturally(rest, mine);
    if (rest === null) return end(false);
  }
  if (mine !== turn) return false;
  if (!rest) return end(true);
  if (!canSpeak()) {
    end(false);
    throw new VoiceError("This browser can't read aloud.");
  }
  const voice = await voiceFor(currentLang());
  if (mine !== turn) return false;
  if (!voice) {
    end(false);
    throw new VoiceError("This device has no voice for your language, so it can't read this aloud.");
  }
  holding = piecesToSay(rest).map((piece) => Object.assign(new SpeechSynthesisUtterance(piece), { voice, lang: voice.lang, rate: 0.95 }));
  if (!holding.length) return end(true);
  return new Promise((resolve) => {
    finished = resolve;
    const done = (all: boolean) => {
      if (mine !== turn) return; // whoever stopped it has said so already
      finished = null;
      resolve(end(all));
    };
    holding.at(-1)!.onend = () => done(true);
    for (const u of holding) {
      u.onerror = () => done(false);
      speechSynthesis.speak(u);
    }
  });
}

export function stopSpeaking(only?: (id: string) => boolean) {
  if (speaking === null || (only && !only(speaking))) return;
  turn++;
  finished?.(false);
  finished = null;
  hush();
  now(null);
}

/** A short, soft sound that says "your turn", for someone who isn't looking at the screen. */
export async function chime(): Promise<void> {
  try {
    const sounds = new AudioContext();
    void sounds.resume();
    const tone = sounds.createOscillator();
    const volume = sounds.createGain();
    tone.frequency.value = 660;
    volume.gain.setValueAtTime(0.0001, sounds.currentTime);
    volume.gain.exponentialRampToValueAtTime(0.12, sounds.currentTime + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.0001, sounds.currentTime + 0.18);
    tone.connect(volume).connect(sounds.destination);
    tone.start();
    tone.stop(sounds.currentTime + 0.2);
    await new Promise((r) => setTimeout(r, 260)); // over before the microphone opens
    void sounds.close();
  } catch {
    /* the button turns red as well */
  }
}

/** Which text is being read aloud now. */
export const useSpeaking = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => speaking);

export const messageOfVoice = (e: unknown) => (e instanceof VoiceError ? e.message : "This browser can't read aloud.");
