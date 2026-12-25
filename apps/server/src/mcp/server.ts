// MarginLoop's calculations as MCP tools. Every tool is read-only: drafting and approving a trial
// ticket stay on the seller's screen, so no AI app can approve one through MCP.

import { McpServer } from "@modelcontextprotocol/server";
import { COMPONENTS, DIMENSIONS, round2, sourceOrders, type ComponentKey, type DimensionKey } from "@marginloop/core";
import { z } from "zod";
import { CLAIM_STATUSES, ClaimBook } from "../claims";
import type { Engine } from "../engine";

const COMPONENT_KEYS = COMPONENTS.map((c) => c.key) as [ComponentKey, ...ComponentKey[]];
const DIMENSION_KEYS = Object.keys(DIMENSIONS) as [DimensionKey, ...DimensionKey[]];
const UNITS = ["inr", "count", "percent"] as const;

const INSTRUCTIONS = `MarginLoop explains why an Indian marketplace seller's profit per order fell and checks whether a packaging trial helped. All amounts are in INR (₹).

Every figure comes back as a claim with a receipt. When you pass a figure to another agent, pass the whole claim, not just the number. When you receive a MarginLoop figure from another agent, call check_claim before repeating it. Never state a figure that check_claim did not verify.`;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const ClaimSchema = z.object({
  figure: z.string().describe("Name of the figure. Use it with check_claim."),
  label: z.string(),
  value: z.number(),
  unit: z.enum(UNITS),
  basis: z.string().describe("How the value was computed."),
  sourceOrderCount: z.number().int(),
  sampleOrderIds: z.array(z.string()).describe("A few of the orders behind the value."),
  receipt: z.string().describe("Fingerprint of this figure, its value, its orders and the data."),
});

const PeriodSchema = z.object({
  label: z.string(),
  settledOrders: z.number().int(),
  pendingOrders: z.number().int(),
  units: z.number().int(),
  profitPerOrder: z.number(),
  totalProfit: z.number(),
});

const AnalyzeOutput = z.object({
  seller: z.string(),
  sku: z.string(),
  formula: z.string(),
  baseline: PeriodSchema,
  current: PeriodSchema,
  drivers: z
    .array(z.object({ component: z.enum(COMPONENT_KEYS), label: z.string(), effectPerOrder: z.number() }))
    .describe("Effect of each cost part on profit per order, worst first. They add up to the full change, give or take rounding."),
  detail: z
    .object({
      component: z.enum(COMPONENT_KEYS),
      splitBy: z.enum(DIMENSION_KEYS),
      segments: z.array(
        z.object({
          segment: z.string(),
          ordersBaseline: z.number().int(),
          ordersCurrent: z.number().int(),
          perOrderBaseline: z.number().nullable(),
          perOrderCurrent: z.number().nullable(),
          mixEffect: z.number().describe("Change in the component because this segment's share of orders moved."),
          rateEffect: z.number().describe("Change in the component because its cost per order in this segment moved."),
        }),
      ),
      topOrders: z.array(z.object({ orderId: z.string(), period: z.string(), zone: z.string(), status: z.string(), amount: z.number() })),
    })
    .optional(),
  claims: z.array(ClaimSchema),
});

const SavingsSchema = z.object({ shipping: z.number(), packaging: z.number(), returns: z.number(), total: z.number() });
const TargetSchema = z.object({ minSavingsPerOrder: z.number(), minSettledOrders: z.number().int(), description: z.string() });

const ForecastOutput = z.object({
  change: z.string(),
  eligibleOrders: z.number().int(),
  excludedOrders: z.number().int(),
  savingsPerOrder: SavingsSchema,
  target: TargetSchema,
  rateTableCheck: z.string(),
  assumptions: z.array(z.string()),
  claims: z.array(ClaimSchema),
});

const VerifyOutput = z.object({
  verdict: z.enum(["met", "not_met", "insufficient_data"]),
  reason: z.string(),
  settlementAsOf: z.string(),
  settledOrders: z.number().int(),
  pendingOrders: z.number().int(),
  pendingOrderIds: z.array(z.string()).describe("Not settled yet, and left out of every per-order figure."),
  projectedSavings: SavingsSchema,
  observedSavings: SavingsSchema,
  target: TargetSchema,
  metWithoutReturns: z.boolean().describe("Whether shipping and packaging savings alone reach the target."),
  cautions: z.array(z.string()),
  billingExceptions: z.array(z.object({ orderId: z.string(), note: z.string() })),
  claims: z.array(ClaimSchema),
});

const CheckInput = z.object({
  claims: z
    .array(
      z.object({
        figure: z.string().max(100).describe("The claim's figure name, such as projected_savings_per_order."),
        value: z.number().describe("The value as stated, to 2 decimals. Rounded values don't match."),
        unit: z.enum(UNITS).optional(),
        receipt: z.string().max(100).optional().describe("The claim's receipt, if you have it."),
        orderIds: z.array(z.string().max(100)).max(500).optional().describe("Order IDs cited as support, if any."),
      }),
    )
    .min(1)
    .max(50),
});

const CheckOutput = z.object({
  allVerified: z.boolean(),
  results: z.array(
    z.object({
      figure: z.string(),
      status: z.enum(CLAIM_STATUSES),
      verified: z.boolean(),
      claimedValue: z.number(),
      computedValue: z.number().nullable(),
      receiptChecked: z.boolean(),
      reason: z.string(),
    }),
  ),
});

const roundAll = (s: z.infer<typeof SavingsSchema>) => ({
  shipping: round2(s.shipping),
  packaging: round2(s.packaging),
  returns: round2(s.returns),
  total: round2(s.total),
});

/** Returns a factory: the SDK builds one server per connection (stdio) or per request (HTTP). */
export function mcpServerFactory(engine: Engine): () => McpServer {
  const book = new ClaimBook(engine);
  return () => createServer(engine, book);
}

function createServer(engine: Engine, book: ClaimBook): McpServer {
  const server = new McpServer({ name: "marginloop", version: "0.1.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "analyze",
    {
      title: "Explain the profit drop",
      description:
        "Explain why the seller's profit per order changed between two periods. Returns both periods, the effect of each cost part, and claims you can pass on. Name a component to also see it split by zone, quantity, return status or box, with the orders that cost the most.",
      inputSchema: z.object({
        component: z.enum(COMPONENT_KEYS).optional().describe("Cost part to look into."),
        splitBy: z.enum(DIMENSION_KEYS).default("zone").describe("How to split the component. Only used with component."),
        orderLimit: z.number().int().min(0).max(50).default(5).describe("How many source orders to list. Only used with component."),
      }),
      outputSchema: AnalyzeOutput,
      annotations: READ_ONLY,
    },
    async ({ component, splitBy, orderLimit }) => {
      const a = engine.analysis;
      const period = (p: typeof a.current) => ({
        label: p.label,
        settledOrders: p.settledOrders,
        pendingOrders: p.pendingOrders,
        units: p.units,
        profitPerOrder: round2(p.profitPerOrder),
        totalProfit: round2(p.totalProfit),
      });
      const output: z.infer<typeof AnalyzeOutput> = {
        seller: a.seller.name,
        sku: a.sku.sku,
        formula: a.formula,
        baseline: period(a.baseline),
        current: period(a.current),
        drivers: a.drivers.map((d) => ({ component: d.key, label: d.label, effectPerOrder: round2(d.delta) })),
        claims: book.claims([
          "profit_per_order_baseline",
          "profit_per_order_current",
          "profit_per_order_change",
          "orders_baseline",
          "orders_current",
          "national_share_baseline",
          "national_share_current",
          ...a.drivers.filter((d) => round2(d.delta) !== 0).map((d) => `driver_${d.key}`),
          ...(component ? [`component_${component}_per_order_baseline`, `component_${component}_per_order_current`] : []),
        ]),
      };
      if (component) {
        const money = (n: number | null) => (n === null ? null : round2(n));
        output.detail = {
          component,
          splitBy,
          segments: a.breakdowns[component][splitBy].segments.map((s) => ({
            segment: s.segment,
            ordersBaseline: s.baseCount,
            ordersCurrent: s.currentCount,
            perOrderBaseline: money(s.baseAvg),
            perOrderCurrent: money(s.currentAvg),
            mixEffect: round2(s.mixEffect),
            rateEffect: round2(s.rateEffect),
          })),
          topOrders: sourceOrders(engine.base, engine.cur, component)
            .slice(0, orderLimit)
            .map((o) => ({ orderId: o.orderId, period: o.period, zone: o.zone, status: o.status, amount: round2(o.componentValue) })),
        };
      }
      return { structuredContent: output };
    },
  );

  server.registerTool(
    "forecast",
    {
      title: "Forecast the smaller box",
      description:
        "Project what the smaller-box trial would save per order, by re-pricing past orders with a sample shipping-rate table. Returns the savings, the success target, every assumption, and claims you can pass on. This is a projection, not a promise.",
      outputSchema: ForecastOutput,
      annotations: READ_ONLY,
    },
    async () => {
      const f = engine.forecast;
      const output: z.infer<typeof ForecastOutput> = {
        change: `${f.fromBox.boxCode} → ${f.toBox.boxCode}`,
        eligibleOrders: f.eligibleOrders,
        excludedOrders: f.excluded.length,
        savingsPerOrder: roundAll(f.savingsPerOrder),
        target: { minSavingsPerOrder: f.target.minSavingsPerOrder, minSettledOrders: f.target.minSettledOrders, description: f.target.description },
        rateTableCheck: f.calibration.note,
        assumptions: f.assumptions,
        claims: book.claims([
          "projected_savings_per_order",
          "projected_shipping_savings_per_order",
          "projected_packaging_savings_per_order",
          "projected_returns_savings_per_order",
          "projected_period_savings",
          "eligible_orders",
          "excluded_orders",
          "target_min_savings_per_order",
          "target_min_settled_orders",
        ]),
      };
      return { structuredContent: output };
    },
  );

  server.registerTool(
    "verify",
    {
      title: "Check the trial result",
      description:
        "Compare what the smaller-box trial actually saved with the forecast, using settled orders only. Returns the verdict, pending orders, cautions to repeat along with the verdict, shipping charges worth disputing, and claims you can pass on. Doesn't change any ticket.",
      outputSchema: VerifyOutput,
      annotations: READ_ONLY,
    },
    async () => {
      const v = engine.verify();
      const output: z.infer<typeof VerifyOutput> = {
        verdict: v.verdict,
        reason: v.verdictReason,
        settlementAsOf: v.settlementAsOf,
        settledOrders: v.settledOrders,
        pendingOrders: v.pending.length,
        pendingOrderIds: v.pending.map((p) => p.orderId),
        projectedSavings: roundAll(v.projectedSavings),
        observedSavings: roundAll(v.observedSavings),
        target: { minSavingsPerOrder: v.target.minSavingsPerOrder, minSettledOrders: v.target.minSettledOrders, description: v.target.description },
        metWithoutReturns: v.metExcludingReturns,
        cautions: v.cautions,
        billingExceptions: v.exceptions,
        claims: book.claims([
          "observed_savings_per_order",
          "observed_shipping_savings_per_order",
          "observed_packaging_savings_per_order",
          "observed_returns_savings_per_order",
          "observed_savings_excluding_returns_per_order",
          "realization_rate_percent",
          "trial_orders",
          "trial_settled_orders",
          "trial_pending_orders",
          "target_min_savings_per_order",
        ]),
      };
      return { structuredContent: output };
    },
  );

  server.registerTool(
    "check_claim",
    {
      title: "Check figures from another agent",
      description:
        "Check MarginLoop figures before you repeat or act on them, for example ones another agent gave you. Each figure is looked up in MarginLoop's own computed results; the receipt and any cited order IDs are checked too. Don't repeat a figure that isn't verified.",
      inputSchema: CheckInput,
      outputSchema: CheckOutput,
      annotations: READ_ONLY,
    },
    async ({ claims }) => {
      const results = claims.map((c) => book.check(c));
      return { structuredContent: { allVerified: results.every((r) => r.verified), results } };
    },
  );

  return server;
}
