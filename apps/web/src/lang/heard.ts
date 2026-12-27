// Finds what a question is about, from the words sellers use in English, Hindi, and Hindi in English letters.
// This runs in the browser, so the usual questions get an answer at once, without Gemini or internet.

import { isLookup, pageOf, SPLIT_BY, type Of, type Topic } from "../helper";
import type { ComponentKey } from "../types";
import type { WordId } from "../words";

/** Small letters, no punctuation, and one spelling for Hindi letters that are written two ways (फ and फ़, ँ and ं). */
const plain = (s: string) => ` ${s.normalize("NFD").replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/\u093c/g, "").replace(/\u0901/g, "\u0902").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()} `;

/** Each word also matches longer forms of itself (discount, discounts). One that ends in a full stop must match exactly. */
type Words = string;
const parsed = new Map<Words, string[]>();
function has(text: string, words: Words): boolean {
  let list = parsed.get(words);
  if (!list) parsed.set(words, (list = words.split(",").map((w) => (w.trim().endsWith(".") ? plain(w) : plain(w).trimEnd()))));
  return list.some((w) => text.includes(w));
}

const PARTS: [ComponentKey, Words][] = [
  ["listValue", "listed price, list price, mrp, listed value, लिस्ट प्राइस, लिखी कीमत, लिस्ट कीमत"],
  ["cogs", "product cost, cost of the product, cost of product, making cost, raw material, lagat, लागत, माल का खर्च, माल की कीमत"],
  ["fixedFee", "fixed fee, fixed charge, fix fee, फिक्स, तय फीस, तय शुल्क"],
  ["commission", "commission, comission, commision, कमीशन, कमिशन"],
  ["discount", "discount, chhoot, chhut, छूट, डिस्काउंट, डिस्काउन्ट"],
  ["packaging", "packing, packaging, पैकिंग, पैकेजिंग"],
  ["shipping", "delivery, shipping, courier, shipment, डिलीवरी, डिलिवरी, शिपिंग, कूरियर, कुरियर"],
  ["returns", "return, refund, wapas, vapas, वापस, वापिस, रिटर्न, रिफंड"],
];
const TERMS: [WordId, Words][] = [
  ["profit_per_order", "profit per order, हर ऑर्डर का मुनाफा, हर ऑर्डर पर मुनाफा"],
  ["paid_orders", "paid order, settled, settlement, पैसा मिल चुके"],
  ["single_order", "single order, single unit, single piece, एक पीस"],
  ["test", "two week test, two weeks test, the test, trial, टेस्ट, दो हफ्ते"],
  ["goal", "goal, target, लक्ष्य, टारगेट"],
  ["ticket", "ticket, टिकट"],
  ...PARTS,
  ["helper", "ai helper, helper, agent, सहायक, एजेंट"],
];
const MEANING = "mean, meaning, matlab, मतलब, अर्थ, what is., what are., whats, kya hai, kya hota, kya hoti, kise kehte, क्या है, क्या होता, क्या होती, क्या होते, किसे कहते, explain the word";
const WHY = "why, reason, kyon, kyun, kyu, क्यों, क्यूं, कारण, वजह";
const OPEN = "open, show, go to, take me, dikhao, dikha do, kholo, khol do, le chalo, दिखाओ, दिखाइए, दिखाएं, दिखा दो, खोलो, खोलिए, खोलें, खोल दो, ले चलो, ले चलिए, पर जाओ, पर जाना";
/** Only when it's all that was said. */
const JUST_YES = new Set(["yes", "ok", "okay", "haan", "han", "ha", "no", "nahi", "nahin", "हां", "हा", "नहीं", "ठीक है", "जी हां", "yes please"]);

/** In this order, because the first match wins. */
const RULES: [Topic, Words][] = [
  ["complaint", "complain, dispute, overcharg, charged me, charged too much, wrong charge, extra charge, shikayat, galat charge, zyada charge, jyada charge, शिकायत, गलत चार्ज, ज्यादा चार्ज, triageagent, triage agent"],
  ["upload", "upload, my own, my shop, my store, apni dukan, अपनी दुकान, मेरी दुकान, own number, my sheet, my file, my order sheet, my data in, excel, csv, apni sheet, apna data, apne number, अपलोड, शीट, एक्सेल, अपना डेटा, अपना डाटा, अपने नंबर, अपनी फाइल"],
  ["privacy", "privacy, private, safe, secure, who can see, who sees, my data, recording, record my, delete my, surakshit, kaun dekh, सुरक्षित, सेफ, कौन देख, रिकॉर्ड, डेटा, डाटा, प्राइवेसी"],
  ["approve", "approve, i agree, say yes, start the plan, start this plan, start plan, accept, reject, cancel the plan, plan shuru, plan chalu, haan kar, manzoor, प्लान शुरू, प्लान चालू, मंजूर, हां कर, हां कह, हां बोल, स्वीकार, प्लान रद्द"],
  ["result", "result, did it work, did it help, did it save, did the box, did the smaller, did the new box, did the change, did the plan, did the test, has it worked, it worked, box work, box help, saved money, natija, kaam kiya, fayda hua, asar hua, bachat hui, नतीजा, नतीजे, रिजल्ट, काम किया, काम आया, फायदा हुआ, असर हुआ, बचत हुई, पैसे बचे., पैसा बचा."],
  ["saving", "save, saving, bachat, bachega, bachenge, bacha sak, बचत, बचेगा, बचेंगे, बचा सक, बच सक"],
];
const LATER_RULES: [Topic, Words][] = [
  ["activity", "activity, history, logs., log., what happened, who did, what was done, what did you do, kya hua, kya kya hua, kisne kiya, क्या हुआ, क्या क्या हुआ, किसने किया, गतिविधि, हिस्ट्री, लॉग."],
  ["helpers", "helper, agent, who are you, kaun ho, who works, gemini, drilldown, robot, artificial, ai., कौन हो, कौन हैं आप, सहायक, एजेंट, जेमिनी, रोबोट"],
  ["plan", "plan, what can i do about, how to fix, how do i fix, how can i fix, fix, solution, solve, improve, increase my profit, increase profit, earn more, smaller box, box, upay, kaise badh, प्लान, उपाय, हल, सुधार, कैसे बढ़, बॉक्स, डिब्बा, डिब्बे"],
  ["next", "what should i do, what do i do, what to do, what now, what next, next, kya karu, kya karna, kya karen, ab kya, aage kya, क्या करूं, क्या करना, क्या करें, अब क्या, आगे क्या"],
  ["why", `${WHY}, profit, earn, loss, less money, munafa, kamai, nuksan, ghata, problem, मुनाफा, प्रॉफिट, कमाई, नुकसान, घाटा, दिक्कत, समस्या, परेशानी`],
  ["use", "help, how to use, how do i use, how does this, how does it, what can you do, dont understand, confus, madad, kaise use, kaise chala, samajh nahi, मदद, कैसे चला, कैसे इस्तेमाल, कैसे काम, समझ नहीं, क्या कर सकते, क्या कर सकती"],
  ["hello", "hello, hi., hey, good morning, good evening, namaste, namaskar, thank, shukriya, dhanyavad, नमस्ते, नमस्कार, शुक्रिया, धन्यवाद, हेलो, हैलो"],
];

/** Only when it's all that was said, and something was answered before it. */
const phrases = (s: string) => new Set(s.split(",").map((x) => plain(x).trim()));
const WHY_THAT = phrases("why, but why, and why, why is that, why is it, why so, why is that so, how come, tell me more, more, more details, more detail, explain, explain that, explain more, go on, how, how so, how is that, how is that worked out, in what way, kyon, kyun, kyu, aisa kyon, aisa kyun, aisa kyu, wo kyon, aur batao, kaise, क्यों, क्यूं, ऐसा क्यों, ऐसा क्यों है, ऐसा क्यों हुआ, वो क्यों, वह क्यों, यह क्यों, ये क्यों, और बताओ, और बताइए, और बताएं, ज्यादा बताओ, विस्तार से बताओ, विस्तार से बताइए, कैसे, वो कैसे, वह कैसे, यह कैसे निकला, यह हिसाब कैसे निकला, समझाओ, समझाइए");
const WHERE_THAT = phrases("where, where is that, where exactly, in which area, which area, which area is it, and where, kahan, kidhar, कहां, कहां पर, किस इलाके में, कौन से इलाके में, किधर");
const HOW_MANY = phrases("how many, how many orders, how many is that, kitne, कितने, कितने ऑर्डर");
const WHICH_ONES = phrases("which ones, which one, which orders, which orders are they, kaun se, कौन से, कौन सा, कौन कौन से");
const BYE = phrases("bye, goodbye, stop, stop listening, thats all, thats it, enough, nothing, nothing else, im done, bas, bas karo, ruko, ho gaya, बस, बस करो, बस इतना ही, रुको, रुकिए, बंद करो, हो गया, और कुछ नहीं, कुछ नहीं, अलविदा");
const ABOUT = "what about, how about, and., aur., और., का क्या, के बारे में";

const AREA = "area, zone, region, which place, which city, far away, nearby, national, regional, long distance, ilaka, ilake, इलाके, इलाका, इलाकों, क्षेत्र, जोन, किस जगह, किस शहर, दूर के, पास के";
const SIZE = "two piece, two unit, more than one piece, more pieces, multiple piece, bigger order, larger order, big order, order size, quantity, bade order, दो पीस, ज्यादा पीस, बड़े ऑर्डर, एक से ज्यादा पीस";
const WORST = "which order, worst order, orders lost, order lost, losing order, loss making, lose money on, orders at a loss, kis order, kaun se order, kaunse order, किस ऑर्डर, किन ऑर्डर, कौन से ऑर्डर, कौनसे ऑर्डर, सबसे खराब ऑर्डर, घाटे वाले ऑर्डर, नुकसान वाले ऑर्डर, कितने ऑर्डर में घाटा, कितने ऑर्डर में नुकसान";
const RETURNED = "how many return, how many came back, how many orders came back, how many orders were returned, how many orders return, number of returns, return rate, kitne return, kitne wapas, kitne order wapas, कितने रिटर्न, कितने वापस, कितने ऑर्डर वापस, कितने ऑर्डर रिटर्न, कितने लौट, कितने ऑर्डर लौट";
const ORDERS = "how many order, number of orders, total order, kitne order, kul order, कितने ऑर्डर, कुल ऑर्डर";
const TOTAL = "total, altogether, in all, whole month, entire month, kul., कुल, टोटल, पूरे महीने";
/** They want an opinion, and a figure alone wouldn't answer it. */
const OPINION = "should i, should we, shall i, is it better, is it good, is it worth, good idea, what if, what happens if, do you think, kya mujhe, agar, sahi rahega, theek rahega, kya karna sahi, क्या मुझे, अगर, सही रहेगा, ठीक रहेगा, अच्छा रहेगा, बेहतर रहेगा, आपकी राय";

/** "order KGS-2610-002", "order number 2" or just "KGS 2610 002". Returns what was said of the number. */
function orderNumber(text: string, expected: boolean): string | null {
  const said = /(?:^| )(?:orders?|ऑर्डर|आर्डर|ऑडर)(?: (?:number|no|id|नंबर|संख्या|आईडी|the))* (?!(?:in|of|at|on|for|from|to|was|were|is|are|and|by|with|me|mein|lost|fell) )((?:[a-z]{1,6} ?)?\d[a-z\d]*(?: \d[a-z\d]*)*)(?= |$)/u.exec(text)?.[1];
  // Without the word "order", only something that can't be an amount or a date in a sentence.
  const alone = /(?:^| )([a-z]{2,6}\d{3,}(?: \d+)*|[a-z]{2,6} \d{3,}(?: \d+)+|\d{3,} \d{3,}(?: \d+)*)(?= |$)/.exec(text)?.[1];
  const bare = expected ? /^(?:(?:its|it is|number|no|नंबर) )?((?:[a-z]{1,6} )?\d[a-z\d]*(?: \d[a-z\d]*)*)$/.exec(text.trim())?.[1] : undefined;
  const found = said ?? alone ?? bare;
  return found && found.length <= 60 ? found.trim() : null;
}

const partOf = (topic: Topic | undefined): Of | undefined => {
  const of = topic?.split(":")[1];
  return of === "profit" || PARTS.some(([k]) => k === of) ? (of as Of) : undefined;
};
const splitOf = (kind: "area" | "size", of: Of | undefined): Topic => `${kind}:${SPLIT_BY.find((k) => k === of) ?? "profit"}`;

/** Short questions that only make sense after another one. */
function followUp(text: string, before: Topic): Topic | null {
  const all = text.trim();
  const of = partOf(before);
  const kind = before.split(":")[0]!;
  if (WHY_THAT.has(all)) {
    if (before === "plan" || before === "saving" || before === "next") return "more:saving";
    if (kind === "cost" && of) return `more:${of}` as Topic;
    if (kind === "more" && SPLIT_BY.some((k) => k === of)) return splitOf("area", of);
    if (before === "why" || before === "worst" || of === "profit") return "more:why";
    if (before === "returned") return "more:returns";
    if ((kind === "area" || kind === "size" || kind === "total") && of) return `more:${of}` as Topic;
  }
  if (WHERE_THAT.has(all)) return splitOf("area", before === "returned" ? "returns" : of);
  if (HOW_MANY.has(all)) return of === "returns" || before === "returned" ? "returned" : before === "worst" ? "worst" : "total:orders";
  if (WHICH_ONES.has(all)) return "worst";
  if (has(text, ABOUT) && all.split(" ").length <= 6 && (kind === "area" || kind === "size" || kind === "total" || kind === "more")) {
    const part = PARTS.find(([, words]) => has(text, words))?.[0];
    if (part) return kind === "total" || kind === "more" ? (`${kind}:${part}` as Topic) : SPLIT_BY.some((k) => k === part) ? splitOf(kind, part) : `cost:${part}`;
  }
  return null;
}

export interface Found {
  topic: Topic;
  /** The seller asked to be taken there, so it opens without another tap. */
  open: boolean;
  /** Better answered with advice. The topic is what to fall back on when Gemini can't help. */
  opinion?: boolean;
}

/** What a question is about, or null when none of the known words are in it. `before` is what was asked just before it. */
export function findTopic(question: string, before?: Topic): Found | null {
  const text = plain(question);
  const open = has(text, OPEN);
  const found = (topic: Topic): Found => ({ topic, open: open && !isLookup(topic) && pageOf(topic) !== undefined });
  if (BYE.has(text.trim())) return found("bye");
  const noAmounts = question.replace(/₹\s?[\d.,]+|\d[\d,]*\.\d+|\d+(?:,\d+)+/g, " ");
  const number = orderNumber(plain(noAmounts), before === "order" || before?.startsWith("order:") === true);
  if (number) return found(`order:${number}`);
  const next = before && followUp(text, before);
  if (next) return found(next);
  if (JUST_YES.has(text.trim())) return found("approve");
  if (has(text, "hindi, हिंदी, हिन्दी") && !has(text, MEANING)) return found("lang:hi");
  if (has(text, "english, angrezi, अंग्रेजी, अंग्रेज़ी, इंग्लिश") && !has(text, MEANING)) return found("lang:en");
  if (has(text, MEANING) && !has(text, WHY)) {
    const term = TERMS.find(([, words]) => has(text, words));
    if (term) return found(`word:${term[0]}`);
  }
  const first = RULES.find(([, words]) => has(text, words));
  if (first) return found(first[0]);
  const part = PARTS.find(([, words]) => has(text, words))?.[0];
  const opinion = has(text, OPINION);
  if (!opinion) {
    if (has(text, RETURNED)) return found("returned");
    if (has(text, AREA)) return found(splitOf("area", part));
    if (has(text, SIZE)) return found(splitOf("size", part));
    if (has(text, WORST)) return found("worst");
    if (has(text, ORDERS) && !part) return found("total:orders");
    if (has(text, TOTAL)) return found(`total:${part ?? "profit"}`);
  }
  if (part) return { ...found(`cost:${part}`), ...(opinion && { opinion }) };
  const later = LATER_RULES.find(([, words]) => has(text, words))?.[0];
  return later ? { ...found(later), ...(opinion && later === "why" && { opinion }) } : null;
}
