import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine } from "../src/engine";
import type { HelperDeps } from "../src/helper/routes";
import { loadConfig } from "../src/config";
import { azureSay, MAX_SAY } from "../src/helper/say";
import { factsFor, problemsIn } from "../src/helper/advice";
import { lookUp, type Lookup } from "../src/helper/lookup";
import { geminiSpeech, isRecording, MAX_AUDIO_BYTES, MAX_SECONDS } from "../src/helper/speech";
import { geminiTopic, TOPICS } from "../src/helper/topics";
import type { GeminiJson } from "../src/llm/gemini-json";
import { LlmError } from "../src/llm/errors";
import type { TryLog } from "../src/llm/retry";
import { MemoryStore } from "../src/store/memory";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const start = (helper?: HelperDeps, auth?: { passcode: string }) => buildApp({ engine, store: new MemoryStore(), drafter: new FakeDrafter(), helper, auth });

function recording(seconds = 1, rate = 16_000): Buffer {
  const b = Buffer.alloc(44 + Math.round(seconds * rate) * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(b.length - 44, 40);
  return b;
}
const hear = (app: Awaited<ReturnType<typeof start>>, payload: Buffer, url = "/api/helper/hear?lang=hi", type = "audio/wav") =>
  app.inject({ method: "POST", url, headers: { "content-type": type }, payload });

describe("hearing a question", () => {
  it("passes the recording on and returns only the words", async () => {
    const transcribe = vi.fn(async () => "मुनाफ़ा क्यों घटा");
    const app = await start({ transcribe });
    const wav = recording(2);
    const res = await hear(app, wav);
    expect([res.statusCode, res.json()]).toEqual([200, { text: "मुनाफ़ा क्यों घटा" }]);
    expect(transcribe).toHaveBeenCalledExactlyOnceWith(wav, "hi");
    expect((await app.inject({ url: "/api/health" })).json().voice).toBe(true);
  });

  it("turns away anything that isn't a short recording, before it goes to Google", async () => {
    const transcribe = vi.fn(async () => "x");
    const app = await start({ transcribe });
    const cut = recording(1).subarray(0, 1000);
    expect((await hear(app, Buffer.from("not sound"))).statusCode).toBe(415);
    expect((await hear(app, cut)).statusCode).toBe(415);
    expect((await hear(app, recording(1, 48_000))).statusCode).toBe(415);
    expect((await hear(app, recording(1), "/api/helper/hear?lang=hi", "application/octet-stream")).statusCode).toBe(415);
    expect((await hear(app, recording(1), "/api/helper/hear?lang=xx")).statusCode).toBe(400);
    const long = await hear(app, recording(MAX_SECONDS + 1));
    expect([long.statusCode, long.json().error]).toEqual([413, "That recording is too long. Ask in a few words."]);
    expect(transcribe).not.toHaveBeenCalled();
    expect(isRecording(recording(MAX_SECONDS))).toBe(true);
    expect(recording(MAX_SECONDS).length).toBe(MAX_AUDIO_BYTES);
  });

  it("only listens to signed-in visitors", async () => {
    const transcribe = vi.fn(async () => "x");
    const app = await start({ transcribe }, { passcode: "a-long-test-passcode" });
    expect((await hear(app, recording())).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/helper/topic", payload: { question: "hi" } })).statusCode).toBe(401);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("says what to do when it can't listen, without details from Google", async () => {
    const off = await start();
    expect((await hear(off, recording())).statusCode).toBe(503);
    expect((await off.inject({ url: "/api/health" })).json().voice).toBe(false);
    const busy = await hear(await start({ transcribe: async () => { throw new LlmError("busy", "Gemini is busy.", 503); } }), recording());
    expect([busy.statusCode, busy.json().error]).toEqual([503, "Google's speech service is busy. Try again, or type your question."]);
    const broken = await hear(await start({ transcribe: async () => { throw new LlmError("auth", "secret detail", 403); } }), recording());
    expect([broken.statusCode, broken.json().error]).toEqual([502, "Talking isn't working right now. Type your question instead."]);
  });
});

describe("geminiSpeech (stubbed fetch)", () => {
  const clock = { now: () => 0, sleep: async () => {}, random: () => 0.5 };
  const answer = (text: string) => Response.json({ status: "completed", steps: [{ type: "thought", content: [{ type: "text", text: "hmm" }] }, { type: "model_output", content: [{ type: "text", text }] }] });
  function setup(...answers: (() => Response)[]) {
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const log: TryLog[] = [];
    const send = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return answers[Math.min(calls.length, answers.length) - 1]!();
    }) as typeof fetch;
    return { calls, log, ears: geminiSpeech("test-key", "speech-model", { backupModel: "general-model", fetch: send, clock, log: (e) => log.push(e) }) };
  }

  it("asks Google not to store the recording, and keeps the key out of the address", async () => {
    const { calls, log, ears } = setup(() => answer("  मेरा profit\nक्यों घटा? "));
    const wav = recording();
    expect(await ears(wav, "hi")).toBe("मेरा profit क्यों घटा?");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).not.toContain("test-key");
    expect(calls[0]!.headers["x-goog-api-key"]).toBe("test-key");
    expect(calls[0]!.body).toEqual({
      model: "speech-model",
      store: false,
      input: [{ type: "audio", data: wav.toString("base64"), mime_type: "audio/wav" }],
      generation_config: { transcription_config: { language_codes: ["hi-IN", "en-IN"] } },
    });
    expect(JSON.stringify(log)).not.toMatch(/profit|test-key/);
  });

  it("uses the general model when this key can't use the speech model", async () => {
    const { calls, ears } = setup(() => new Response("{}", { status: 404 }), () => answer("why did profit fall"));
    expect(await ears(recording(), "en")).toBe("why did profit fall");
    expect(calls.map((c) => c.body.model)).toEqual(["speech-model", "general-model"]);
    expect(calls[1]!.body.store).toBe(false);
    expect(calls[1]!.body.input[0].text).toContain("Write down exactly");
  });

  it("stops at once when the key is refused, and gives up after both models stay busy", async () => {
    const refused = setup(() => new Response("{}", { status: 403 }));
    await expect(refused.ears(recording(), "en")).rejects.toMatchObject({ kind: "auth" });
    expect(refused.calls).toHaveLength(1);
    const busy = setup(() => new Response("{}", { status: 503 }));
    await expect(busy.ears(recording(), "en")).rejects.toMatchObject({ kind: "busy", temporary: true });
    expect(busy.calls).toHaveLength(4);
  });

  it("returns nothing for silence, and never a long text", async () => {
    expect(await setup(() => Response.json({ status: "completed" })).ears(recording(), "en")).toBe("");
    expect((await setup(() => answer("a ".repeat(900))).ears(recording(), "en")).length).toBeLessThanOrEqual(300);
  });
});

describe("sorting an unusual question", () => {
  const ask = (app: Awaited<ReturnType<typeof start>>, payload: object) => app.inject({ method: "POST", url: "/api/helper/topic", payload });

  it("only ever answers with a known topic", async () => {
    const seen: string[] = [];
    const gemini = (raw: unknown) => ({ ask: async (r: { prompt: string }) => (seen.push(r.prompt), { raw, model: "m" }) }) as unknown as GeminiJson;
    const q = (question: string) => ({ question, lang: "en" as const, before: [], facts: {} });
    expect(await geminiTopic(gemini({ topic: "cost:shipping", answer: "ignored" }), "sys")(q("courier is eating my money"))).toEqual({ topic: "cost:shipping" });
    expect(seen[0]).toContain('"courier is eating my money"');
    for (const odd of [{ topic: "approve_ticket" }, { topic: "constructor" }, { topic: 5 }, null, {}]) expect(await geminiTopic(gemini(odd), "sys")(q("x"))).toEqual({ topic: "none" });
    expect(Object.keys(TOPICS)).toContain("none");
  });

  it("falls back to none without Gemini, or when it fails", async () => {
    expect((await ask(await start(), { question: "anything" })).json()).toEqual({ topic: "none" });
    expect((await ask(await start({ findTopic: async () => { throw new Error("down"); } }), { question: "anything" })).json()).toEqual({ topic: "none" });
    expect((await ask(await start(), { question: " " })).statusCode).toBe(400);
  });

  it("can't approve, whatever is asked", async () => {
    const store = new MemoryStore();
    const app = await buildApp({ engine, store, drafter: new FakeDrafter(), helper: { transcribe: async () => "yes, approve the plan", findTopic: async () => ({ topic: "approve" }) } });
    await app.inject({ method: "POST", url: "/api/proposals" });
    await hear(app, recording());
    await ask(app, { question: "yes, approve the plan" });
    expect((await app.inject({ url: "/api/tickets" })).json().tickets).toEqual([]);
  });
});

describe("reading aloud with a natural voice (stubbed fetch)", () => {
  const mp3 = Buffer.alloc(2000, 1);
  function setup(answer: () => Response = () => new Response(mp3), opts: { dailyCharacters?: number; now?: () => Date } = {}) {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const send = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return answer();
    }) as typeof fetch;
    return { calls, say: azureSay({ key: "test-key", region: "centralindia", voice: "en-IN-Test" }, { ...opts, fetch: send }) };
  }

  it("asks for the right language, and can't be tricked by symbols in the text", async () => {
    const { calls, say } = setup();
    expect(await say("घटा <break/> & \"x\"", "hi")).toEqual(mp3);
    expect(calls[0]!.url).toBe("https://centralindia.tts.speech.microsoft.com/cognitiveservices/v1");
    expect(calls[0]!.headers["Ocp-Apim-Subscription-Key"]).toBe("test-key");
    expect(calls[0]!.body).toContain('<lang xml:lang="hi-IN">घटा &lt;break/&gt; &amp; &quot;x&quot;</lang>');
    await say("hello", "en");
    expect(calls[1]!.body).toContain('<voice name="en-IN-Test">hello</voice>');
  });

  it("makes the same sound once, and tries again after a failure", async () => {
    const good = setup();
    await Promise.all([good.say("a", "en"), good.say("a", "en")]);
    await good.say("a", "en");
    await good.say("a", "hi");
    expect(good.calls).toHaveLength(2);
    let ok = false;
    const shaky = setup(() => (ok ? new Response(mp3) : new Response("", { status: 429 })));
    await expect(shaky.say("a", "en")).rejects.toThrow("429");
    ok = true;
    expect(await shaky.say("a", "en")).toEqual(mp3);
  });

  it("stops at the day's limit, and starts again the next day", async () => {
    let day = "2026-12-26T10:00:00Z";
    const { calls, say } = setup(undefined, { dailyCharacters: 10, now: () => new Date(day) });
    await say("12345678", "en");
    await expect(say("abc", "en")).rejects.toThrow("limit");
    await say("12345678", "en"); // already made
    expect(calls).toHaveLength(1);
    day = "2026-12-27T10:00:00Z";
    await say("abc", "en");
    expect(calls).toHaveLength(2);
  });

  it("serves the sound to signed-in visitors only, and hides why it failed", async () => {
    const say = vi.fn(async () => mp3);
    const post = (app: Awaited<ReturnType<typeof start>>, payload: object) => app.inject({ method: "POST", url: "/api/helper/say", payload });
    const app = await start({ say });
    const res = await post(app, { text: " hello ", lang: "en" });
    expect([res.statusCode, res.headers["content-type"], res.rawPayload.length]).toEqual([200, "audio/mpeg", 2000]);
    expect(say).toHaveBeenCalledExactlyOnceWith("hello", "en");
    expect((await app.inject({ url: "/api/health" })).json().naturalVoice).toBe(true);
    for (const bad of [{ text: "", lang: "en" }, { text: "x".repeat(MAX_SAY + 1), lang: "en" }, { text: 5, lang: "en" }, { text: "x", lang: "xx" }]) expect((await post(app, bad)).statusCode).toBe(400);
    expect((await post(await start({ say }, { passcode: "a-long-test-passcode" }), { text: "x", lang: "en" })).statusCode).toBe(401);
    expect(say).toHaveBeenCalledTimes(1);
    const failed = await post(await start({ say: async () => { throw new Error("Azure Speech answered 401"); } }), { text: "x", lang: "en" });
    expect([failed.statusCode, failed.body.includes("401")]).toEqual([503, false]);
    expect((await post(await start(), { text: "x", lang: "en" })).statusCode).toBe(503);
  });

  it("needs both settings, and a real region name", () => {
    expect(loadConfig({}).azureVoice).toBeUndefined();
    expect(() => loadConfig({ AZURE_SPEECH_KEY: "k" })).toThrow("both");
    expect(() => loadConfig({ AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "evil.example/x" })).toThrow("region name");
    expect(loadConfig({ AZURE_SPEECH_KEY: "k", AZURE_SPEECH_REGION: "centralindia" }).azureVoice).toMatchObject({ key: "k", region: "centralindia" });
  });
});

describe("looking things up", () => {
  const { base, cur } = engine;
  const get = <K extends Lookup["kind"]>(topic: string, kind: K) => {
    const found = lookUp(engine, topic);
    expect(found?.kind).toBe(kind);
    return found as Extract<Lookup, { kind: K }>;
  };

  it("adds up to the figures on the problem screen", () => {
    for (const topic of ["area:profit", "size:profit"]) {
      const { groups } = get(topic, "split");
      expect(groups.reduce((a, g) => a + g.orders, 0)).toBe(cur.settledOrders);
      expect(groups.reduce((a, g) => a + g.orders * g.average, 0) / cur.settledOrders).toBeCloseTo(cur.profitPerOrder, 6);
      expect([...groups].sort((a, b) => a.average - b.average)).toEqual(groups); // the worst comes first
    }
    const costly = get("area:shipping", "split").groups;
    expect(costly[0]!.average).toBeGreaterThan(costly.at(-1)!.average);
    const total = get("total:profit", "total").months;
    expect(total.map((m) => m.amount)).toEqual([expect.closeTo(base.totalProfit, 6), expect.closeTo(cur.totalProfit, 6)]);
    expect(total.map((m) => m.orders)).toEqual([120, 190]);
    const shipping = get("total:shipping", "total").months;
    expect(shipping[1]!.amount).toBeCloseTo(cur.totals.shipping, 6);
    const back = get("returned", "returned").months;
    expect(back[1]!.returned).toBe(cur.lines.filter((l) => l.settlement.status === "returned").length);
    expect(back[1]!.cost).toBeCloseTo(cur.totals.returns, 6); // only orders that came back cost anything here
  });

  it("finds the orders that lost money, the worst first", () => {
    const w = get("worst", "worst");
    const losing = cur.lines.filter((l) => l.profit < 0);
    expect(w.losing).toBe(losing.length);
    expect(w.lost).toBeCloseTo(-losing.reduce((a, l) => a + l.profit, 0), 6);
    expect(w.worst[0]!.profit).toBe(Math.min(...cur.lines.map((l) => l.profit)));
  });

  it("finds one order from the way people say its number", () => {
    const one = (asked: string) => get(`order:${asked}`, "order");
    for (const asked of ["KGS-2610-002", "kgs 2610 002", "kgs2610002", "2610 2", "2610002"]) expect(one(asked).order?.id, asked).toBe("KGS-2610-002");
    const o = one("2610 2").order!;
    expect(o).toMatchObject({ zone: "national", qty: 1, state: "restockable" });
    expect(o.profit).toBe(cur.lines.find((l) => l.order.orderId === o.id)!.profit);
    expect(o.costs.length).toBeLessThanOrEqual(3);
    expect(one("2")).toMatchObject({ order: null, matches: ["KGS-2609-002", "KGS-2610-002"] });
    for (const none of ["9999", "kgs", "...", "-"]) expect(one(none), none).toMatchObject({ order: null });
    expect(one("9999").matches).toEqual([]);
    expect(one("kgs").matches).toEqual([]);
  });

  it("answers signed-in visitors, and nothing it doesn't know", async () => {
    const post = (app: Awaited<ReturnType<typeof start>>, topic: unknown) => app.inject({ method: "POST", url: "/api/helper/lookup", payload: { topic } });
    const app = await start();
    expect((await post(app, "worst")).json().kind).toBe("worst");
    for (const bad of ["", "why", "area:", "area:constructor", "total:zone", "order:", 5, `order:${"1".repeat(90)}`]) expect((await post(app, bad)).statusCode, String(bad)).toBe(400);
    expect((await post(await start({}, { passcode: "a-long-test-passcode" }), "worst")).statusCode).toBe(401);
  });
});

describe("advice that Gemini writes", () => {
  const facts = factsFor(engine);
  const good = "You could try a slightly higher price on a few orders first. You keep {profit_now} on each order now, and it was {profit_before}.";
  const goodHindi = "पहले कुछ ऑर्डर पर थोड़ी ज़्यादा कीमत आज़माकर देखें। अभी हर ऑर्डर पर {profit_now} बचता है, पहले {profit_before} बचता था।";

  it("lets through words with blanks, and keeps out numbers, promises and claims", () => {
    expect(problemsIn(good, facts, "en")).toEqual([]);
    expect(problemsIn(goodHindi, facts, "hi")).toEqual([]);
    expect(problemsIn("Try it with the two-week test before you change every order.", facts, "en")).toEqual([]);
    for (const bad of [
      "Raise your price by ₹20 and see.", "Raise your price by 20 and see how it goes.", "Raise it by twenty rupees and see.", "You could earn double with this.",
      "Raise it a little. You keep {profit_tomorrow} now.", "Raise it a little. You keep {profit now} now.", "This will increase your profit a lot.", "A higher price is guaranteed to help.",
      "I have started the plan for you already.", "I'll change your price for you today.", "See https://example.com for more on prices.", goodHindi, "", 5, null, "a ".repeat(500),
    ]) expect(problemsIn(bad, facts, "en"), String(bad)).not.toEqual([]);
    for (const bad of [good, "कीमत बीस रुपये बढ़ाकर देखिए, फ़ायदा होगा।", "कीमत २० बढ़ाकर देखिए, शायद फ़ायदा हो।", "इससे फ़ायदा पक्का है, आज ही बदल दीजिए।", "मैंने आपका प्लान शुरू कर दिया है।"]) expect(problemsIn(bad, facts, "hi"), bad).not.toEqual([]);
  });

  it("only offers figures MarginLoop calculated", () => {
    expect(facts.profit_now!.value).toBe("₹64.25");
    expect(facts.profit_change).toEqual({ about: "how much profit on one order FELL", value: "₹60.80" });
    expect(facts.saving_per_order!.value).toBe("₹38.30");
    for (const [key, f] of Object.entries(facts)) expect(f.value, key).not.toMatch(/NaN|undefined|Infinity/);
  });

  it("asks once more when an answer can't be shown, then gives up", async () => {
    const prompts: string[] = [];
    const gemini = (...answers: string[]) => ({ ask: async (r: { prompt: string }) => (prompts.push(r.prompt), { raw: { topic: "advice", answer: answers.shift() }, model: "m" }) }) as unknown as GeminiJson;
    const asked = { question: "Should I raise my price?", lang: "en" as const, before: [{ said: "Why did my profit fall?", topic: "why" }], facts };
    expect(await geminiTopic(gemini("Raise it by ₹20 today.", good), "sys")(asked)).toEqual({ topic: "advice", answer: good, values: { profit_now: "₹64.25", profit_before: "₹125.04" } });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("Why did my profit fall?");
    expect(prompts[1]).toContain("Don't write any digit");
    expect(await geminiTopic(gemini("Raise it by ₹20.", "Raise it by ₹30."), "sys")(asked)).toEqual({ topic: "none" });
    let time = 0;
    prompts.length = 0;
    await geminiTopic(gemini("Raise it by ₹20.", good), "sys", () => (time += 20_000))(asked); // too late for another try
    expect(prompts).toHaveLength(1);
  });

  it("passes on what was asked before, but nothing it can't recognise", async () => {
    const findTopic = vi.fn(async () => ({ topic: "none" }));
    const app = await start({ findTopic });
    const before = [{ said: "old", topic: "why" }, { said: "x", topic: "bad" }, { said: "order 2610 2", topic: "order:2610 2" }, 5, { said: "why?", topic: "cost:returns" }];
    await app.inject({ method: "POST", url: "/api/helper/topic", payload: { question: "and that?", lang: "hi", before } });
    expect(findTopic).toHaveBeenCalledWith(expect.objectContaining({ question: "and that?", lang: "hi", before: [{ said: "order 2610 2", topic: "order" }, { said: "why?", topic: "cost:returns" }] }));
  });
});
