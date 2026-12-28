# Submission text

**Track:** Open Innovation / AI for India

## Title and subtitle

**MarginLoop**: why did my profit fall, and did my fix work?

## One line

MarginLoop tells a small Indian seller why their profit per order fell, and whether the change they tried really helped, in English or Hindi, by touch or by voice.

## Short version (about 100 words)

Small marketplace sellers in India see their sales go up and their profit go down, and their fee reports don't say why. MarginLoop reads the order and payment sheets and answers in one sentence. It suggests one fix, such as a smaller box, and starts nothing until the seller says yes. Once the payments arrive, it says whether the fix worked. Our code calculates every number. Gemini writes, translates and listens. A second Gemini model checks the wording. Two more agents help over the open A2A protocol: Drilldown explains a change, and TriageAgent writes complaints about extra delivery charges. The seller decides.

## Full version

**The problem.** In a festive month a seller can ship far more orders and earn less on each. Discounts, returns, delivery slabs and commission all move at once. The marketplace gives them a sheet with many columns. Most small sellers have neither the time nor the training to read it.

**What it does**

1. **Problem.** One sentence and the biggest reasons. In our sample shop: "You earn ₹60.80 less on each order".
2. **Plan.** One fix to try, with the expected saving.
3. **Your OK.** Nothing is saved until the seller says yes to the exact words on the screen.
4. **Result.** Only orders that have been paid for count. Half the orders stay in the old box over the same dates, so the season can't take the credit.

**Orders to check** also points to delivery areas where returns rose more than luck would explain, odd refunds, and delivery charged above the rate list. In our sample lantern shop, national returns went from 2 of 29 orders to 15 of 48, and all 15 came back damaged, so it says to check the padding before trying a smaller box. It says what is worth checking and never accuses anyone.

The seller can use it in English or Hindi, ask by voice, hear the answers, and see everything that happened on the Activity screen, which opens by itself while an agent works. They can also pick a light or dark screen, a colour and a text size.

**How we use Gemini**

| Job | Limit |
|---|---|
| Writes the plan | Only from figures our code calculated. A number that doesn't match stops the draft |
| Checks the wording, with a second model | It can flag or send back a draft. It can't approve one |
| Turns speech into text | The recording isn't kept by MarginLoop |
| Translates what an AI wrote | Not shown if a number changes |
| Runs the chat as an agent: it chooses what to look up, and answers any question | It can only read. It leaves blanks for the numbers, and our code fills them in |

**Agents.** MarginLoop talks to two separate agents over A2A 1.0. Drilldown gets totals only and explains why a number moved. TriageAgent prepares a complaint, then waits for the seller's yes before it files the ticket in its practice system. MarginLoop checks every number they send back. It also offers its own calculations to other agents over MCP, read-only.

**Result in the sample shop.** The smaller box saved ₹32.21 per paid order on delivery and packing, against a goal of ₹30. Compared with orders in the old box on the same dates, the saving was ₹35.66, likely between ₹29.90 and ₹41.41. The saving on returns was too early to call, and the app says so.

**Five sample shops.** Each has a different problem: mixed costs, breakage, a discount that is too big, dearer delivery, and a good month. In one of them the smaller box does not work, and the app says so.

**Built with.** TypeScript, Node.js 22, React 19, Vite 7, Fastify 5, zod, the Google Gen AI SDK with six Gemini models (`gemini-helium`, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-decision-2`, `gemini-3.5-transcribe`), Cloud Run, Firestore, Secret Manager, A2A 1.0, MCP and Vitest. The device's own voice reads aloud. Azure Speech is optional.

**What was new in this sprint.** All of MarginLoop, and the A2A connections. Drilldown and TriageAgent existed before the sprint, and gained an A2A door during it.

**Limits we know of**

- All shop data is made up. No real seller has used it yet.
- Complaints go to a practice system, not to a marketplace.
- The Hindi was written by an AI and needs a review by a Hindi speaker.
- Complaints, Drilldown and the result screen work for the sample shops. An uploaded sheet gets the problem and the plan.
- An uploaded sheet is forgotten when the server restarts.
