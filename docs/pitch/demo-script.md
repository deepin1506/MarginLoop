# Demo script, about 4 minutes

This is for showing the app live. The recorded demo has its own plan: [`video-plan.md`](video-plan.md).

## Before you start

| Check | How |
|---|---|
| Start the demo that needs no internet | `npm run demo`, then open http://localhost:8088 in Chrome |
| Get speech ready, once, while you have internet | **Ask** → **Get talking without internet**. Do it in English, switch to Hindi, and do it again |
| Start clean | Stop the demo with Ctrl+C and start it again. Every start begins from the first screen |
| Sound | Turn it up, and close other tabs that use the mic |
| Slides | Open `docs/pitch/MarginLoop.pptx` next to the browser |

The yellow line on top says this is the demo without internet. Leave it there. If someone asks, say: "The numbers are calculated now. The AI answers are real ones, saved earlier, so that we don't depend on the internet here."

## The demo

| Time | Do | Say |
|---|---|---|
| 0:00 | Stay on the first screen | "This is Kavita. She sells hand-painted mugs from Jaipur. In October she sold more than ever, 190 orders instead of 120. But she earns ₹60.80 less on each one, and her marketplace doesn't tell her why." |
| 0:25 | Point at the three reasons | "MarginLoop does. Bigger discounts, more returns, higher delivery cost. One screen, no report to read." |
| 0:45 | Change the language to Hindi, then press **सुनें** | "Kavita prefers Hindi. The whole app changes, and it reads the page to her." |
| 1:05 | Press **पूछें**, then the mic, and say "मेरा मुनाफ़ा क्यों कम हुआ" | "She can also just ask. The answer comes from her own orders." |
| 1:30 | Close the chat, change back to English, press **See the plan**, then **Show Gemini's version** | "Our code worked out that a smaller box saves about ₹38.30 an order. Gemini wrote the plan in plain words. Code checked every number, and a second AI checked the wording." |
| 2:00 | Press **Yes, start this plan** | "Nothing happens until she says yes. Her yes is for exactly these words." |
| 2:15 | On the result screen | "The sample jumps ahead to December. The box saved ₹32.21 an order on delivery and packing. The goal was ₹30. It also says returns look better, but only five came back, so it's too early to thank the box." |
| 2:45 | Scroll to the ₹84.00 card and press **Write my complaint** | "It also found three orders with too much delivery charge. A second agent, TriageAgent, writes the complaint." Activity opens by itself: "Here she can watch it work, step by step. MarginLoop checks every amount in it." Then the app goes back on its own |
| 3:10 | Press **Yes, file it** | "Again, only after her yes. This goes to a practice system, not to a real marketplace." Wait for the app to come back by itself |
| 3:25 | Open **Activity** | "Each job is a card: who worked on it, each step, and the result. One tap opens the same job in the other agent's own app." |
| 3:40 | If there is time: **Problem** → **Change shop** → **Too many items come back broken** → plan → yes → result | On **Orders to check**: "All 15 lanterns that came back from far-away orders were broken, so it says to check the padding first." On the result: "The smaller box made delivery cheaper, but more items came back, so MarginLoop says it didn't save enough." |
| 4:00 | Stop | "Why did my profit fall, and did my fix work? Now Kavita knows both." |

## If something goes wrong

| What happens | What to do |
|---|---|
| The mic doesn't hear you | Type the question, or tap a ready one. Say nothing about it and go on |
| No sound | Read the answer aloud yourself |
| The page looks stuck | Reload it. The plan and the complaint stay as long as the demo runs |
| The laptop won't show the demo | Play the demo video, or use the slides: 4, 7 and 11 tell the same story |

## Questions they may ask

| Question | Answer |
|---|---|
| Can the AI get a number wrong? | "Our code calculates every number. A draft with a number that doesn't match is stopped before the seller can say yes to it." |
| Does it work for other shops? | "There are five sample shops, each with a different problem: breakage, a discount that's too big, delivery, and even a good month. The same code works them all out." |
| Is this real data? | "No. The shops and their orders are made up. It shows that the method works, not how much a real shop will save." |
| How do you know the box helped, and not the season? | "Every second order stayed in the old box over the same dates. Against those, the saving on delivery and packing was ₹35.66, likely between ₹29.90 and ₹41.41." |
| What did you build it with? | "TypeScript, with React on the screen and Fastify on the server. Six Gemini models, Google Cloud Run and Firestore. The agents talk over A2A." Show slides 8 and 9 |
| Why three agents? | "Each does one job and can be used alone. They talk over A2A, an open standard, and MarginLoop checks what comes back." |
| What was built in this sprint? | "MarginLoop, and its connections to the other two. Drilldown and TriageAgent existed before." |
| What about privacy? | "Drilldown gets totals only. An uploaded sheet isn't saved, and its orders are never sent to TriageAgent." |
| What doesn't work yet? | "It isn't connected to a real marketplace, no real seller has used it yet, and a Hindi speaker should review our Hindi." |
