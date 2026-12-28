import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv, round2, toCsv } from "@marginloop/core";
import { buildApp } from "../src/app";
import { FakeDrafter } from "../src/drafter/fake";
import { Engine, readFrom } from "../src/engine";
import { geminiAgent } from "../src/helper/agent";
import { runTool, stepOf, TOOLS, type AgentShop } from "../src/helper/tools";
import { MemoryStore } from "../src/store/memory";
import type { Ticket } from "../src/store/types";
import { hi } from "../../web/src/lang/hi";
import { textsOfTheApp } from "../../web/test/texts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const FIXTURES = join(ROOT, "fixtures");
const demoEngine = new Engine(FIXTURES);
const glassEngine = new Engine(join(FIXTURES, "shops", "glass"));

/** Builds a small Engine from demo fixtures, keeping only `limit` orders per month and applying optional settlement tweaks. */
function makeSmallEngine(
  limit: number,
  tweakCurrent?: (rows: Record<string, string>[]) => Record<string, string>[],
): Engine {
  const baseRead = readFrom(FIXTURES);
  const manifest = JSON.parse(baseRead("manifest.json")) as {
    periods: { baseline: { orders: string; settlement: string }; current: { orders: string; settlement: string } };
  };
  const slicePeriod = (pf: { orders: string; settlement: string }, tweak?: (rows: Record<string, string>[]) => Record<string, string>[]) => {
    const orders = parseCsv(baseRead(pf.orders)).slice(0, limit);
    const keep = new Set(orders.map((o) => o.order_id!));
    let settlements = parseCsv(baseRead(pf.settlement)).filter((s) => keep.has(s.order_id!));
    if (tweak) settlements = tweak(settlements);
    const orderCols = Object.keys(orders[0]!);
    const settleCols = Object.keys(settlements[0]!);
    return {
      [pf.orders]: toCsv(orders, orderCols as never),
      [pf.settlement]: toCsv(settlements, settleCols as never),
    };
  };
  const overrides: Record<string, string> = {
    ...slicePeriod(manifest.periods.baseline),
    ...slicePeriod(manifest.periods.current, tweakCurrent),
  };
  return new Engine((f) => overrides[f] ?? baseRead(f));
}

describe("/api/checks and the checks lookup", () => {
  it("serves cached order checks per shop and requires sign-in when locked", async () => {
    const app = await buildApp({
      engine: demoEngine,
      store: new MemoryStore(),
      drafter: new FakeDrafter(),
      shops: [{ id: "glass", engine: glassEngine, store: new MemoryStore() }],
    });

    expect(demoEngine.checks).toBe(demoEngine.checks); // cached readonly instance

    const demoRes = await app.inject({ url: "/api/checks" });
    expect(demoRes.statusCode).toBe(200);
    expect(demoRes.json()).toMatchObject({ returnsComparable: true, returnJumps: [], payouts: [], ratesChecked: true });

    const glassRes = await app.inject({ url: "/api/checks", headers: { "x-dataset-id": "shop-glass" } });
    expect(glassRes.statusCode).toBe(200);
    expect(glassRes.json()).toMatchObject({
      returnsComparable: true,
      ratesChecked: true,
      payouts: [],
      returnJumps: [{ zone: "national", beforeReturned: 2, beforePaid: 29, nowReturned: 15, nowPaid: 48, nowDamaged: 15 }],
    });

    const missing = await app.inject({ url: "/api/checks", headers: { "x-dataset-id": "shop-none" } });
    expect(missing.statusCode).toBe(410);

    const locked = await buildApp({
      engine: demoEngine,
      store: new MemoryStore(),
      drafter: new FakeDrafter(),
      auth: { passcode: "a-long-test-passcode", failureDelayMs: 0 },
    });
    expect((await locked.inject({ url: "/api/checks" })).statusCode).toBe(401);
  });

  it("marks ratesChecked false and skips delivery_overcharged on uploaded sheets", async () => {
    const app = await buildApp({ engine: demoEngine, store: new MemoryStore(), drafter: new FakeDrafter() });
    const sendFile = async (name: string, body: Buffer) =>
      (
        await app.inject({
          method: "POST",
          url: "/api/uploads/files",
          headers: { "content-type": "application/octet-stream", "x-file-name": name },
          payload: body,
        })
      ).json();
    const sep = await sendFile("sep.xlsx", readFileSync(join(FIXTURES, "upload-samples", "sample-september.xlsx")));
    const oct = await sendFile("oct.xlsx", readFileSync(join(FIXTURES, "upload-samples", "sample-october.xlsx")));
    const sheets = [
      { fileId: sep.fileId, tab: sep.tabs[0].name },
      { fileId: oct.fileId, tab: oct.tabs[0].name },
    ];
    const { mapping } = (await app.inject({ method: "POST", url: "/api/uploads/suggest", payload: { sheet: sheets[0] } })).json();
    const seen = (await app.inject({ method: "POST", url: "/api/uploads/inspect", payload: { sheets, mapping, sku: null } })).json();
    const values = Object.fromEntries(
      Object.entries(seen.values as Record<string, { value: string; guess: string | null }[]>).map(([f, vs]) => [
        f,
        Object.fromEntries(vs.map((v) => [v.value, v.guess])),
      ]),
    );
    const created = (
      await app.inject({
        method: "POST",
        url: "/api/uploads",
        payload: { sheets, mapping, values, sku: seen.skus[0]?.value ?? null, weightUnit: seen.weightUnit, answers: { unitCost: 150 } },
      })
    ).json();

    const res = await app.inject({ url: "/api/checks", headers: { "x-dataset-id": created.datasetId } });
    expect(res.statusCode).toBe(200);
    expect(res.json().ratesChecked).toBe(false);
  });

  it("exposes whole-rupee estimates, smaller-box clash guidance, and distinct-order payout counts in the checks lookup", async () => {
    expect(TOOLS.checks).toBeTruthy();
    expect(stepOf("checks")).toBe("Checking which orders deserve a look");

    // 1. Glass before ticket approval: smaller box IS suggested, so warn about padding before trying a smaller box; whole-rupee extra cost; "all {damaged} damaged"
    const glassBeforeTicket: AgentShop = { engine: glassEngine, isUpload: false, ticket: null, complaint: null, drilldown: [] };
    const flagged = runTool("checks", "", glassBeforeTicket)!;
    expect(flagged.facts).toMatchObject({
      jump_national_before_returned: { value: "2" },
      jump_national_before_orders: { value: "29" },
      jump_national_now_returned: { value: "15" },
      jump_national_now_orders: { value: "48" },
      jump_national_damaged: { value: "15" },
    });
    expect(flagged.facts.jump_national_extra_cost?.value).toMatch(/^₹[\d,]+$/); // whole rupees, no paise
    expect(flagged.facts.jump_national_order_a?.value).toBe(glassEngine.checks.returnJumps[0]!.orderIds[0]);
    expect(flagged.say).toContain("all {jump_national_damaged} damaged");
    expect(flagged.say).toContain("padding before trying a smaller box");
    expect(flagged.say).toContain("worth checking and isn't proof of a cause");
    expect(flagged.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);
    expect(flagged.say).not.toMatch(/fraud|fake|cheating|suspicious/i);

    // 2. Glass AFTER ticket approval: no longer suggesting starting the plan -> regular packing sentence
    const glassAfterTicket: AgentShop = {
      ...glassBeforeTicket,
      ticket: { ticketId: "ML-1", target: { minSavingsPerOrder: 20 } } as Ticket,
    };
    const afterYes = runTool("checks", "", glassAfterTicket)!;
    expect(afterYes.say).toContain("checking the packing");
    expect(afterYes.say).not.toContain("before trying a smaller box");

    // 3. Demo shop: comparable returns, nothing flagged
    const demoShop: AgentShop = { engine: demoEngine, isUpload: false, ticket: null, complaint: null, drilldown: [] };
    const calm = runTool("checks", "", demoShop)!;
    expect(calm.facts).toMatchObject({
      biggest_area_returned: { value: "19" },
      biggest_area_orders: { value: "95" },
    });
    expect(calm.say).toContain("Nothing unusual stands out");
    expect(calm.say).toContain("worth checking and isn't proof of a cause");

    // 4. Too few orders in every area (returnsComparable === false) with clean payouts
    const smallClean = makeSmallEngine(10);
    expect(smallClean.checks.returnsComparable).toBe(false);
    const tooFewClean = runTool("checks", "", { engine: smallClean, isUpload: false, ticket: null, complaint: null, drilldown: [] })!;
    expect(tooFewClean.facts.min_area_orders?.value).toBe("20");
    expect(tooFewClean.say).toContain("too few paid orders in each area to compare returns yet");
    expect(tooFewClean.say).toContain("Payouts in the later month look fine.");
    expect(tooFewClean.say).not.toContain("Nothing unusual stands out");
    expect(tooFewClean.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);

    // 5. Too few orders AND a single delivered order with BOTH a refund above sale AND a delivery overcharge:
    //    - only refund_on_delivered + delivery_overcharged (2 flags on 1 order, no double refund_above_sale)
    //    - payout_flags counts 1 distinct order, not 2 flags
    //    - still says returns couldn't be compared yet
    const smallFlagged = makeSmallEngine(10, (rows) =>
      rows.map((r, i) => {
        if (i !== 0 || r.status !== "delivered") return r;
        const sale = Number(r.sale_amount);
        const refund = sale + 50; // refund above sale on a delivered order
        const ship = Number(r.shipping_fee) + 30; // delivery overcharge on the same order
        const net = round2(sale - refund - Number(r.commission) - Number(r.fixed_fee) - ship - Number(r.reverse_shipping_fee));
        return { ...r, refund_amount: String(refund), shipping_fee: String(ship), net_settlement: String(net) };
      }),
    );
    expect(smallFlagged.checks.returnsComparable).toBe(false);
    expect(smallFlagged.checks.payouts).toHaveLength(2);
    expect(smallFlagged.checks.payouts.map((p) => p.code).sort()).toEqual(["delivery_overcharged", "refund_on_delivered"]);
    const tooFewWithPayouts = runTool("checks", "", {
      engine: smallFlagged,
      isUpload: false,
      ticket: null,
      complaint: null,
      drilldown: [],
    })!;
    expect(tooFewWithPayouts.facts.payout_flags?.value).toBe("1"); // 1 distinct order, despite 2 flags
    expect(tooFewWithPayouts.say).toContain("too few paid orders in each area to compare returns yet");
    expect(tooFewWithPayouts.say).toContain("{payout_flags} order in the later month has a payout or charge worth checking");
    expect(tooFewWithPayouts.say).not.toContain("Payouts in the later month look fine.");
    expect(tooFewWithPayouts.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);

    // 6. End-to-end through the chat agent
    const replies = [
      { look: ["checks"] },
      {
        answer:
          "Far-away returns jumped from {jump_national_before_returned} of {jump_national_before_orders} orders to {jump_national_now_returned} of {jump_national_now_orders}, costing about {jump_national_extra_cost} extra. Check your padding before trying a smaller box.",
        show: "problem",
      },
    ];
    const gemini = { ask: async () => ({ raw: replies.shift() ?? {}, model: "m" }) };
    const ans = await geminiAgent(gemini, "sys")({
      question: "Are any orders worth checking?",
      lang: "en",
      before: [],
      shop: glassBeforeTicket,
      memory: { notes: [], asked: [] },
    });
    expect(ans?.steps).toEqual(["Checking which orders deserve a look"]);
    expect(ans?.values.jump_national_extra_cost).toMatch(/^₹[\d,]+$/);
  });

  it("includes the damaged-return warning in the plan lookup on the lantern shop before and after yes, leaving the main shop unchanged", () => {
    const ticket = { ticketId: "ML-1", target: { minSavingsPerOrder: 20 } } as Ticket;
    const glassBefore: AgentShop = { engine: glassEngine, isUpload: false, ticket: null, complaint: null, drilldown: [] };
    const glassAfter: AgentShop = { ...glassBefore, ticket };
    const checksResult = runTool("checks", "", glassBefore)!;

    // Lantern shop before yes
    const planBefore = runTool("plan", "", glassBefore)!;
    for (const key of ["jump_national_now_returned", "jump_national_now_orders", "jump_national_damaged"] as const) {
      expect(planBefore.facts[key]).toEqual(checksResult.facts[key]); // identical blank names, descriptions and values
    }
    expect(planBefore.facts.jump_national_now_returned?.value).toBe("15");
    expect(planBefore.facts.jump_national_now_orders?.value).toBe("48");
    expect(planBefore.facts.jump_national_damaged?.value).toBe("15");
    expect(planBefore.say).toContain(
      "Many orders sent far away came back damaged: {jump_national_now_returned} of {jump_national_now_orders} paid orders came back, all {jump_national_damaged} damaged.",
    );
    expect(planBefore.say).toContain(
      "Suggest checking the padding before trying the smaller box, because a smaller box leaves less room for padding.",
    );
    expect(planBefore.say).toContain("It's worth checking, not proof that the box is the cause.");
    expect(planBefore.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);

    // Lantern shop after yes
    const planAfter = runTool("plan", "", glassAfter)!;
    for (const key of ["jump_national_now_returned", "jump_national_now_orders", "jump_national_damaged"] as const) {
      expect(planAfter.facts[key]).toEqual(checksResult.facts[key]);
    }
    expect(planAfter.say).toContain("Suggest checking the padding on the test orders.");
    expect(planAfter.say).not.toContain("before trying the smaller box");
    expect(planAfter.say).toContain("It's worth checking, not proof that the box is the cause.");
    expect(planAfter.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);

    // Main shop (no return jump): plan answer and blanks are completely unchanged
    const demoBefore: AgentShop = { engine: demoEngine, isUpload: false, ticket: null, complaint: null, drilldown: [] };
    const demoAfter: AgentShop = { ...demoBefore, ticket };
    const demoPlanBefore = runTool("plan", "", demoBefore)!;
    expect(Object.keys(demoPlanBefore.facts)).toEqual(["plan_saving", "plan_orders", "plan_month_saving", "plan_goal"]);
    expect(demoPlanBefore.say).toBe(
      "The plan: send one-piece orders in a smaller box, as a two-week test. The seller hasn't said yes yet. Only they can, with the button on the plan screen.",
    );
    expect(demoPlanBefore.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);

    const demoPlanAfter = runTool("plan", "", demoAfter)!;
    expect(Object.keys(demoPlanAfter.facts)).toEqual(["plan_saving", "plan_orders", "plan_month_saving", "plan_goal"]);
    expect(demoPlanAfter.say).toBe(
      "The plan: send one-piece orders in a smaller box, as a two-week test. The seller already said yes to it.",
    );
    expect(demoPlanAfter.say.replace(/\{\w+\}/g, "")).not.toMatch(/\d/);
  });

  it("keeps screen copy free of 'Fisher' and leaves no unused Orders-to-check Hindi entries", () => {
    const cardSource = readFileSync(join(ROOT, "apps", "web", "src", "components", "ChecksCard.tsx"), "utf8");
    const hiSource = readFileSync(join(ROOT, "apps", "web", "src", "lang", "hi.ts"), "utf8");
    expect(cardSource).not.toMatch(/fisher/i);
    expect(hiSource).not.toMatch(/fisher/i);

    const { keys } = textsOfTheApp();
    const section = hiSource.slice(hiSource.indexOf("// Orders to check"));
    const sectionKeys = [...section.matchAll(/^\s*"((?:\\.|[^"\\])*)"\s*:/gm)].map((m) => JSON.parse(`"${m[1]}"`) as string);
    expect(sectionKeys.length).toBeGreaterThan(20);
    expect(sectionKeys.filter((k) => !keys.has(k))).toEqual([]);
    for (const k of sectionKeys) expect(hi[k]).toBeTruthy();
  });

  it("always tells Gemini about damaged returns, even when it looks nothing up, and only in a shop that has them", async () => {
    const promptFor = async (engine: Engine) => {
      const prompts: string[] = [];
      const gemini = { ask: async (r: { prompt: string }) => (prompts.push(r.prompt), { raw: { answer: "You could check the padding first." }, model: "m" }) };
      const shop: AgentShop = { engine, isUpload: false, ticket: null, complaint: null, drilldown: [] };
      await geminiAgent(gemini, "sys")({ question: "Should I try the smaller box?", lang: "en", before: [], shop, memory: { notes: [], asked: [] } });
      return prompts[0]!;
    };
    expect(await promptFor(glassEngine)).toContain("suggest checking the padding first");
    expect(await promptFor(demoEngine)).not.toContain("padding");
  });
});
