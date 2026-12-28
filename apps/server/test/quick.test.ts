import { describe, expect, it } from "vitest";
import { LlmError } from "../src/llm/errors";
import { QuickGemini, type Resting } from "../src/llm/quick-gemini";

type Reply = string | LlmError | { slow: LlmError; ms: number };
function setup(replies: Record<string, Reply[]>, resting?: Resting) {
  let time = 0;
  const asked: string[] = [];
  const models = Object.entries(replies).map(([name, list]) => ({
    name,
    gemini: {
      ask: async () => {
        asked.push(name);
        const r = list.length > 1 ? list.shift()! : list[0]!;
        if (typeof r === "string") return { raw: r, model: name };
        if (r instanceof LlmError) throw r;
        time += r.ms;
        throw r.slow;
      },
    },
  }));
  return { asked, quick: new QuickGemini(models, 10_000, resting, () => time), pass: (ms: number) => void (time += ms) };
}
const req = { system: "s", prompt: "p", schema: {} };
const quota = (ms?: number) => new LlmError("quota", "limit", 429, ms);
const slow = { slow: new LlmError("timeout", "slow"), ms: 10_000 };

describe("quick jobs", () => {
  it("move on at once, and don't wait for the same model again", async () => {
    const { asked, quick, pass } = setup({ a: [slow, "a"], b: ["b"] });
    expect((await quick.ask(req)).model).toBe("b");
    expect((await quick.ask(req)).model).toBe("b");
    expect(asked).toEqual(["a", "b", "b"]);
    pass(6 * 60_000);
    expect((await quick.ask(req)).model).toBe("a");
  });

  it("leave out a model that is over its limit for the day, and share what they learned", async () => {
    const resting: Resting = new Map();
    const first = setup({ a: [quota(40_000_000)], b: [quota()] }, resting);
    await expect(first.quick.ask(req)).rejects.toMatchObject({ kind: "quota" });
    const second = setup({ a: ["a"], b: ["b"] }, resting);
    expect((await second.quick.ask(req)).model).toBe("b"); // its minute isn't over, but it's the only one left
    expect(second.asked).toEqual(["b"]);
    await expect(setup({ a: ["a"] }, resting).quick.ask(req)).rejects.toMatchObject({ kind: "quota" });
  });

  it("skip a model this key can't use, but stop when the key itself is refused", async () => {
    const wrong = setup({ a: [new LlmError("model", "no such model", 404)], b: [new LlmError("bad_request", "no", 400)], c: ["c"] });
    expect((await wrong.quick.ask(req)).model).toBe("c");
    const refused = setup({ a: [new LlmError("auth", "refused", 403)], b: ["b"] });
    await expect(refused.quick.ask(req)).rejects.toMatchObject({ kind: "auth" });
    expect(refused.asked).toEqual(["a"]);
  });

  it("stop when the time is up", async () => {
    const { asked, quick } = setup({ a: [slow], b: [slow], c: ["c"] });
    await expect(quick.ask({ ...req, deadline: 15_000 })).rejects.toMatchObject({ kind: "timeout" });
    expect(asked).toEqual(["a", "b"]);
  });
});
