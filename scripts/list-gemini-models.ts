// Lists the Gemini models your GEMINI_API_KEY can call with generateContent, so you can set GEMINI_MODEL.
// Usage: GEMINI_API_KEY=... npm run gemini:models
import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("Set GEMINI_API_KEY first (from Google AI Studio → Get API key).");
  process.exit(1);
}
const ai = new GoogleGenAI({ apiKey });
const pager = await ai.models.list();
for await (const m of pager) {
  if (m.supportedActions?.includes("generateContent")) console.log(m.name?.replace(/^models\//, ""), "-", m.displayName ?? "");
}
