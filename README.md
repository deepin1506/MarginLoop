# MarginLoop

**"Why did profit per order fall, and did the change I tried actually help?"**

MarginLoop is a prototype for small Indian marketplace sellers. It breaks a drop in profit per order into cost components, forecasts a fix, drafts a trial ticket with Gemini that a human approves, then checks the later settlement to see whether the fix worked.

**Try it:** open https://marginloop-230808414132.asia-south1.run.app and press **Try the demo**. No passcode needed.

Built for Gemini 4 Sprints · Open Innovation / AI for India. **All data in this repo is synthetic.** Open source under the [MIT licence](LICENSE).

> **Relation to Drilldown and TriageAgent.** The spec asked to reuse code from these two repos. They
> are private and weren't accessible when this was built, so MarginLoop was written from scratch at
> the spec's file paths. Both existed before this sprint. The
> [connections between them](#agents-that-work-together), over A2A, are new. All three stay separate apps.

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
| `npm run start:connected -- PROJECT_ID` | The app on this computer with Gemini and [the real TriageAgent and Drilldown](#the-helpers-screen-and-settings) |
| `npm run demo` | [The demo without internet](#demo-without-internet) |
| `npm test` | 534 automated checks (core math, the comparison group, API workflow, sign-in, sheet upload, Gemini retries, the second AI check, MCP tools, the Hindi, the voice helper, the activity log, the sample shops, the demo without internet) |
| `npm run typecheck` | TypeScript across core, server, web |
| `npm run fixtures` | Regenerate the synthetic CSVs (deterministic) |
| `npm run fixtures:shops` | Regenerate [the other sample shops](#sample-shops) in `fixtures/shops` (deterministic) |
| `npm run fixtures:uploads` | Rewrite the two sample workbooks in `fixtures/upload-samples` |
| `npm run demo:reset` | Delete local tickets/proposals (`.data/store.json`) for a fresh demo |
| `npm run mcp` | Start the MCP server on stdio. AI apps normally start it themselves |
| `npm run gemini:check` | Time real Gemini calls and check each draft, to pick a model that answers quickly |
| `npm run critic:check` | Measure the second AI check on 21 drafts with a known answer |
| `npm run gemini:probe` | Find out why Gemini is slow: queueing, thinking or the request itself |
| `npm run gemini:models` | List models your `GEMINI_API_KEY` can call |

With no `GEMINI_API_KEY`, ticket drafting uses the **offline template**, the same deterministic test double the automated checks use. The UI labels which drafter wrote each draft. To use Gemini, run `GEMINI_API_KEY=… npm start`. See [Gemini](#gemini) below.

## Sample shops

**Change shop**, by the shop's name, opens a list of five. All of them are made up, and the same calculations work out every one.

| Shop | What went wrong | Profit per order | How it ends |
|---|---|---|---|
| Kalaa Ghar Studio, mugs | Discounts, returns and delivery | ₹125.04 → ₹64.25 | The smaller box works. 3 orders were overcharged by ₹84 |
| Diya Glass Works, lanterns | Items come back broken | ₹143.81 → ₹41.74 | The smaller box breaks more, so the goal isn't reached. 2 orders were overcharged by ₹48 |
| Panipat Home Linen, cushion covers | The discount is too big | ₹238.22 → ₹132.82 | The box is already right, so there is no plan |
| Malabar Spice Box, gift boxes | Delivery costs more | ₹209.18 → ₹154.24 | Too early to say: only 16 of 82 test orders are paid. 1 order was overcharged by ₹36 |
| Channapatna Toy House, toy trains | Nothing: a good month | ₹155.87 → ₹216.46 | The smaller box saves a little more. No overcharge |

Each shop keeps its own plan, ticket, complaint and activity, so switching loses nothing. In the demo without internet, saved AI answers exist only for the first shop. The others work without the AI helpers there, and the app says so.

`npm run fixtures:shops` writes them from [`scripts/generate-shops.ts`](scripts/generate-shops.ts). The MCP server covers the first shop only.

## Demo without internet

```bash
npm run demo
```

Open http://localhost:8088. It needs no key and no connection, and it can run beside the usual app.

- **Calculated now:** every figure, the forecast, the trial result and the checks.
- **Saved earlier:** what the AI helpers say. These are real answers about the sample shop, kept with their dates in [`demo/saved-answers.json`](demo/saved-answers.json): Gemini's plan and its wording check, TriageAgent's complaint and practice ticket, and Drilldown's answers on profit and on shipping.
- **Marked:** each one shows "Saved answer from" and its date, a line on top says this is the demo, and the helpers are never shown as connected.
- **Checked again:** saved answers go through the same checks as new ones. If the numbers stopped matching, the answer would be refused.
- **Not available:** Drilldown's answers on discounts and returns, and open advice. The app says so.
- **Hindi:** the saved answers were translated by hand.
- **Talking:** works in Chrome on a computer. The first time, open **Ask** while you have internet and press **Get talking without internet**, once for each language. Chrome then understands speech on the computer itself. Without that, type or tap the ready questions.

Nothing is saved: each start begins from the first screen. It refuses to run on Cloud Run.

## Demo script (about 4 minutes)

The slides, a script to read from, the video plan, a study guide and the submission text are in [`docs/pitch`](docs/pitch). This section explains what is on each screen.

The app is made for sellers who don't read reports. Each screen gives one plain answer, and the next thing to do stays in view at the bottom. From opening the app to the result takes two taps: **See the plan**, then **Yes, start this plan**. **Help** explains every screen, underlined words explain themselves when tapped, and a four-card tour runs on the first visit. All the charts, tables and proof are one tap away, behind **Show details**.

The seller is **Kalaa Ghar Studio, Jaipur** (synthetic). It sells one SKU, `KGS-MUG-350`, a hand-painted ceramic mug.

**1 · Problem.** The screen says "You earn ₹60.80 less on each order", then the three biggest reasons, then one thing to try. For the full working, open **Show details**. October's festive sale lifted settled orders from **120 → 190** (+58%), but profit per order fell from **₹125.04 → ₹64.25**. The waterfall breaks the −₹60.80 into discounts −₹33.00, returns −₹24.43, forward shipping −₹9.60 and commission +₹6.23 (lower prices mean lower commission). The footer confirms the bars reconcile to the change. Click **Shipping**: split by zone, it's all *mix*. National orders went from 25% → 50% while each zone's rate stayed the same, because the oversized box is billed at the 1 kg slab. Click **Returns**, split by outcome: damaged returns drive it. Every split links to its source orders.

**2 · Plan.** Opening the screen prepares the plan, and nothing is saved until the seller says yes. The exact text the yes is for comes first. **Show details** has the proof: every figure next to its computed value, every cited order ID with the reason it was chosen, the system-set target, and the forecast. Replaying the 171 eligible single-unit October orders in the smaller `B-SLIM` box (13×11×12 cm, molded pulp insert) drops the billed slab from 1 kg to 0.5 kg. Projected saving: **₹38.30 per order** (shipping ₹28.84, packaging ₹5.00, reverse shipping ₹4.46). The calibration badge shows that the sample rate table reproduces all 171 observed shipping fees. Assumptions are listed, including "no reduction in damage assumed". The target, set by code at 80% of projection: **≥ ₹30 per settled order across ≥ 30 settled orders**.

**3 · Your OK.** Tap **Yes, start this plan**. The app saves one ticket and moves on to the result. To show that a second one can't be made, go back to **Plan**, open **Show details** and tap **Say yes again**: the same `ML-…` ID comes back.

**4 · Result.** The sample shop jumps ahead to 20 December. The answer leads with the part that's certain: **₹32.21 saved per order on delivery and packing**, against a goal of ₹30. It says that returns are too early to judge, and offers to dispute ₹84.00 of extra delivery charges. In **Show details**: of 96 trial orders, **58 have settled** and **38 are pending**. Pending orders are listed and kept out of every per-order figure. Observed saving: **₹61.51 per order, target met**. Shipping + packaging alone (₹32.21) clears the target too. The page flags that the returns saving rests on just 5 returns. It also lists 3 orders billed above the projected slab, likely weight disputes to raise with the marketplace.

There, too, is **Was it the new box, or just December?** Every second single-mug order stayed in the old box on the same dates. Against those, the shipping and packaging saving is **proven** (₹35.66, likely ₹29.90 to ₹41.41). The returns saving is **too early to tell** (₹21.60, likely −₹28.96 to ₹72.17).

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

**Verification**, in [`verify.ts`](packages/core/src/verify.ts): shipping and packaging are compared with *the same settled trial orders priced in the old box*, which removes zone-mix differences. Returns are compared with the pre-trial rate, because whether an order gets returned can't be replayed. That makes the returns part a before-and-after comparison, which the next check doesn't rely on. In the fixtures, delivered and returned orders settle with the same lag, so the settled cohort isn't biased toward non-returns.

**Comparison group**, in [`comparison.ts`](packages/core/src/comparison.ts): trial orders against orders kept in the old box on the same dates, using what each was really billed. Each part gets a 95% Welch range, and a verdict only when the data allows one:

| Verdict | When |
|---|---|
| Proven | At least 30 settled orders in each group, and the whole range is a saving |
| Costs more | The same, and the whole range is a loss |
| Too early to tell | Anything else. Returns, and the total that includes them, also need 10 returned orders in each group |

- **It doesn't change the first result.** ₹61.51 and the ticket's verdict stay as they were, and the new result sits beside them.
- **How the sample group was made:** its return rate was fixed before any result was computed, as the September and October average for single-unit orders (32 of 279). It used one random seed, with no re-rolls. By chance it has more national orders than the trial group (59% against 48%), so the app points to the same-order ₹32.21 for shipping and packaging.
- **Not covered yet:** the MCP `verify` tool still returns only the first result, and nothing checks that a real seller kept to every second order.

Out of scope: GST on fees, TCS/TDS, payment-gateway and storage fees.

## Ticket workflow and guardrails

| Concern | Where | Behavior |
|---|---|---|
| Grounded evidence | [`evidence.ts`](apps/server/src/evidence.ts) | Code computes every figure and picks source orders. The model only phrases them. |
| Structured draft | [`drafter/gemini.ts`](apps/server/src/drafter/gemini.ts) | `responseMimeType: application/json` + `responseJsonSchema`, up to 90 s per try |
| Guardrails | [`guardrails.ts`](apps/server/src/guardrails.ts) | Schema check; cited IDs must come from the evidence; every `₹` amount and `%` in the prose must match a computed figure; `figures_used` values must match; no promissory wording |
| Second AI check | [`critic/`](apps/server/src/critic) | After the numbers pass, Gemini Decision 2 answers six yes/no questions about the wording. It can only send a draft back, never approve one |
| Retry | [`workflow.ts`](apps/server/src/workflow.ts) | One retry that feeds the issues from either check back to the model. Still failing → `needs_revision`, which can't be approved |
| Approval binds to preview | `workflow.ts` | The approve call must echo the `draftHash` the seller saw, else `409` |
| Idempotent ticket | `workflow.ts`, [`store/`](apps/server/src/store) | Ticket ID = hash of the trial key (seller, SKU, box change, start date), created with atomic create-if-absent. Retries, double clicks, concurrent requests and a second proposal for the same trial all return the same ticket |

### The second AI check

Code can prove that every number in a draft is right. It can't tell that "this money is yours from the first day" is a promise. So a second model, Gemini Decision 2, reads each draft that Gemini writes and answers six yes/no questions. Does it promise a result, exaggerate, use a figure for the wrong thing, invent a cause, change the trial, or play down the risks?

- **Code decides what each answer means.** The model returns a probability for each problem. At 0.7 or more, the draft goes back to Gemini once with the reason, and a second failure means it can't be approved. From 0.4 to 0.7, the seller is asked to read that part closely.
- **It never replaces the number checks,** and it never sees a draft that failed them.
- **A check that didn't run is never shown as a pass.** The draft still appears, and the screen says to read the wording closely.
- **What it's sent:** the draft, the figures it may quote, the trial and its assumptions. Not the seller's name or the order IDs, unless the draft's own text mentions them.
- **How good is it?** [`evals/critic-cases.ts`](evals/critic-cases.ts) has 21 synthetic drafts. On 25 December 2026, `npm run critic:check` ran them against the real model:

  | | Result |
  |---|---|
  | Drafts with a planted problem, sent back | 14 of 14, each for the planted reason |
  | Good drafts, sent back | 0 of 7 |
  | Median time | 365 ms |

  Every cut-off from 0.3 to 0.9 gave the same split, so 0.7 stayed. This is a small test: the same author wrote the drafts and the questions, the planted problems are fairly plain, and none was written by Gemini. It shows the check works, not how often it will be wrong on real drafts.

## Use your own sheets

Press **Use your own sheets** and upload two months of order and payout data as `.xlsx` or `.csv`, up to 5 MB and 20,000 rows each. To try it, use the two files in [`fixtures/upload-samples`](fixtures/upload-samples) with a unit cost of ₹150. They give the demo's own numbers.

```
sheet → code reads it → Gemini suggests which column is which → seller confirms
      → code writes MarginLoop's CSV format → same validation → same math
```

- **Gemini never supplies a number.** It sees column names and up to 5 sample values per column. Columns that look like names, phones, emails, addresses or tax IDs are sent without samples. That filter works on patterns, so it can miss unusual ones.
- **Without Gemini,** columns are matched by name, and the screen says so.
- **Nothing is guessed.** The seller types the unit cost and anything else the sheet lacks. Those answers are listed beside the results. A missing delivery zone stops the upload.
- **Bad rows are reported, never dropped.** If one payout doesn't equal the sale minus the refund and fees, nothing is calculated.
- **Uploads stay separate and aren't saved.** Each gets a random ID and its own in-memory data and tickets. The server keeps the latest 20 and loses them on restart.

Limits: one product at a time, one row per order, and no GST, TCS or TDS yet, so many real settlement sheets will be refused. The forecast uses sample boxes and sample shipping rates, and warns when they don't match the seller's fees. Verify works only for the demo seller. The MCP tools also stay on the demo data.

## Languages

**Text size and colours.** The **AA** button on every screen makes all text smaller or bigger, in four sizes. It also has a light screen, a dark one or the device's own choice, and four colours. The choices stay on the device.

The whole app works in English and Hindi. A seller can switch at any time, even in the middle of a plan. A full screen says so in both languages while the app changes over.

- **The app's own sentences are translated in advance**, in [`lang/hi.ts`](apps/web/src/lang/hi.ts). They appear at once, cost nothing and work without internet. A check reads the app's source and fails if a screen gains a sentence with no Hindi, or if a translation loses a value or changes a number.
- **Text an AI wrote is translated by Gemini** ([`translate.ts`](apps/server/src/translate.ts)). The app shows a translation only if every sentence has exactly the same numbers and codes as the English, and promises nothing. If one sentence fails twice, the seller sees the English, never a mix.
- **What gets saved doesn't change.** The seller approves the exact English draft, and the screen says so, with a button to read it.

The Hindi was written by an AI. A Hindi speaker should read it before real sellers use it.

## Ask by voice

The **Ask** button is on every screen. A seller can speak, type or tap a ready question, in English, Hindi or a mix, and hear the answer read aloud.

- **The app answers from its own figures** ([`helper.ts`](apps/web/src/helper.ts)). The usual questions are recognised in the browser ([`lang/heard.ts`](apps/web/src/lang/heard.ts)), so they work without Gemini. Everything else goes to the agent below.
- **Detailed questions.** One order by its number, which area or order size keeps the least, which orders lost money, how many came back, and totals for a month. The server adds these up from the orders ([`lookup.ts`](apps/server/src/helper/lookup.ts)).
- **Follow-up questions.** "Why is that?", "and returns?" or "in which area?" are understood from what was asked just before.
- **An agent answers everything else** ([`agent.ts`](apps/server/src/helper/agent.ts)): mixed questions, worries, unclear ones, and questions that have nothing to do with the shop. Gemini chooses what to look up from a list of read-only lookups ([`tools.ts`](apps/server/src/helper/tools.ts)), sees what came back, and looks again or answers, in at most five steps. Each step shows as it happens. It can ask the seller something back, suggest the next question, open a screen, or bring in Drilldown or TriageAgent.
- **Free words, fixed facts.** Gemini writes named blanks, such as `{profit_now}`, and MarginLoop fills them in. [`advice.ts`](apps/server/src/helper/advice.ts) turns away an answer that holds a number of its own, a promise, or a claim that it did something. Gemini gets another try. If that fails too, it only picks a topic from a fixed list ([`topics.ts`](apps/server/src/helper/topics.ts)), or the seller gets the nearest calculated answer. The wording and the choice of blank are still Gemini's, so the chat says who wrote it.
- **It remembers** ([`memory.ts`](apps/server/src/helper/memory.ts)). Up to 12 short facts the seller told it about the shop and the last 8 questions are saved with the shop's plans, so it still knows them after a restart. Everyone with the passcode shares them. The chat shows the facts and has one button to clear everything. For an uploaded sheet they stay in memory only.
- **The conversation goes on by itself.** One tap starts it. After each answer the helper listens again, until the seller taps **End**, says "stop" or "बस", or turns **Keep talking** off. It also ends after 40 seconds of silence, when the chat closes or the page is hidden, after 15 questions, or after three in a row it couldn't answer.
- **It always says where it is**: listening, writing down, finding the answer, answering, or stopped and why, with what to do next.
- **Words appear as they're said**, in Chrome on a computer. Chrome's own speech service, also from Google, writes them down live ([`voice.ts`](apps/web/src/voice.ts)). The question itself still comes from the recording. Chrome's words are used only when the recording can't be read. In other browsers and on phones, the words show once the seller stops talking.
- **It can't say yes.** Saying "yes, start the plan" opens nothing and saves nothing. The helper explains that only the seller can decide, on the plan's own screen. It can ask TriageAgent to write a complaint, but filing it takes a yes on the result screen.
- **It can ask Drilldown.** When a seller asks about one cost, Drilldown looks for the reason, and each step shows as it happens.
- **Recordings aren't kept.** The mic opens with a tap and stays open until the conversation ends, so the browser may show its mic mark all that time. It records only while the helper says it's listening, 20 seconds at most for a question. The sound goes through the server to Google's speech model with storing turned off, and MarginLoop never saves or logs it. On the free Gemini plan, Google may use it to improve its products, and the note beside the mic says so.
- **Listen** reads a screen or an answer aloud. With an Azure Speech key it uses one natural Indian voice for English and Hindi ([`say.ts`](apps/server/src/helper/say.ts)). Without the key, without internet, or after 20,000 characters in a day, the device's own voice takes over. Hindi then needs a Hindi voice on the device, and the app says so when there is none. Microsoft gets the words that are read, and says it doesn't store them.

Browsers allow the mic only on `https` addresses and on `localhost`. Without `GEMINI_API_KEY`, typing and reading aloud still work.

## What happened, when, and who did it

The **Activity** screen shows one card for each job: a question to Drilldown, a complaint with TriageAgent, a plan. A card says who has the work right now, ticks off each step with its time, and ends with the answer, the ticket number or the reason it stopped. The three agents are on top, each with a link to its own screen.

- **It opens by itself.** Asking Drilldown or TriageAgent opens Activity, and when the work is done the app goes back to the answer. **Stay here** or leaving the screen stops that ([`follow.ts`](apps/web/src/follow.ts)).
- **It's live.** Cards move by themselves. Drilldown and TriageAgent say when each of their steps began ([`jobs.ts`](apps/server/src/jobs.ts) builds the cards), and each card links to the same job in their app: Drilldown draws charts of the figures, TriageAgent shows its steps. The menu says so on every other screen ([`live.tsx`](apps/web/src/live.tsx)). The page asks every few seconds instead of keeping one request open, because Cloud Run charges for open requests.
- **The full record, line by line** is folded away below the cards: payments checked, sign-ins and failures too. The server writes each line as it happens ([`activity.ts`](apps/server/src/activity.ts)) and keeps the newest 200 with the tickets, so they survive a refresh and a restart. The lines about an uploaded sheet go when the upload goes.
- A spoken question is listed as "You asked the helper something by voice." What a seller says or types to the helper, the reason for a no, and passcodes are never written there.
- The same failure within ten minutes is one line. If a line can't be saved, the work it describes still goes on.

## Agents that work together

MarginLoop asks two separate agents for help, each in its own repo. They talk over [A2A](https://a2a-protocol.org) 1.0, using the official SDKs on both sides.

| Agent | Built with | What MarginLoop asks it |
|---|---|---|
| **Drilldown** | TypeScript | Why did this number move? |
| **TriageAgent** | Python, LangGraph | Prepare a dispute for these overcharged orders |

### Drilldown explains a change

The Problem screen offers fixed questions: why profit per order moved, and why its biggest costs did.

| Step | Who | What happens |
|---|---|---|
| 1 | MarginLoop | Adds up the settled orders by delivery zone, outcome and units. Sends those totals only, never an order number, a date or a name |
| 2 | Drilldown | Refuses totals that don't add up. Works out whether the mix of orders changed or the averages did |
| 3 | Drilldown | Gemini writes the answer, and Drilldown checks it. If that fails twice, it uses sentences built from the numbers |
| 4 | MarginLoop | Checks the answer again against its own figures: every number, whose number it is, and which way it moved |
| 5 | Seller | Sees the checked answer, who worded it, and each step as it happened |

In the demo, shipping per order rose ₹9.60 although no zone got more expensive: national orders went from 25% to 50% of all orders.

If either app restarts halfway, MarginLoop asks again by itself. Finished answers are saved, and new figures never show an old answer. The checks cover numbers and directions, not every possible claim in words.

### TriageAgent prepares a dispute

Verify finds settled trial orders whose shipping was billed above the rate table: 3 orders, ₹84.00 in the demo. MarginLoop can ask TriageAgent to prepare the dispute.

| Step | Who | What happens |
|---|---|---|
| 1 | Seller | Taps **Write my complaint** on the Result screen |
| 2 | MarginLoop | Sends the order rows and amounts it calculated. No free text and no names |
| 3 | TriageAgent | Picks the team, writes the ticket, then stops and asks for approval (`INPUT_REQUIRED`) |
| 4 | MarginLoop | Checks every order and amount against what it sent. An extra or changed figure stops the proposal |
| 5 | Seller | Reads the exact ticket, then approves or rejects it |
| 6 | TriageAgent | Files it only if the approval carries that proposal's fingerprint |

**The ticket goes into TriageAgent's practice ticket system, not to a real marketplace.** Only the sample orders are ever sent: MarginLoop refuses to send an uploaded sheet's orders.

If the answer to an approval gets lost, MarginLoop says it doesn't know whether the ticket was filed. The next click looks the job up and doesn't file again.

**Nothing is lost on a refresh or a restart.** Both agents save every step, and each one picks up where it stopped. The Result screen keeps the filed ticket's text, a list of what happened, and a link to the same dispute on TriageAgent's own site. A link is shown only if it leads to `TRIAGE_AGENT_URL`. TriageAgent needs a database for this on a host that wipes its disk (its `DATABASE_URL`). Without one, a restart there forgets the dispute, and MarginLoop says so.

### The Helpers screen and settings

The **Helpers** screen shows each AI helper inside MarginLoop with its last job, and the card each separate agent publishes about itself. It says "Connected" only after reading the card and having the key accepted.

| Setting | What it is |
|---|---|
| `TRIAGE_AGENT_URL` | TriageAgent's address. Must be `https://`, except on your own computer |
| `TRIAGE_AGENT_KEY` | Its `API_KEY`. MarginLoop sends it only to that address |
| `DRILLDOWN_URL` | Drilldown's address, with the same rule |
| `DRILLDOWN_KEY` | Its `A2A_API_KEY`. MarginLoop sends it only to that address |

`npm run start:connected -- PROJECT_ID` sets all four on your own computer: the keys come from Secret Manager straight into the app, and the addresses from the live app's settings. A complaint you approve there is really filed in TriageAgent's practice system.

For each agent, set both or neither. The code is in [`agents/`](apps/server/src/agents).

## MCP server: MarginLoop as tools for other agents

Any AI app that speaks [MCP](https://modelcontextprotocol.io) can use MarginLoop's calculations. All four tools are **read-only**. Drafting and approving a ticket stay on the seller's screen, so an agent can't approve one through MCP.

| Tool | Input | Returns |
|---|---|---|
| `analyze` | Optional `component`, `splitBy`, `orderLimit` | Why profit per order changed, and the orders behind one cost part |
| `forecast` | None | What the smaller box should save, the target, every assumption |
| `verify` | None | Verdict on the trial, pending orders, cautions, charges worth disputing |
| `check_claim` | 1–50 claims | Whether each figure is real, and if not, why |

**Claude Code:** [`.mcp.json`](.mcp.json) registers the server for this folder. Run `npm install`, open a new session here and approve `marginloop` when asked. Then try: *"Use marginloop to explain why profit per order fell."*

**Over HTTP:** `npm start` also serves the tools at `http://localhost:8080/mcp`.

| Setting | Who can call `/mcp` |
|---|---|
| Nothing set | Only programs on this computer |
| `MCP_API_KEY` | Only callers that send `Authorization: Bearer <key>`, this computer included |
| `MCP_API_KEY` + `MCP_ALLOWED_HOSTS` | The same, and the service also answers on those hostnames. Needed on Cloud Run |

The server won't start with `MCP_ALLOWED_HOSTS` but no key. To connect Claude Code to a deployed copy:

```bash
claude mcp add --transport http marginloop-live https://<service-url>/mcp --header "Authorization: Bearer <key>"
```

The key only covers `/mcp`. The web app has its own sign-in, below.

### Sign-in for the web app

Without a passcode, the app only answers on the computer it runs on. Set `APP_PASSCODE` (at least 12 characters) and visitors must type it before they can see or approve anything. A session lasts 12 hours, and changing the passcode ends every session. On Cloud Run the server won't start without it.

It's one shared passcode, not seller accounts: everyone who has it sees and approves the same things. Each wrong guess waits half a second, but nothing locks out repeated guesses, so use a long random passcode.

**Try the demo.** With `GUEST_DEMO=1`, the sign-in screen also has a button that lets anyone in without the passcode ([`guests.ts`](apps/server/src/guests.ts)):

- **Each visitor gets a separate copy of the sample shops.** It starts from the first screen. Nobody else sees it, and it can't see or change what was saved with the passcode.
- **It's kept in memory only.** A visit is forgotten when the server restarts, after 12 hours, or when 200 newer visitors have come. To start again, sign out and press the button again.
- **What it can spend is limited.** Gemini, the other agents and uploads have a limit per visitor, and one a day for all visitors together. One address can start 60 visits an hour. The counts go back to zero when the server restarts.
- **Complaints are shared in one place.** A complaint that a visitor approves is really filed in TriageAgent's practice system, next to everyone else's.

### Numbers with receipts

When agents pass numbers along, one agent's invented figure can become the next agent's fact. So every MarginLoop figure travels as a **claim**:

```json
{
  "figure": "projected_savings_per_order",
  "label": "Projected savings per eligible order",
  "value": 38.3,
  "unit": "inr",
  "basis": "Each eligible order re-priced in the new box with the sample rate table, then averaged over eligible orders",
  "sourceOrderCount": 171,
  "sampleOrderIds": ["…"],
  "receipt": "mlr1-…"
}
```

The receiving agent sends it to `check_claim`, which looks the figure up in MarginLoop's own results:

| Status | Meaning |
|---|---|
| `verified` | Matches the computed value, and the receipt and cited orders if given |
| `unknown_figure` | MarginLoop computes no such figure |
| `value_mismatch` | Wrong number. The right one is returned |
| `unit_mismatch` | For example, a percentage given as rupees |
| `unsupported_orders` | A cited order isn't behind this figure. Pending orders fail here for observed savings |
| `receipt_mismatch` | The receipt was altered or issued from different data |

The receipt is a fingerprint, **not a signature**. The proof is that MarginLoop looks the number up again. The receipt only shows that both sides mean the same data. The code is in [`claims.ts`](apps/server/src/claims.ts) and [`mcp/`](apps/server/src/mcp). The Gemini draft's evidence uses the same figure list.

## Gemini

1. Get a key in Google AI Studio and run `GEMINI_API_KEY=… npm run gemini:models` to see which models your key can call.
2. Run `npm run gemini:check` to see which one answers quickly today, then `npm start`.

   | Setting | Default | What it does |
   |---|---|---|
   | `GEMINI_MODEL` | `gemini-helium` | Tried first for tickets |
   | `GEMINI_BACKUP_MODEL` | `gemini-4-hydrogen,gemini-3.8-flash` | Tried next for tickets, in this order. Empty turns them off |
   | `GEMINI_QUICK_MODELS` | `gemini-3.8-flash,gemini-3.5-flash-lite,gemini-4-hydrogen` | For the chat, translating and matching columns. When one is busy, slow or over its limit, it rests and the next one answers ([`quick-gemini.ts`](apps/server/src/llm/quick-gemini.ts)) |
   | `GEMINI_THINKING` | `low` | Gemini 4 thinks at `high` by default, which is slow. Code checks every figure, so `low` is enough |
   | `GEMINI_CRITIC_MODEL` | `gemini-decision-2` | Reads the wording of each draft Gemini writes. Empty turns the second check off |
   | `GEMINI_SPEECH_MODEL` | `gemini-3.5-transcribe` | Writes down what sellers say. The first quick model steps in when it can't be used. Empty turns talking off |
   | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | | Read aloud with a natural voice. Set both or neither |
   | `AZURE_SPEECH_VOICE` | `en-IN-Arjun:DragonHDLatestNeural` | Any Azure voice that speaks both languages |
3. **Refine the prompt in AI Studio.** Paste [`prompts/ticket-draft.system.md`](prompts/ticket-draft.system.md) as the system instruction. Paste the JSON schema from [`drafter/types.ts`](apps/server/src/drafter/types.ts) (`TICKET_DRAFT_JSON_SCHEMA`) as structured output. Use the evidence JSON from any proposal (`GET /api/proposals/:id` → `evidence`) as the user turn. Iterate, then paste the improved instruction back into the `.md` file. The server loads it at startup.

The automated checks never call Gemini. They use `FakeDrafter` and a stubbed SDK client ([`test/gemini.test.ts`](apps/server/test/gemini.test.ts)).

### Nobody waits for Gemini

On the free tier, Gemini 4 often queues requests. On 25 December 2026, the first words of a ticket took from 7 seconds to over a minute to arrive, and writing the rest took about 3 more.

So the seller gets an offline draft at once, while Gemini writes its own version. When that passes the checks, a **Show Gemini's version** button appears. The text never changes by itself. Each version is a separate proposal with its own hash, so approving one never approves the other, and there's still one ticket per trial.

Browsers can't wait that long on one request: Safari dropped a live draft after about 60 seconds, although Gemini finished it at 101. So Gemini's version is a job ([`draft-jobs.ts`](apps/server/src/draft-jobs.ts)). The page starts it, then keeps asking for it in requests of at most 20 seconds. A dropped connection or a refresh doesn't lose it, but a server restart does, and then the page offers to ask Gemini again.

### When Gemini fails

| Problem | What happens |
|---|---|
| Busy, over its limit or too slow | For a ticket, up to 6 tries within 3 minutes, switching between the main and backup models. A model that never answers is skipped after that. Then the offline draft stays. For the chat, translations and columns, each quick model gets one try, and one that fails rests for a while. Then the chat says that Gemini isn't answering and gives the nearest answer from the seller's own figures, and columns are matched by name |
| Wrong key, wrong model name or a rejected request | Stops at once and says what to fix. No draft |
| A draft with a number MarginLoop didn't compute, or wording the second check stops | One more try with the problems listed, then `needs_revision` |
| The second check can't answer | Up to 3 tries within 20 seconds. Then the draft is shown, marked as not checked |

Every try is logged with its result, wait and model, plus token counts for drafts and columns, never the key or the prompt.

## API

Requests are about the demo seller unless they carry an `x-dataset-id` header with an upload's ID.

| Method | Path | |
|---|---|---|
| GET | `/api/health` | Store and drafter in use |
| GET | `/api/analysis` | Headline, waterfall, drivers, mix/rate breakdowns |
| GET | `/api/analysis/orders?component=&period=&dimension=&segment=` | Source orders behind a component |
| GET | `/api/checks` | Orders to check: areas where returns jumped, odd refunds, delivery above the rate list |
| GET | `/api/forecast` | Smaller-box forecast, assumptions, target, replayed orders |
| GET, POST | `/api/session` | Whether you're signed in; sign in with `{ passcode }` |
| POST | `/api/session/sign-out` | |
| POST | `/api/uploads/files` | One file as raw bytes, with its name in `x-file-name` |
| POST | `/api/uploads/suggest`, `/api/uploads/inspect` | Suggested columns; values that need a meaning |
| POST | `/api/uploads` | The confirmed columns and answers → `datasetId` |
| GET | `/api/shops` | The sample shops to choose from. Send a shop's `id` as `x-dataset-id` with any other call to work in it |
| GET | `/api/dataset` | What the seller typed, and how the sheets were read |
| POST | `/api/proposals` with `{"offline": true}` | A draft at once, without Gemini |
| POST | `/api/proposals` | Draft + guardrails → `awaiting_approval` or `needs_revision` |
| POST | `/api/drafts` | Starts the same draft as a job → `202` with a `draftId` |
| GET | `/api/drafts/:id` | Waits up to 20 s → `writing`, `done` with the proposal, or `failed` with the reason |
| POST | `/api/proposals/:id/approve` | `{ draftHash, approvedBy }` → `201` created / `200` existing |
| POST | `/api/proposals/:id/reject` | |
| GET | `/api/tickets`, `/api/tickets/:id` | |
| POST | `/api/tickets/:id/verify` | Loads the later settlement, stores the verdict on the ticket |
| GET | `/api/dispute?waitMs=` | The overcharged orders and where their dispute stands. Waits up to `waitMs` while TriageAgent works |
| POST | `/api/dispute` | Asks TriageAgent to prepare the dispute → `202` |
| POST | `/api/dispute/decision` | `{ approved, proposalHash, approvedBy }` → files that exact proposal, or drops it |
| GET | `/api/explain?waitMs=` | The questions for Drilldown and where each one stands. Waits up to `waitMs` while it works |
| POST | `/api/explain` | `{ question, again }` → `202`. `again` asks for a new answer when there already is one |
| POST | `/api/translations` | `{ lang, kind, id }` → an AI-written plan, ticket, answer or dispute in that language. It takes no free text |
| POST | `/api/helper/hear?lang=` | A short WAV recording → `{ text }`. Nothing is kept |
| POST | `/api/helper/lookup` | `{ topic }`, such as `area:shipping`, `worst` or `order:2610 2` → figures from single orders |
| POST | `/api/helper/say` | `{ text, lang }` → an MP3, up to 600 characters |
| POST | `/api/helper/topic` | `{ question, lang, before }` → `{ topic }`, always one from a fixed list. For `advice`, also `{ answer, values }` |
| POST | `/api/helper/ask` | `{ question, lang, before }` → one JSON object to a line: `{ step }` as each step starts, then `{ done }` with the answer, or with a topic as above |
| GET | `/api/helper/memory` | What the chat remembers about this shop: `{ on, notes, asked }` |
| POST | `/api/helper/forget` | Clears it |
| GET | `/api/activity` | What happened, newest first, at most 200, what's running, and the job cards: `{ entries, working, now, board }`. With `?after=ID`, `entries` is `null` when nothing is newer. With `?have=NAME`, `board` is `null` when it hasn't changed |
| GET | `/api/agents` | The AI helpers and connected agents, with their last jobs |
| POST | `/api/agents/check` | Reads each agent's card and tries its key |
| POST | `/mcp` | The MCP tools above, for other agents. Needs the key when `MCP_API_KEY` is set |

## Layout

```
packages/core/        Pure TypeScript calculations (no I/O): profit, contribution, forecast, verify, CSV validation
apps/server/          Fastify API, MCP server, Gemini drafter, guardrails, second AI check, workflow, A2A client, memory/file/Firestore stores
apps/web/             React + Vite UI. A simple screen per step with the details behind it, and layouts for phone, tablet and laptop (App.tsx, ui.tsx, styles.css). Plain words and their meanings are in words.ts, and translations in lang/
fixtures/             Synthetic orders, settlements, boxes, rate table, manifest.json
scripts/              Fixture generator, Gemini checks and timings
evals/                Drafts with a known answer, to measure the second AI check
prompts/              Ticket system instruction (AI Studio-editable)
Dockerfile            Single Cloud Run image
```

## Running on Cloud Run

The app has been running on Cloud Run in Mumbai since 25 December 2026, behind a passcode. Without the passcode, every data route tried answered `401` and `/mcp` answered `403`.

Done once per project (replace `PROJECT_ID`):

```bash
gcloud services enable run.googleapis.com firestore.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com billingbudgets.googleapis.com --project=PROJECT_ID
```

```bash
gcloud firestore databases create --location=asia-south1 --type=firestore-native --project=PROJECT_ID
```

```bash
gcloud iam service-accounts create marginloop-app --display-name="MarginLoop app" --project=PROJECT_ID
```

```bash
gcloud projects add-iam-policy-binding PROJECT_ID --member=serviceAccount:marginloop-app@PROJECT_ID.iam.gserviceaccount.com --role=roles/datastore.user --condition=None
```

The four secrets. The script hides what you type and lets only the app read it. The last two are TriageAgent's `API_KEY` and Drilldown's `A2A_API_KEY`:

```bash
bash deploy/save-secret.sh passcode PROJECT_ID
```

```bash
bash deploy/save-secret.sh gemini-key PROJECT_ID
```

```bash
bash deploy/save-secret.sh triage-key PROJECT_ID
```

```bash
bash deploy/save-secret.sh drilldown-key PROJECT_ID
```

Then deploy, and keep only the latest images. To run without one of the agents, leave out both of its settings:

```bash
gcloud run deploy marginloop --project=PROJECT_ID --source . --region asia-south1 --service-account marginloop-app@PROJECT_ID.iam.gserviceaccount.com --min-instances 0 --max-instances 1 --cpu 1 --memory 1Gi --cpu-throttling --allow-unauthenticated --set-env-vars STORE=firestore,GUEST_DEMO=1,GOOGLE_CLOUD_PROJECT=PROJECT_ID,TRIAGE_AGENT_URL=https://TRIAGE_AGENT_HOST,DRILLDOWN_URL=https://DRILLDOWN_HOST --set-secrets GEMINI_API_KEY=gemini-api-key:latest,APP_PASSCODE=app-passcode:latest,TRIAGE_AGENT_KEY=triage-agent-key:latest,DRILLDOWN_KEY=drilldown-key:latest
```

```bash
gcloud artifacts repositories set-cleanup-policies cloud-run-source-deploy --project=PROJECT_ID --location=asia-south1 --policy=deploy/image-cleanup.json --no-dry-run
```

### Keeping the cost near zero

Free limits, read from Google's pricing pages on 25 December 2026. They can change.

| Service | Free each month | How this setup stays under it |
|---|---|---|
| Cloud Run | 180,000 CPU-seconds, 360,000 GiB-seconds, 2 million requests | Nothing runs when nobody visits, and never more than one instance |
| Firestore | 1 GiB, plus 50,000 reads and 20,000 writes a day | One `(default)` database, with no backups |
| Cloud Build | 2,500 minutes | Used only when deploying |
| Artifact Registry | 0.5 GiB | Only the latest two images are kept |
| Secret Manager | 6 secret versions, 10,000 reads | Four secrets |

Data sent to visitors in India isn't in Cloud Run's free allowance, so expect a very small charge with real traffic.

Before deploying, create a **spend cap** for Cloud Run under Billing → Budgets & alerts. An ordinary budget only sends emails. A spend cap pauses the service, though not instantly, so a little overspending is possible. Firestore, Cloud Build and Artifact Registry don't support caps.

Keep the Gemini key in a **separate project with no billing**. A key in a project on the paid tier is charged per call.

What's done and what remains:

- [x] Build the real image. `gcloud run deploy --source` does this in Google Cloud, so Docker isn't needed here.
- [x] Give the app its own identity, which can use only the database and its own secrets (`deploy/save-secret.sh` grants those).
- [x] Test the Firestore store against the real database. On 25 December 2026, 12 approvals of one draft at the same moment created one ticket, a restarted app returned that same ticket, and Verify saved its result. The test data was removed.
- [x] Make one live Gemini call with a real key. `gemini-helium` wrote a ticket that passed the checks on its first try, in 63 seconds.
- [x] Add sign-in for the web app (`APP_PASSCODE`). `--allow-unauthenticated` only means that anyone can reach the sign-in screen. Real sellers would need their own accounts.
- [ ] To let other agents call `/mcp` there, store a key as the `mcp-api-key` secret, then add `MCP_API_KEY=mcp-api-key:latest` to `--set-secrets` and the service's hostname as `MCP_ALLOWED_HOSTS`. Until then it answers `403`.
- [x] Connect the deployed app to TriageAgent. Both have been live with the connection since 26 December 2026.
- [x] Run one whole dispute between the live apps. On 26 December 2026 the seller asked, approved and got ticket `INC0010001`. TriageAgent took about 3 seconds to write it. Waking it from sleep took about 38 seconds.
- [x] Connect the deployed app to Drilldown. Both have been live with the connection since 26 December 2026, and the first answers arrived that day.
- [ ] Uploads live in one server's memory, so they're forgotten when the app sleeps or restarts. Keep `--max-instances 1`, or they'll vanish between requests.
- [ ] Verify an uploaded trial against a later sheet. Today only the demo seller has one.
- [ ] The "internal ticket" is a Firestore document. Connect it to a real tracker if one is needed.
