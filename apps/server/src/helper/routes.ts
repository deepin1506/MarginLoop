// What the web app's helper needs from the server: ears, detailed figures, and Gemini for unusual questions.
// Neither route can approve, send or change anything.

import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Engine } from "../engine";
import { HttpError } from "../http-error";
import { LlmError } from "../llm/errors";
import { factsFor } from "./advice";
import { lookUp } from "./lookup";
import { isRecording, isSpeechLang, MAX_AUDIO_BYTES, MAX_QUESTION, type Transcribe } from "./speech";
import { MAX_SAY, type Say } from "./say";
import { TOPICS, type FindTopic } from "./topics";

export interface HelperDeps {
  transcribe?: Transcribe; // no talking when unset
  findTopic?: FindTopic; // only the web app's own word list when unset
  say?: Say; // the device's own voice when unset
}

/** What went wrong or was answered. Never what the seller asked. */
export interface HelperEvents {
  notHeard: (req: FastifyRequest, why: string) => void;
  advised: (req: FastifyRequest) => void;
  /** A spoken question was written down. */
  heard: (req: FastifyRequest) => void;
  /** Gemini starts on an unusual question. Call what this returns once it's over. */
  thinking: (req: FastifyRequest) => () => void;
}

export const HEAR_ROUTE = "/api/helper/hear";

const MAX_BEFORE = 3;
/** The last few questions, as far as they make sense. They come from the browser, so nothing in them is trusted. */
function askedBefore(x: unknown): { said: string; topic: string }[] {
  if (!Array.isArray(x)) return [];
  return x.slice(-MAX_BEFORE).flatMap((b) => {
    const topic = typeof b?.topic === "string" ? b.topic.replace(/^order:.*$/, "order") : "";
    return typeof b?.said === "string" && Object.hasOwn(TOPICS, topic) ? [{ said: b.said.slice(0, MAX_QUESTION), topic }] : [];
  });
}

/** `engineOf` gives the shop the seller is looking at: the sample, or their own sheets. */
export function registerHelper(app: FastifyInstance, engineOf: (req: FastifyRequest) => Engine, { transcribe, findTopic, say }: HelperDeps, events?: HelperEvents): void {
  app.addContentTypeParser("audio/wav", { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

  app.post<{ Querystring: { lang?: unknown } }>(HEAR_ROUTE, { bodyLimit: MAX_AUDIO_BYTES }, async (req) => {
    if (!transcribe) throw new HttpError(503, "Talking isn't set up on this copy of MarginLoop. Type your question instead.");
    if (!isSpeechLang(req.query.lang)) throw new HttpError(400, "MarginLoop doesn't have that language yet.");
    if (!req.headers["content-type"]?.startsWith("audio/wav") || !Buffer.isBuffer(req.body) || !isRecording(req.body)) throw new HttpError(415, "That recording can't be read. Try again, or type your question.");
    try {
      const text = await transcribe(req.body, req.query.lang);
      if (text) events?.heard(req);
      return { text };
    } catch (err) {
      app.log.error(err);
      const busy = err instanceof LlmError && err.temporary;
      const why = busy ? "Google's speech service is busy. Try again, or type your question." : "Talking isn't working right now. Type your question instead.";
      events?.notHeard(req, why);
      throw new HttpError(busy ? 503 : 502, why);
    }
  });

  // The web app reads with the device's own voice when this fails, so the seller never sees these errors.
  app.post<{ Body: { text?: unknown; lang?: unknown } | null }>("/api/helper/say", { bodyLimit: 8192 }, async (req, reply) => {
    const { text, lang } = req.body ?? {};
    if (!say) throw new HttpError(503, "There is no natural voice on this copy of MarginLoop.");
    if (!isSpeechLang(lang)) throw new HttpError(400, "MarginLoop doesn't have that language yet.");
    if (typeof text !== "string" || !text.trim() || text.length > MAX_SAY) throw new HttpError(400, "That text can't be read aloud.");
    try {
      const sound = await say(text.trim(), lang);
      return reply.type("audio/mpeg").header("cache-control", "private, max-age=3600").send(sound);
    } catch (err) {
      app.log.warn({ why: (err as Error).message }, "natural voice failed");
      throw new HttpError(503, "The natural voice isn't available right now.");
    }
  });

  // In the body, so order numbers stay out of addresses and logs.
  app.post<{ Body: { topic?: unknown } | null }>("/api/helper/lookup", { bodyLimit: 1024 }, async (req) => {
    const topic = req.body?.topic;
    const found = typeof topic === "string" && topic.length <= 80 ? lookUp(engineOf(req), topic) : null;
    if (!found) throw new HttpError(400, "MarginLoop can't look that up.");
    return found;
  });

  app.post<{ Body: { question?: unknown; lang?: unknown; before?: unknown } | null }>("/api/helper/topic", { bodyLimit: 8192 }, async (req) => {
    const { question, lang, before } = req.body ?? {};
    if (typeof question !== "string" || !question.trim()) throw new HttpError(400, "Type a question first.");
    if (!findTopic) return { topic: "none" };
    const engine = engineOf(req);
    const over = events?.thinking(req);
    try {
      const found = await findTopic({ question: question.trim().slice(0, MAX_QUESTION), lang: isSpeechLang(lang) ? lang : "en", before: askedBefore(before), facts: factsFor(engine) });
      if (found.topic === "advice") events?.advised(req);
      return found;
    } catch (err) {
      app.log.error(err);
      return { topic: "none" }; // the seller gets the list of questions instead of an error
    } finally {
      over?.();
    }
  });
}
