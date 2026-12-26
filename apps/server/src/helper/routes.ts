// What the web app's helper needs from the server: ears, and a second opinion on what a question is about.
// Neither route can approve, send or change anything.

import type { FastifyInstance } from "fastify";
import { HttpError } from "../http-error";
import { LlmError } from "../llm/errors";
import { isRecording, isSpeechLang, MAX_AUDIO_BYTES, MAX_QUESTION, type Transcribe } from "./speech";
import { MAX_SAY, type Say } from "./say";
import type { FindTopic } from "./topics";

export interface HelperDeps {
  transcribe?: Transcribe; // no talking when unset
  findTopic?: FindTopic; // only the web app's own word list when unset
  say?: Say; // the device's own voice when unset
}

export const HEAR_ROUTE = "/api/helper/hear";

export function registerHelper(app: FastifyInstance, { transcribe, findTopic, say }: HelperDeps): void {
  app.addContentTypeParser("audio/wav", { parseAs: "buffer", bodyLimit: MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

  app.post<{ Querystring: { lang?: unknown } }>(HEAR_ROUTE, { bodyLimit: MAX_AUDIO_BYTES }, async (req) => {
    if (!transcribe) throw new HttpError(503, "Talking isn't set up on this copy of MarginLoop. Type your question instead.");
    if (!isSpeechLang(req.query.lang)) throw new HttpError(400, "MarginLoop doesn't have that language yet.");
    if (!req.headers["content-type"]?.startsWith("audio/wav") || !Buffer.isBuffer(req.body) || !isRecording(req.body)) throw new HttpError(415, "That recording can't be read. Try again, or type your question.");
    try {
      return { text: await transcribe(req.body, req.query.lang) };
    } catch (err) {
      app.log.error(err);
      if (err instanceof LlmError && err.temporary) throw new HttpError(503, "Google's speech service is busy. Try again, or type your question.");
      throw new HttpError(502, "Talking isn't working right now. Type your question instead.");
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

  app.post<{ Body: { question?: unknown } | null }>("/api/helper/topic", { bodyLimit: 4096 }, async (req) => {
    const question = req.body?.question;
    if (typeof question !== "string" || !question.trim()) throw new HttpError(400, "Type a question first.");
    if (!findTopic) return { topic: "none" };
    try {
      return { topic: await findTopic(question.trim().slice(0, MAX_QUESTION)) };
    } catch (err) {
      app.log.error(err);
      return { topic: "none" }; // the seller gets the list of questions instead of an error
    }
  });
}
