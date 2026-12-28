# Demo video plan

**Record the final script below: about 3 minutes 20 seconds.** Kaggle asks for a public demo video and gives no length, so this one is long enough to show the whole story and short enough to watch to the end. The 5-minute version is kept at the bottom, in case you want to add a scene.

## Set up, once

| Step | How |
|---|---|
| 1. Start with a clean app | Stop MarginLoop if it's running. Then run the command below and open http://localhost:8080 in Chrome. It uses its own save file, so nothing old shows and nothing gets deleted |
| 2. Wake the other two agents | Open **Helpers** and wait until both say **Connected**. They sleep after about 15 minutes without use, so do this again if you take a break |
| 3. Make it easy to read | Chrome window full screen, bookmarks hidden, notifications off (Focus), **AA** → text size **Large**, light screen, blue |
| 4. Test the sound | Record 10 seconds while the app reads aloud, then play it. If the app's voice is missing, turn the speakers up and record with the Mac's microphone |
| 5. Open the slides | `docs/pitch/MarginLoop.pptx`, ready at slide 6 |

```bash
DATA_FILE=.data/final-1.json npm run start:connected -- PROJECT_ID
```

To start from the first screen again, stop the app and use a name you haven't used before, such as `.data/final-2.json`. An old name opens the old plan again.

## How to record

- **Record each scene as its own clip** with ⌘⇧5, then join them in iMovie. If one goes wrong, you only repeat that one.
- **Record the screen first, then your voice** over it in iMovie. Only scene 3 needs live sound.
- **Cut the waiting.** When an agent takes 30 seconds, keep the first and last few seconds and add the text "Waiting shortened". That keeps it honest.
- **Move the mouse slowly,** and rest a second on whatever you talk about.
- **Never show** the passcode, the terminal, API keys or your email.

## The final script

| # | Time | Show and click | Say |
|---|---|---|---|
| 1 | 0:00–0:20 | The first screen, mug shop. Don't touch anything | "Kavita sells hand-painted mugs from Jaipur. In October she sold more than ever: 190 orders instead of 120. But she earns 60 rupees and 80 paise less on each one. Nobody tells her why. MarginLoop does." |
| 2 | 0:20–0:35 | Scroll slowly to the three reasons | "Bigger discounts, more returns, dearer delivery. One screen, in plain words." |
| 3 | 0:35–1:10 | Language → **हिन्दी**. Press **सुनें** for a few seconds. Then **पूछें**, the mic, and say "मेरा मुनाफ़ा क्यों कम हुआ" | "Kavita prefers Hindi. The whole app changes, and it reads to her." *Let the app's voice be heard.* "She can also just ask. The figures come from her own orders." |
| 4 | 1:10–1:40 | Back to **English**. **See the plan**. Tap **Show Gemini's version**. Scroll slowly. Press **Yes, start this plan** | "Our code worked out that a smaller box saves about 38 rupees an order. Gemini wrote the plan. Code checked every number, and a second Gemini model checked the wording. Nothing starts until Kavita says yes." |
| 5 | 1:40–2:00 | The result screen. Open **Show details** and stop at **Was it the new box, or just December?** | "The sample jumps to December. The box saved 32 rupees an order, and the goal was 30. Half the orders stayed in the old box, so we know it wasn't just the season." |
| 6 | 2:00–2:25 | The ₹84.00 card → **Write my complaint**. Activity opens and comes back. Press **Yes, file it** | "It also found three orders with too much delivery charge. Another agent, TriageAgent, writes the complaint. MarginLoop checks every amount, and it's filed in a practice system only after her yes." |
| 7 | 2:25–2:55 | **Problem** → **Change shop** → **Too many items come back broken**. Stop at **Orders to check** for five seconds. Then plan → yes → result | "In this glass shop, all 15 lanterns that came back from far-away orders were broken. So it says: check the padding first. If she tries the smaller box anyway, more come back, and MarginLoop says no, it didn't save enough." |
| 8 | 2:55–3:12 | Slide 6, then slide 8 | "Three agents work together over A2A, an open standard. Drilldown explains why a number moved. MarginLoop runs on Google Cloud with six Gemini models." |
| 9 | 3:12–3:20 | Slide 14 | "Why did my profit fall, and did my fix work? Now Kavita knows both." |

**If Gemini is slow:** the plan appears at once with our own wording. If **Show Gemini's version** doesn't come after about a minute, stop, wait a few minutes and record scene 4 again with a new file name.

## After recording

1. Watch it once with the sound on. Check that no passcode, email or key is visible.
2. Upload it to YouTube as **Public**, because Kaggle asks for a public video.
3. Open the link in a private window to be sure that it plays without signing in.

## The long version, 5 minutes

Only if you want more scenes.

| # | Time | Show and click | Say |
|---|---|---|---|
| 1 | 0:00–0:22 | The first screen, mug shop. Don't touch anything | "Kavita sells hand-painted mugs from Jaipur. In October she sold more than ever: 190 orders instead of 120. But she earns 60 rupees and 80 paise less on each one. Her marketplace doesn't tell her why. MarginLoop does." |
| 2 | 0:22–0:42 | Scroll to the three reasons. Tap an underlined word. Open and close **Help** | "Bigger discounts, more returns, dearer delivery. One screen, in plain words. If a word is new, she taps it. Help explains every screen." |
| 3 | 0:42–1:02 | Language → **हिन्दी**. Let the full screen show. Press **सुनें** for a few seconds | "Kavita prefers Hindi. The whole app changes, and it can read the page to her." *Let the app's voice be heard* |
| 4 | 1:02–1:35 | Press **पूछें**, then the mic. Say "मेरा मुनाफ़ा क्यों कम हुआ". After the answer, say "किस इलाके में सबसे ज़्यादा नुकसान है". Then say "बस" | *Before you press the mic:* "She can also just ask." *After the answers:* "Her words appear as she speaks. It listens again by itself, and the figures come from her own orders." |
| 5 | 1:35–2:10 | Back to **English**. Under **Want to know why?** tap **Why did shipping cost per order go up?**. Activity opens, then the app goes back to the answer. Open **Activity** and tap **See the charts in Drilldown** | "Why did delivery cost more? A second agent, Drilldown, looks for the reason. Activity opens by itself, so she can watch each step. It found that no area got dearer. She just sold more to far-away ones. Drilldown's own app has the charts." |
| 6 | 2:10–2:40 | **See the plan**. Tap **Show Gemini's version**. Scroll slowly. Press **Yes, start this plan** | "Our code worked out that a smaller box saves about 38 rupees an order. Gemini wrote the plan. Code checked every number, and a second Gemini model checked the wording. Nothing starts until Kavita says yes to exactly these words." |
| 7 | 2:40–3:02 | The result screen. Open **Show details** and stop at **Was it the new box, or just December?** | "The sample jumps to December. The box saved 32 rupees an order, and the goal was 30. Half the orders stayed in the old box, so we know it wasn't just the season." |
| 8 | 3:02–3:40 | The ₹84.00 card → **Write my complaint**. Activity opens and comes back. Read it, then **Yes, file it**. Open **See this dispute in TriageAgent** | "It also found three orders with too much delivery charge. A third agent, TriageAgent, writes the complaint, and MarginLoop checks every amount. It's filed only after her yes, in a practice system. TriageAgent shows the same complaint on its own site." |
| 9 | 3:40–4:05 | **Problem** → **Change shop**. Pause on the list. Pick **Too many items come back broken**. Stop at **Orders to check** → plan → yes → result | "There are five sample shops. In this glass shop, all 15 lanterns that came back from far-away orders were broken, so it says: check the padding first. The smaller box makes delivery cheaper, but more lanterns come back. So MarginLoop says no, it didn't save enough." |
| 10 | 4:05–4:20 | **AA** → **Dark**, then **Green**, then a bigger text size. Cut to the app on your phone | "Dark or light, four colours, bigger text, and it works on a phone." |
| 11 | 4:20–4:32 | **Use your own sheets**. Pick the two files in `fixtures/upload-samples`. Show the matched columns. Cut to the offline demo's yellow line | "A seller can use their own Excel sheets. And there's a demo that works without internet." |
| 12 | 4:32–4:52 | Slide 8, then slide 9 | "It runs on Google Cloud Run with six Gemini models. The agents talk over A2A, an open standard. Other AI apps can read our figures over MCP, but they can't approve anything." |
| 13 | 4:52–5:00 | Slide 14 | "Why did my profit fall, and did my fix work? Now Kavita knows both." |

## Is everything in it?

| Feature | Scene |
|---|---|
| Profit per order and the reasons | 1, 2 |
| Help, and words that explain themselves | 2 |
| Hindi, the language screen, reading aloud | 3 |
| Asking by voice, live words, follow-up questions | 4 |
| Drilldown, its live steps and its charts | 5 |
| Activity opening by itself and going back | 5, 8 |
| Gemini's plan, the two checks, the seller's yes | 6 |
| Result, and the fair comparison | 7 |
| TriageAgent's complaint, the filing, its own app | 8 |
| Five shops, orders to check, and a fix that fails | 9 |
| Dark and light, colours, text size, phone | 10 |
| Own sheets, demo without internet | 11 |
| Google Cloud, Gemini models, A2A, MCP | 12 |
