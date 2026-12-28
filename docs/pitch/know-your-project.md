# Know your project

Read this before you present. Part 1 is what you must know, part 2 is the technology, and part 3 is practice questions.

## 1. What you must know

**In one sentence:** MarginLoop tells a small Indian seller why profit per order fell, and whether the change they tried really helped.

**The main rule:** our code calculates every number. Gemini only writes, checks wording, translates and listens. The seller decides.

### The numbers of the mug shop

| What | Number |
|---|---|
| Orders paid, September → October | 120 → 190 |
| Profit per order | ₹125.04 → ₹64.25, so ₹60.80 less (rounded after subtracting) |
| Biggest reasons, per order | Discounts ₹33.00, returns ₹24.43, delivery ₹9.60 |
| What the smaller box should save | ₹38.30 an order |
| Goal | ₹30 an order, over at least 30 paid orders |
| What it saved on delivery and packing | ₹32.21 an order |
| Saving compared with the old box on the same dates | ₹35.66, likely between ₹29.90 and ₹41.41 |
| Overcharged | 3 orders, ₹84.00 |

### What happens to the data

1. The order and payment sheets go in, and strict checks run. Bad data is refused, with the reason.
2. Our code works out profit per order, the reasons, the forecast and the goal.
3. Gemini writes a plan from those figures.
4. Code checks every number in the plan. Then a second Gemini model checks the wording.
5. The seller says yes to those exact words, and one ticket is saved.
6. When payments arrive, code compares the test orders with the old box.
7. Overcharged orders can go to TriageAgent, which writes the complaint and waits for another yes.

### The three agents

| | MarginLoop | Drilldown | TriageAgent |
|---|---|---|---|
| Job | Runs the whole loop and checks everything | Explains why a number moved | Writes and files a complaint |
| Gets | The seller's sheets | Totals only, never an order | The overcharged sample orders |
| Can't | Start anything without a yes | Change anything | File without the seller's yes |
| Built | In this sprint | Before the sprint. Its link to MarginLoop is new | Before the sprint. Its link to MarginLoop is new |

## 2. The technology

### In MarginLoop

| Technology | What it is | What we use it for |
|---|---|---|
| TypeScript 5.9 | JavaScript with types, so many mistakes show before the app runs | All of MarginLoop, about 20,000 lines |
| Node.js 22 | Runs JavaScript on a server | The server |
| Fastify 5 | A small, fast web server framework | The API, and serving the web page |
| React 19 | A library for building screens | Every screen |
| Vite 7 | Builds the web page and reloads it while you work | Building the web app |
| zod 4 | Checks that data has the right shape | Checking what comes from outside |
| Google Gen AI SDK | Google's official library for calling Gemini | Every Gemini call |
| A2A 1.0 | An open standard for agents to talk to each other | Drilldown and TriageAgent |
| MCP | An open standard for giving tools to AI apps | Four read-only tools with our figures |
| Vitest | Runs automated tests | 534 checks |
| npm workspaces | Keeps several packages in one repo | `core` (maths), `server` and `web` |

### On Google Cloud

| Service | What we use it for |
|---|---|
| Cloud Run | Runs the app, in Mumbai. It sleeps when nobody visits, so it costs almost nothing |
| Firestore | Saves plans, tickets, complaints, activity and what the chat remembers |
| Secret Manager | Keeps the keys and the passcode out of the code |
| Cloud Build and Artifact Registry | Build the app and store it for Cloud Run |

### Gemini models

| Model | Job |
|---|---|
| `gemini-helium` | Writes the plan |
| `gemini-4-hydrogen` | Backup for the plan |
| `gemini-3.8-flash` | The chat agent, translating and matching sheet columns, because it answers fast. `gemini-3.5-flash-lite` is its backup |
| `gemini-decision-2` | Checks the wording |
| `gemini-3.5-transcribe` | Turns speech into text |

### In the other two agents

| | Drilldown | TriageAgent |
|---|---|---|
| Language | TypeScript | Python 3.12 |
| Server | Fastify 5 | FastAPI |
| Screens | React 19, Redux Toolkit, AG Grid (tables), Highcharts (charts) | React 18 |
| AI | Gemini 3.1 Flash-Lite | LangGraph (runs the steps and pauses for a yes), LangChain, Gemini 3.1 Flash-Lite |
| Finding help articles | Not needed | FAISS, a search by meaning. This is called RAG |
| Database | PostgreSQL on Neon | PostgreSQL on Neon |
| Hosted on | Render | Render |

### Words you may be asked about

| Word | Meaning |
|---|---|
| Agent | A program that does a job for you, often with AI, and can work with other agents |
| A2A or MCP? | A2A: one agent asks another agent to do a job. MCP: an AI app uses a tool |
| Agent card | A small public page where an agent says what it can do |
| Guardrail | A check that stops a bad AI answer |
| Human in the loop | A person must say yes before something happens |
| Hash | A short fingerprint of a text. If one letter changes, so does the fingerprint. We use it to tie the yes to the exact plan |
| Comparison group | Orders that stayed in the old box over the same dates, so we can tell the box from the season |

## 3. Practice questions

Cover the right side and answer in your own words.

### The idea

| # | Question | Good answer |
|---|---|---|
| 1 | Who is this for? | Small marketplace sellers in India who don't read long reports |
| 2 | Why can sales go up and profit go down? | Each order earns less: bigger discounts, more returns, dearer delivery |
| 3 | What's different from a normal dashboard? | It says one thing to do, asks for a yes, and later checks whether it worked |
| 4 | Why does a smaller box save money? | Delivery is charged by weight or by size, whichever is more. The old box was charged as 1 kg, the new one as 0.5 kg |
| 5 | Does it always say the fix worked? | No. In the glass shop it says no, it didn't save enough, and that it's too early to blame the box for the returns. In the spice shop too few orders are paid to say |

### AI and trust

| # | Question | Good answer |
|---|---|---|
| 6 | Can Gemini get a number wrong? | It can write a wrong one, but our code compares every rupee amount and percentage, and stops the plan if one doesn't match |
| 7 | Why a second AI check? | Code can't tell that "guaranteed savings" is a promise. The second model reads the wording |
| 8 | How good is that second check? | In our small test it caught 14 of 14 bad drafts and passed 7 of 7 good ones. We wrote those drafts ourselves, so it isn't proof for every case |
| 9 | What if Gemini is slow or down? | The seller gets a plan with fixed wording at once. Gemini's version appears when it's ready |
| 10 | Can the AI say yes for the seller? | No. Not by voice, not from another agent and not over MCP |

### The agents

| # | Question | Good answer |
|---|---|---|
| 11 | Why three agents and not one? | Each does one job, has its own app and can be used alone. They're even in different languages, TypeScript and Python, and A2A joins them |
| 12 | What does Drilldown get to see? | Totals only. No order numbers, dates or names |
| 13 | What if another agent sends back a wrong amount? | MarginLoop compares it with its own figures and refuses the answer |
| 14 | Does the complaint reach a real marketplace? | No. It goes to TriageAgent's practice ticket system |
| 15 | What if the internet drops while filing? | MarginLoop says it isn't sure whether it was filed. The next tap looks it up and doesn't file twice |

### Orders to check

| # | Question | Good answer |
|---|---|---|
| 33 | What is Orders to check? | It points to delivery areas where returns rose more than luck would explain, odd refunds, and delivery charged above the rate list. In the lantern shop, national returns went from 2 of 29 orders to 15 of 48, and all 15 came back damaged, so it says to check the padding first |
| 34 | Is it fraud detection? | No. It finds what is worth checking. The data can't prove who is at fault, so the app never accuses anyone |
| 35 | Why no risk score? | We tried one. It did worse than the shop's simple average in two of the three shops we could test, so we left it out |

### The result

| # | Question | Good answer |
|---|---|---|
| 16 | How do you know it was the box and not the season? | Every second order stayed in the old box over the same dates |
| 17 | Why does it say "too early" about returns? | Only five orders came back. That's too few to be sure |
| 18 | Why do you leave some orders out? | They haven't been paid yet, so their real profit isn't known |

### The build and its limits

| # | Question | Good answer |
|---|---|---|
| 19 | Is the data real? | No. All five shops are made up |
| 20 | What did you build in this sprint? | MarginLoop and its links to the other two. Drilldown and TriageAgent existed before |
| 21 | Did you use AI to write the code? | Yes. Say so openly, then explain what you decided: the problem, the rule that code does the maths, and the seller's yes |
| 22 | What does it cost to run? | Close to nothing. It sleeps when nobody visits, runs at most one copy and has a monthly spending cap |
| 23 | Is a seller's sheet private? | An uploaded sheet isn't saved, and its orders never go to TriageAgent. Gemini sees column names and a few sample values, to match the columns |
| 24 | What doesn't work yet? | No real marketplace is connected, no real seller has tried it, one shared passcode and a demo button instead of accounts, and a Hindi speaker should check the Hindi |
| 25 | What comes next? | Try it with real sellers, add more Indian languages, and connect to marketplaces |

### The agent in the chat

| # | Question | Good answer |
|---|---|---|
| 26 | Is your AI deterministic? | The maths, the order of the workflow and the seller's yes are. The chat isn't: Gemini decides what to look up and how to say it, and our code fills in every number |
| 27 | What makes the chat an agent? | It chooses from a list of lookups, sees what came back, and decides to look again, ask the seller something or answer. It can bring in Drilldown or TriageAgent |
| 28 | Is it a persistent agent? | It remembers, but it doesn't run all the time. What the seller told it is saved in Firestore, so it still knows it after a restart. The seller can clear it |

### Why we chose these tools

| # | Question | Good answer |
|---|---|---|
| 29 | Why not Supabase? | We need to save plans, tickets and what the chat remembers, and Firestore does that on Google Cloud next to the app. When many sellers need their own login and their own private data, Supabase would be a good choice |
| 30 | Why A2A and not LangGraph? | We use both. LangGraph runs the steps inside TriageAgent and pauses for a yes. A2A lets three separate apps, in two languages, talk to each other |
| 31 | Do you use a decision model? | Yes, Google's `gemini-decision-2`. It answers yes or no questions about a plan's wording, such as "does this promise a result?", and says how likely each problem is. Our code decides what to do with that. It doesn't replace A2A, because it answers questions and doesn't connect agents |
| 32 | Why not Qdrant in TriageAgent? | It has 19 short help articles, 4 of them for sellers, and FAISS inside the app is enough for that. It found the right article for all 20 test questions on the 15 IT articles, which is a small, easy test. Qdrant makes sense with thousands of documents |
