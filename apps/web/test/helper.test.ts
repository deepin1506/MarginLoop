import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../../server/src/engine";
import { isRecording } from "../../server/src/helper/speech";
import { MAX_SAY } from "../../server/src/helper/say";
import { TOPICS } from "../../server/src/helper/topics";
import { factsIn } from "../../server/src/translate";
import { ALL_TOPICS, pageOf, replyTo, suggestions, type Shop, type Topic } from "../src/helper";
import { setLang } from "../src/i18n";
import { findTopic } from "../src/lang/heard";
import type { Ticket } from "../src/types";
import { Listener, MAX_SECONDS, partsToSay, piecesToSay, RATE, resample, speakable, toWav } from "../src/voice";

const engine = new Engine(join(import.meta.dirname, "..", "..", "..", "fixtures"));
const shop: Shop = { analysis: engine.analysis, forecast: engine.forecast, ticket: null, isUpload: false };
const ticket = { ticketId: "ML-1", status: "open" } as Ticket;
afterEach(() => setLang("en"));

describe("what a question is about", () => {
  it.each<[string, Topic]>([
    ["Why did my profit fall?", "why"],
    ["mera munafa kyon kam hua", "why"],
    ["मेरा मुनाफ़ा क्यों घटा?", "why"],
    ["मेरा मुनाफा क्यूँ कम हो गया", "why"],
    ["What should I do now?", "next"],
    ["ab kya karu", "next"],
    ["अब मुझे क्या करना चाहिए?", "next"],
    ["What can I do about it?", "plan"],
    ["प्लान क्या है", "plan"],
    ["How much can I save?", "saving"],
    ["kitna bachega", "saving"],
    ["कितने पैसे बचेंगे", "saving"],
    ["Did the smaller box help?", "result"],
    ["Did it save any money?", "result"],
    ["क्या छोटे बॉक्स से फ़ायदा हुआ?", "result"],
    ["नतीजा बताओ", "result"],
    ["Why did delivery cost go up?", "cost:shipping"],
    ["डिलीवरी का खर्च क्यों बढ़ा", "cost:shipping"],
    ["return itne zyada kyu", "cost:returns"],
    ["छूट से कितना नुकसान हुआ", "cost:discount"],
    ["What does commission mean?", "word:commission"],
    ["कमीशन का मतलब क्या है", "word:commission"],
    ["packing cost kya hota hai", "word:packaging"],
    ["What is a ticket?", "word:ticket"],
    ["How do I use my own sheets?", "upload"],
    ["अपनी शीट कैसे डालूँ", "upload"],
    ["Is my data safe?", "privacy"],
    ["क्या मेरा डेटा सुरक्षित है?", "privacy"],
    ["I was charged too much for delivery, I want to complain", "complaint"],
    ["शिकायत करनी है", "complaint"],
    ["Who are you?", "helpers"],
    ["मदद चाहिए", "use"],
    ["Change to Hindi", "lang:hi"],
    ["हिंदी में दिखाओ", "lang:hi"],
    ["अंग्रेज़ी में करो", "lang:en"],
    ["नमस्ते", "hello"],
  ])("%s → %s", (said, topic) => expect(findTopic(said)?.topic).toBe(topic));

  it.each(["yes", "Yes, start this plan", "approve it", "haan", "हाँ", "प्लान शुरू करो", "मंज़ूर है", "no", "नहीं", "Should I say yes?"])("treats “%s” as a question about approving, and only explains", (said) => {
    const found = findTopic(said)!;
    expect(found.topic).toBe("approve");
    expect(replyTo("approve", shop).lines[0]).toBe("I can't say yes or no for you. Only you can decide.");
  });

  it("opens a screen only when asked to", () => {
    expect(findTopic("open the plan")).toEqual({ topic: "plan", open: true });
    expect(findTopic("नतीजा दिखाओ")).toEqual({ topic: "result", open: true });
    expect(findTopic("मेरे सहायक दिखाइए")).toEqual({ topic: "helpers", open: true });
    expect(findTopic("what is the plan")?.open).toBe(false);
    expect(findTopic("show me what commission means")?.open).toBe(false);
  });

  it("leaves everything else to Gemini", () => {
    for (const said of ["", "???", "cricket score", "मौसम कैसा है", "aaj ka mausam"]) expect(findTopic(said), said).toBeNull();
  });

  it("knows its own suggested questions, in both languages", () => {
    for (const lang of ["en", "hi"] as const) {
      setLang(lang);
      for (const s of suggestions({ ...shop, ticket })) expect(findTopic(s.text)?.topic, s.text).toBe(s.topic);
    }
  });

  it("has the same topics as the server", () => expect([...ALL_TOPICS].sort()).toEqual(Object.keys(TOPICS).sort()));
});

describe("the answers", () => {
  it("only uses amounts that MarginLoop calculated", () => {
    const { baseline, current, drivers } = shop.analysis;
    const known = [baseline.profitPerOrder, current.profitPerOrder, current.profitPerOrder - baseline.profitPerOrder, shop.forecast.savingsPerOrder.total, ...drivers.map((d) => d.delta)].map((x) => `₹${Number(Math.abs(x).toFixed(2))}`);
    for (const lang of ["en", "hi"] as const) {
      setLang(lang);
      for (const topic of ALL_TOPICS) {
        const amounts = replyTo(topic, shop).lines.flatMap(factsIn).filter((f) => f.includes("₹"));
        expect(amounts.filter((a) => !known.includes(a)), topic).toEqual([]);
      }
    }
  });

  it("answers every topic for the sample shop, after a yes, and for an upload", () => {
    for (const s of [shop, { ...shop, ticket }, { ...shop, isUpload: true }, { ...shop, isUpload: true, ticket }]) {
      for (const topic of ALL_TOPICS) {
        const reply = replyTo(topic, s);
        // The chat checks the payments itself for this one.
        expect(reply.lines.length > 0, topic).toBe(!(topic === "result" && s.ticket && !s.isUpload));
        if (s.isUpload) expect(reply.page, topic).not.toBe("verify"); // that screen isn't there for an upload
      }
    }
  });

  it("gives the drop and its biggest reasons, largest first", () => {
    const { lines, page } = replyTo("why", shop);
    expect(lines[0]).toBe("You earn ₹60.80 less on each order.");
    expect(lines[1]).toBe("It was ₹125.04 in Sep 2026, and it is ₹64.25 in Oct 2026.");
    expect(lines[2]).toBe("The biggest reasons:");
    expect(lines).toHaveLength(6);
    expect(page).toBe("analyze");
    expect(pageOf("word:goal")).toBeUndefined();
  });
});

describe("the recording", () => {
  it("is in the one format the server accepts", () => {
    const sound = resample(new Float32Array(48_000).map((_, i) => Math.sin(i / 20)), 48_000);
    expect(sound.length).toBe(RATE);
    expect(Math.max(...sound)).toBeGreaterThan(0.9);
    expect(isRecording(Buffer.from(toWav(sound)))).toBe(true);
    expect(isRecording(Buffer.from(toWav(new Float32Array(MAX_SECONDS * RATE))))).toBe(true);
    expect(resample(new Float32Array(8_000), 8_000).length).toBe(RATE);
    expect(resample(new Float32Array(44_100), 44_100).length).toBe(RATE);
  });

  /** When it stops, in milliseconds, for a loudness at each moment. */
  const stopsAt = (loudness: (ms: number) => number) => {
    const l = new Listener();
    for (let ms = 0; ; ms += 100) if (l.hear(loudness(ms), ms)) return { ms, heard: l.heard };
  };
  it("stops by itself soon after the seller does, also in a noisy shop", () => {
    expect(stopsAt((ms) => (ms > 1000 && ms < 3000 ? 0.1 : 0.002))).toEqual({ ms: 4500, heard: true });
    expect(stopsAt((ms) => (ms > 1000 && ms < 3000 ? 0.15 : 0.02))).toEqual({ ms: 4500, heard: true });
    // Talking before the microphone was ready.
    expect(stopsAt((ms) => (ms < 1500 ? 0.12 : 0.002))).toEqual({ ms: 3000, heard: true });
    // A short breath in the middle doesn't end it.
    expect(stopsAt((ms) => ((ms > 1000 && ms < 2000) || (ms > 3000 && ms < 4000) ? 0.1 : 0.002)).ms).toBe(5500);
  });
  it("gives up when nobody speaks, and never goes on for long", () => {
    expect(stopsAt(() => 0.001)).toEqual({ ms: 8000, heard: false });
    let loud = 0.01;
    expect(stopsAt(() => (loud = loud * 1.05)).ms).toBeLessThanOrEqual(MAX_SECONDS * 1000);
  });
});

describe("reading aloud", () => {
  it("says amounts the way people do", () => {
    expect(speakable("You earn ₹60.80 less, not ₹1,23,456.")).toBe("You earn 60 rupees 80 paise less, not 123456 rupees.");
    expect(speakable("−\u2060₹31.05 and ₹5.00")).toBe("minus 31 rupees 5 paise and 5 rupees");
    expect(speakable("1,240 orders. Press “No”.")).toBe("1240 orders. Press No.");
    setLang("hi");
    expect(speakable("कमाई ₹60.80 घट गई")).toBe("कमाई 60 रुपये 80 पैसे घट गई");
  });
  it("speaks in short pieces, without cutting an amount", () => {
    expect(piecesToSay("It was ₹1.50. Now less.\nWhy? पहली बात। दूसरी।")).toEqual(["It was ₹1.50.", "Now less.", "Why?", "पहली बात।", "दूसरी।"]);
  });
  it("sends long texts to the natural voice in parts the server takes, and loses nothing", () => {
    const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i} of the plan.`).join(" ");
    const parts = partsToSay(long);
    expect(parts.length).toBeGreaterThan(2);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(MAX_SAY);
    expect(parts.join("\n").split("\n").join(" ")).toBe(long);
  });
  it("says who gets the words when the natural voice is on", () => {
    expect(replyTo("privacy", shop).lines.join(" ")).not.toContain("Microsoft");
    expect(replyTo("privacy", { ...shop, naturalVoice: true }).lines.join(" ")).toContain("Microsoft");
  });
});
