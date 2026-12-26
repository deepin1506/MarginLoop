// Finds what a question is about, from the words sellers use in English, Hindi, and Hindi in English letters.
// This runs in the browser, so the usual questions get an answer at once, without Gemini or internet.

import { pageOf, type Topic } from "../helper";
import type { ComponentKey } from "../types";
import type { WordId } from "../words";

/** Small letters, no punctuation, and one spelling for Hindi letters that are written two ways (फ and फ़, ँ and ं). */
const plain = (s: string) => ` ${s.normalize("NFD").replace(/\u093c/g, "").replace(/\u0901/g, "\u0902").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()} `;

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
  ["helpers", "helper, agent, who are you, kaun ho, who works, gemini, drilldown, robot, artificial, ai., कौन हो, कौन हैं आप, सहायक, एजेंट, जेमिनी, रोबोट"],
  ["plan", "plan, what can i do about, how to fix, how do i fix, how can i fix, fix, solution, solve, improve, increase my profit, increase profit, earn more, smaller box, box, upay, kaise badh, प्लान, उपाय, हल, सुधार, कैसे बढ़, बॉक्स, डिब्बा, डिब्बे"],
  ["next", "what should i do, what do i do, what to do, what now, what next, next, kya karu, kya karna, kya karen, ab kya, aage kya, क्या करूं, क्या करना, क्या करें, अब क्या, आगे क्या"],
  ["why", `${WHY}, profit, earn, loss, less money, munafa, kamai, nuksan, ghata, problem, मुनाफा, प्रॉफिट, कमाई, नुकसान, घाटा, दिक्कत, समस्या, परेशानी`],
  ["use", "help, how to use, how do i use, how does this, how does it, what can you do, dont understand, confus, madad, kaise use, kaise chala, samajh nahi, मदद, कैसे चला, कैसे इस्तेमाल, कैसे काम, समझ नहीं, क्या कर सकते, क्या कर सकती"],
  ["hello", "hello, hi., hey, good morning, good evening, namaste, namaskar, thank, shukriya, dhanyavad, नमस्ते, नमस्कार, शुक्रिया, धन्यवाद, हेलो, हैलो"],
];

export interface Found {
  topic: Topic;
  /** The seller asked to be taken there, so it opens without another tap. */
  open: boolean;
}

/** What a question is about, or null when none of the known words are in it. */
export function findTopic(question: string): Found | null {
  const text = plain(question);
  const open = has(text, OPEN);
  const found = (topic: Topic): Found => ({ topic, open: open && pageOf(topic) !== undefined });
  if (JUST_YES.has(text.trim())) return found("approve");
  if (has(text, "hindi, हिंदी, हिन्दी") && !has(text, MEANING)) return found("lang:hi");
  if (has(text, "english, angrezi, अंग्रेजी, अंग्रेज़ी, इंग्लिश") && !has(text, MEANING)) return found("lang:en");
  if (has(text, MEANING) && !has(text, WHY)) {
    const term = TERMS.find(([, words]) => has(text, words));
    if (term) return found(`word:${term[0]}`);
  }
  const first = RULES.find(([, words]) => has(text, words));
  if (first) return found(first[0]);
  const part = PARTS.find(([, words]) => has(text, words));
  if (part) return found(`cost:${part[0]}`);
  const later = LATER_RULES.find(([, words]) => has(text, words));
  return later ? found(later[0]) : null;
}
