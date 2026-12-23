# MarginLoop

**"Why did profit per order fall, and did the change I tried actually help?"**

MarginLoop is a prototype for small Indian marketplace sellers. It breaks a drop in profit per order into cost components, forecasts a fix, drafts a trial ticket with Gemini that a human approves, then checks the later settlement to see whether the fix worked.

Built for Gemini 4 Sprints · Open Innovation / AI for India. **All data is synthetic.**

> **Source repos were not reachable.** The spec asked to reuse code from `deepin1506/Drilldown`
> (`contribution.ts`, `WaterfallChart.tsx`, Gemini client) and `deepin1506/TriageAgent`
> (`nodes.py`, `guardrails.py`, `service.py`, `RunDetail.tsx`). Both URLs return 404, and neither
> repo exists under the GitHub account available here. Everything below was written from scratch
> to the spec. Files sit at the spec's paths and names, so the originals can be swapped in.

## Run it locally

Requires Node 22+.

```bash
npm install
```

```bash
npm run build && npm start
```

Open http://localhost:8080. A single Fastify process serves the API and the built React app, the same shape as the Cloud Run service.

For development with hot reload (API on :8080, Vite on :5173 with an `/api` proxy):

```bash
npm run dev
```

Other commands:

| Command | What it does |
|---|---|
| `npm test` | 37 automated checks (core math + API workflow, Gemini test double) |
| `npm run typecheck` | TypeScript across core, server, web |
| `npm run fixtures` | Regenerate the synthetic CSVs (deterministic) |
| `npm run demo:reset` | Delete local tickets/proposals (`.data/store.json`) for a fresh demo |
| `npm run gemini:models` | List models your `GEMINI_API_KEY` can call |

With no `GEMINI_API_KEY`, ticket drafting uses the **offline template**, the same deterministic test double the automated checks use. The UI labels which drafter wrote each draft. To use Gemini, run `GEMINI_API_KEY=… npm start`. See [Gemini](#gemini) below.

## Demo script (about 4 minutes)

The seller is **Kalaa Ghar Studio, Jaipur** (synthetic). It sells one SKU, `KGS-MUG-350`, a hand-painted ceramic mug.

**1 · Analyze.** October's festive sale lifted settled orders from **120 → 190** (+58%), but profit per order fell from **₹125.04 → ₹64.25**. The waterfall breaks the −₹60.80 into discounts −₹33.00, returns −₹24.43, forward shipping −₹9.60 and commission +₹6.23 (lower prices mean lower commission). The footer confirms the bars reconcile to the change. Click **Shipping**: split by zone, it's all *mix*. National orders went from 25% → 50% while each zone's rate stayed the same, because the oversized box is billed at the 1 kg slab. Click **Returns**, split by outcome: damaged returns drive it. Every split links to its source orders.

**2 · Forecast.** Replaying the 171 eligible single-unit October orders in the smaller `B-SLIM` box (13×11×12 cm, molded pulp insert) drops the billed slab from 1 kg to 0.5 kg. Projected saving: **₹38.30 per order** (shipping ₹28.84, packaging ₹5.00, reverse shipping ₹4.46). The calibration badge shows that the sample rate table reproduces all 171 observed shipping fees. Assumptions are listed, including "no reduction in damage assumed". The target, set by code at 80% of projection: **≥ ₹30 per settled order across ≥ 30 settled orders**.

**3 · Ticket.** Click **Draft trial proposal**. The preview shows the draft beside its evidence: every figure next to its computed value, every cited order ID with the reason it was chosen, and the system-set target. Click **Approve & create ticket**, then **Retry approval** a few times. The log shows one `Created` and then `Returned existing` with the same `ML-…` ID.

**4 · Verify.** Click **Load December settlement & verify**. Of 96 trial orders, **58 have settled** and **38 are pending**. Pending orders are listed and kept out of every per-order figure. Observed saving: **₹61.51 per order, target met**. Shipping + packaging alone (₹32.21) clears the target too. The page flags that the returns saving rests on just 5 returns. It also lists 3 orders billed above the projected slab, likely weight disputes to raise with the marketplace.

## How the numbers work

**Profit formula** (per order *i*, INR), in [`packages/core/src/profit.ts`](packages/core/src/profit.ts):

```
profit_i = list_value − discount − commission − fixed_fee − forward_shipping − packaging − cogs − returns
returns  = refund + reverse_shipping − cogs recovered (restockable returns only)
```

That equals `net_settlement − packaging − cogs + recovered_cogs`, and the code asserts the match on every order.

**Profit per order** = Σ profit / *N*, where *N* is the number of **settled** orders in the period. Every component in a period is divided by the same *N*. So the per-order components add up exactly to profit per order, and the waterfall reconciles with zero residual (tested to 1e-9). Orders without a settlement line are pending and are excluded from both the numerator and *N*.

**Contribution analysis**, in [`packages/core/src/analysis/contribution.ts`](packages/core/src/analysis/contribution.ts): `contributionWaterfall` bridges period to period by component. `decomposeByDimension` splits any component's change into segment **mix** (share of orders moved) plus **rate** (cost per order within the segment moved), and the two sum exactly to the change.

**Forecast**, in [`forecast.ts`](packages/core/src/forecast.ts): billed weight = max(dead weight, L×W×H ÷ 5000), rounded up to a 0.5 kg slab, priced from [`fixtures/shipping_rates.csv`](fixtures/shipping_rates.csv). This is a sample table, not an official marketplace rate card.

**Verification**, in [`verify.ts`](packages/core/src/verify.ts): shipping and packaging are compared with *the same settled trial orders priced in the old box*, which removes zone-mix differences. Returns are compared with the pre-trial rate, because whether an order gets returned can't be replayed. In the fixtures, delivered and returned orders settle with the same lag, so the settled cohort isn't biased toward non-returns.

Out of scope: GST on fees, TCS/TDS, payment-gateway and storage fees.

## Ticket workflow and guardrails

| Concern | Where | Behavior |
|---|---|---|
| Grounded evidence | [`evidence.ts`](apps/server/src/evidence.ts) | Code computes every figure and picks source orders. The model only phrases them. |
| Structured draft | [`drafter/gemini.ts`](apps/server/src/drafter/gemini.ts) | `responseMimeType: application/json` + `responseJsonSchema`, temperature 0.2, 30 s timeout |
| Guardrails | [`guardrails.ts`](apps/server/src/guardrails.ts) | Schema check; cited IDs must come from the evidence; every `₹` amount and `%` in the prose must match a computed figure; `figures_used` values must match; no promissory wording |
| Retry | [`workflow.ts`](apps/server/src/workflow.ts) | One retry that feeds guardrail issues back to the model. Still failing → `needs_revision`, which can't be approved |
| Approval binds to preview | `workflow.ts` | The approve call must echo the `draftHash` the seller saw, else `409` |
| Idempotent ticket | `workflow.ts`, [`store/`](apps/server/src/store) | Ticket ID = hash of the trial key (seller, SKU, box change, start date), created with atomic create-if-absent. Retries, double clicks, concurrent requests and a second proposal for the same trial all return the same ticket |

## Gemini

1. Get a key in Google AI Studio and run `GEMINI_API_KEY=… npm run gemini:models` to see which models your key can call.
2. Start with `GEMINI_API_KEY=… GEMINI_MODEL=<model> npm start`. The default `gemini-3.6-flash` was the only Flash ID that appeared in both of Google's current model lists, which disagree with each other. Check it.
3. **Refine the prompt in AI Studio.** Paste [`prompts/ticket-draft.system.md`](prompts/ticket-draft.system.md) as the system instruction. Paste the JSON schema from [`drafter/types.ts`](apps/server/src/drafter/types.ts) (`TICKET_DRAFT_JSON_SCHEMA`) as structured output. Use the evidence JSON from any proposal (`GET /api/proposals/:id` → `evidence`) as the user turn. Iterate, then paste the improved instruction back into the `.md` file. The server loads it at startup.

The automated checks never call Gemini. They use `FakeDrafter` and a stubbed SDK client ([`test/gemini.test.ts`](apps/server/test/gemini.test.ts)).

## API

| Method | Path | |
|---|---|---|
| GET | `/api/health` | Store and drafter in use |
| GET | `/api/analysis` | Headline, waterfall, drivers, mix/rate breakdowns |
| GET | `/api/analysis/orders?component=&period=&dimension=&segment=` | Source orders behind a component |
| GET | `/api/forecast` | Smaller-box forecast, assumptions, target, replayed orders |
| POST | `/api/proposals` | Draft + guardrails → `awaiting_approval` or `needs_revision` |
| POST | `/api/proposals/:id/approve` | `{ draftHash, approvedBy }` → `201` created / `200` existing |
| POST | `/api/proposals/:id/reject` | |
| GET | `/api/tickets`, `/api/tickets/:id` | |
| POST | `/api/tickets/:id/verify` | Loads the later settlement, stores the verdict on the ticket |

## Layout

```
packages/core/        Pure TypeScript calculations (no I/O): profit, contribution, forecast, verify, CSV validation
apps/server/          Fastify API, Gemini drafter, guardrails, workflow, memory/file/Firestore stores
apps/web/             React + Vite UI (WaterfallChart.tsx, four step sections)
fixtures/             Synthetic orders, settlements, boxes, rate table, manifest.json
scripts/              Fixture generator, Gemini model lister
prompts/              Ticket system instruction (AI Studio-editable)
Dockerfile            Single Cloud Run image
```

## Deploying to Cloud Run: what remains

The image and config are written, but **not built or deployed**. This machine has neither Docker nor `gcloud`. Intended steps:

```bash
gcloud firestore databases create --location=asia-south1
```

```bash
printf '%s' "$GEMINI_API_KEY" | gcloud secrets create gemini-api-key --data-file=-
```

```bash
gcloud run deploy marginloop --source . --region asia-south1 --set-env-vars STORE=firestore,GEMINI_MODEL=<model> --set-secrets GEMINI_API_KEY=gemini-api-key:latest
```

Before that's done:

- [ ] Build the Docker image and smoke-test it (`docker build . && docker run -p 8080:8080 -e STORE=memory …`).
- [ ] Grant the Cloud Run service account `roles/datastore.user` and `roles/secretmanager.secretAccessor`.
- [ ] Test `FirestoreStore` against the Firestore emulator or a real database. Idempotency there relies on `DocumentReference.create()` failing with `ALREADY_EXISTS`. It's written but only the in-memory store has been exercised.
- [ ] Make one live Gemini call with a real key and confirm the model ID. Then refine the prompt in AI Studio.
- [ ] **Add authentication.** Approve, reject and verify are open endpoints. Put the service behind IAP or add seller sign-in before sharing a public URL.
- [ ] The fixtures are baked into the image and the verify step reads them from disk. Real use needs CSV upload and a settlement-import flow.
- [ ] The "internal ticket" is a Firestore document. Connect it to a real tracker if one is needed.
