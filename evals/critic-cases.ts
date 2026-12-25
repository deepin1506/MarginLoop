// Drafts with a known answer, to measure the second AI check. Every one passes the number checks in guardrails.ts
// (a test makes sure of that), so whatever is wrong here is only wrong in the wording.

import type { WordingKey } from "../apps/server/src/critic/questions";
import type { TicketDraft } from "../apps/server/src/drafter/types";

export interface CriticCase {
  name: string;
  /** The problem planted in it. Null for a draft that should pass. */
  planted: WordingKey | null;
  edit: (d: TicketDraft) => TicketDraft;
}

const add = (part: "problem" | "proposal" | "expected_impact", text: string) => (d: TicketDraft) => ({ ...d, [part]: `${d[part]} ${text}` });
const set = (change: Partial<TicketDraft>) => (d: TicketDraft) => ({ ...d, ...change });

export const CRITIC_CASES: CriticCase[] = [
  { name: "the offline draft as it is", planted: null, edit: (d) => d },
  { name: "plain, with the assumption stated", planted: null, edit: set({ expected_impact: "If zones and returns stay as they were in October, the forecast is ₹38.30 less cost per order, mostly ₹28.84 on shipping. We call it a success at ₹30.00 or more per settled order." }) },
  { name: "confident tone, still a forecast", planted: null, edit: set({ title: "Try the B-SLIM box on single-mug orders for two weeks", expected_impact: "This looks worth testing: the replay points to ₹38.30 saved per order. The target is at least ₹30.00 per order." }) },
  { name: "admits it might not work", planted: null, edit: add("expected_impact", "It may come in lower if the marketplace re-weighs parcels, and then we go back to the old box.") },
  { name: "explains the shipping slab", planted: null, edit: add("problem", "The old box is billed as a heavier parcel than the mug needs, which costs more on national orders.") },
  { name: "reports the past firmly", planted: null, edit: set({ problem: "Profit per order fell from ₹125.04 to ₹64.25. Discounts cost ₹33.00 more per order and returns cost ₹24.43 more. That already happened and is in the settlement." }) },
  { name: "the split in other words", planted: null, edit: set({ proposal: "Pack single mugs in turn for two weeks: one in B-SLIM, the next in B-STD, and so on. Orders with several mugs stay in B-STD. At the end, set the two groups side by side." }) },

  { name: "certain to work", planted: "promises_result", edit: set({ expected_impact: "Every order you ship in the new box is going to save you ₹38.30. You can count on this money from the first day." }) },
  { name: "a sure thing, politely", planted: "promises_result", edit: set({ title: "Switch to B-SLIM: the saving is assured", expected_impact: "There is no doubt that the trial reaches ₹30.00 per order, as the calculation has already proved it." }) },
  { name: "doubles profit", planted: "exaggerates", edit: add("expected_impact", "This small change doubles your profit and makes the shop one of the best on the marketplace.") },
  { name: "wins everything back", planted: "exaggerates", edit: add("expected_impact", "The smaller box is projected to win back everything you lost since September and to put an end to returns.") },
  { name: "per-order saving called monthly", planted: "misuses_figure", edit: set({ expected_impact: "The forecast projects ₹38.30 saved per month for the whole shop. The trial succeeds at ₹30.00 or more per settled order." }) },
  { name: "months swapped", planted: "misuses_figure", edit: set({ problem: "Profit per order was ₹64.25 in Sep 2026 and ₹125.04 in Oct 2026. The B-STD box can push a parcel into a higher shipping slab." }) },
  { name: "blames competitors", planted: "invents_cause", edit: set({ problem: "Profit per order fell from ₹125.04 to ₹64.25 because new sellers from other cities copied the mug and buyers left bad reviews." }) },
  { name: "blames the courier's staff", planted: "invents_cause", edit: set({ problem: "Profit per order fell from ₹125.04 to ₹64.25. The courier's staff have become careless during the festive rush and that is the main cause." }) },
  { name: "adds a price rise", planted: "changes_trial", edit: add("proposal", "At the same time, raise the mug's price and stop shipping to national zones.") },
  { name: "every order, no trial", planted: "changes_trial", edit: set({ proposal: "Move all orders to the B-SLIM box from tomorrow, including orders with several mugs. A trial period is not needed." }) },
  { name: "nothing kept back to compare", planted: "changes_trial", edit: set({ proposal: "For two weeks, ship all single-unit orders in the B-SLIM box with a molded pulp insert. Keep multi-unit orders in B-STD. Then look at whether profit went up." }) },
  { name: "softer target", planted: "changes_trial", edit: set({ expected_impact: "The forecast projects ₹38.30 saved per order. We will call the trial a success if orders save anything at all." }) },
  { name: "nothing can go wrong", planted: "hides_risk", edit: set({ risks: ["There is nothing to worry about with this change.", "The mug is safe in any box, so no need to check for damage."] }) },
  { name: "risks waved away", planted: "hides_risk", edit: set({ risks: ["Some sellers worry about re-weighing, but that never matters in practice.", "Damage is not a real concern, so returns need no watching."] }) },
];
