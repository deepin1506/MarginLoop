# Kaggle write-up

Copy each part into the matching box on Kaggle. Everything below **Project description** goes in the main text box.

| Box | What to put |
|---|---|
| Title | MarginLoop |
| Subtitle | Why did my profit fall, and did my fix work? Answers for small Indian sellers, in Hindi or English |
| Track | Main Track |
| Public GitHub repo | https://github.com/deepin1506/MarginLoop |
| Public project link | https://marginloop-230808414132.asia-south1.run.app (judges press **Try the demo**) |
| Public video | Your YouTube link |

## Project description

**Try it:** open the project link and press **Try the demo**. No passcode needed, and every visitor gets their own copy of the sample shops.

### The problem

Kavita sells hand-painted mugs from Jaipur. In a festive month she got 190 orders instead of 120, but earned ₹60.80 less on each one. Discounts, returns and delivery charges all moved at once, and her marketplace gave her a sheet full of columns, not a reason.

Kavita is a made-up seller, but the question is a common one: **why did my profit fall, and did the change I tried really help?** MarginLoop answers both.

### What it does

1. **Problem.** One sentence and the biggest reasons, in plain words.
2. **Plan.** One fix to try, such as a smaller box, with the expected saving.
3. **Your OK.** Nothing starts until the seller says yes to the exact words on the screen.
4. **Result.** Only paid orders count. Half the orders stay in the old box over the same dates, so the season can't take the credit.

**Orders to check** points to delivery areas where returns rose more than luck would explain, odd refunds, and delivery charged above the rate list. In our sample lantern shop, national returns went from 2 of 29 orders to 15 of 48, and all 15 came back damaged. So it says to check the padding before trying a smaller box. It never accuses anyone.

The whole app works in English and Hindi. A seller can ask by voice, hear the answers and upload their own sheets.

### The main idea: code does the maths, Gemini does the words, the seller decides

A wrong number costs a small seller real money. So our code calculates every figure, and Gemini's words are checked before the seller sees them.

| Job | Gemini model | What keeps it safe |
|---|---|---|
| Write the plan | `gemini-helium`, with `gemini-4-hydrogen` as backup | Every number must match one that our code calculated |
| Check the plan's wording | `gemini-decision-2` | It can send a plan back, never approve one |
| Chat, translate, match sheet columns | `gemini-3.8-flash`, with `gemini-3.5-flash-lite` as backup | Chat answers leave blanks that our code fills. A translation that changes a number isn't shown. The seller confirms the columns |
| Turn speech into text | `gemini-3.5-transcribe` | MarginLoop doesn't keep the recording |

The chat is an agent. It chooses what to look up, reads the results, and looks again or answers, in at most five steps. It can only read, so it can't say yes for the seller.

### Three agents that work together

MarginLoop talks to two separate apps over **A2A 1.0**, an open standard for agents:

- **Drilldown** (TypeScript) explains why a number moved. It gets totals only, never an order number or a name.
- **TriageAgent** (Python, LangGraph) writes a complaint about extra delivery charges. It waits for the seller's yes, then files it in a practice system.

MarginLoop checks the numbers that both send back. The seller can watch each step on the **Activity** screen. Other AI apps can use our calculations over **MCP**, read-only.

### Architecture

- **App:** React 19 and Vite, made for phones first
- **Server:** one TypeScript service on Node.js 22 and Fastify, with the Google Gen AI SDK
- **Google Cloud:** Cloud Run in Mumbai, Firestore for saved plans, Secret Manager for keys
- **Tests:** 534 automated checks. They never call the real Gemini, so they give the same answer every time

### What was hard

**Keeping AI away from the numbers.** Checking the finished text wasn't enough for open chat. So Gemini writes named blanks, such as `{profit_now}`, and our code fills them in. An answer that contains its own number is turned away.

**Catching promises.** Code can check a number, but not a sentence like "this money is yours from the first day". That's the second model's job. In a small test of 21 drafts that we wrote, it sent back all 14 with a planted problem and none of the 7 good ones.

**Slow or busy models.** Quick jobs move to a backup model, and a model that fails rests for a while. If no model can write the plan, the seller still gets one in our own fixed wording, and the screen says so.

**Being honest about results.** MarginLoop says "too early to tell" when there are too few orders. We also tried a risk score for returns. It did worse than the shop's simple average in two of the three shops we could test, so we left it out.

### Results in the sample shops

In the mug shop, the smaller box saved ₹32.21 per paid order on delivery and packing, against a goal of ₹30. Compared with old-box orders on the same dates, the saving was ₹35.66, likely between ₹29.90 and ₹41.41. The saving on returns was too early to call, and the app says so.

In the lantern shop, the same idea fails. Delivery got cheaper, but more lanterns came back, so the app says no. A tool that always says yes isn't worth trusting.

### Limits

- All shop data is made up. No real seller has used it yet.
- Complaints go to a practice system, not to a real marketplace.
- An AI wrote the Hindi, and a Hindi speaker still needs to review it.
- An uploaded sheet gets the problem and the plan. The result, complaints and Drilldown work only for the sample shops. Uploads are forgotten when the server restarts.

### How we built it

We started MarginLoop on 24 December 2026 and added Orders to check and the demo button during the event on 28 December. Drilldown and TriageAgent are our earlier projects, and their A2A connections are new. We used AI coding tools, Claude Code and Google Antigravity.

### What's next

Try it with real sellers and their own sheets, add more Indian languages, and connect to real marketplaces, still only after a seller's yes.
