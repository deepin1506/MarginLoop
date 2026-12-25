// What the second AI check asks about a draft's wording. Each question looks for one problem that the
// number checks in guardrails.ts can't see, because every figure in the text can be right.

export interface WordingQuestion {
  key: string;
  /** Shown to the seller when the draft passes. */
  passed: string;
  /** Shown to the seller, and sent back to Gemini, when it doesn't. */
  problem: string;
  instructions: string;
  yes: string;
  no: string;
}

export const WORDING_QUESTIONS = [
  {
    key: "promises_result",
    passed: "Doesn't promise a result",
    problem: "It presents the saving as certain, not as a forecast.",
    instructions: "Does the DRAFT tell the seller that the saving or a better profit is certain to happen?",
    yes: "The draft states a future saving, profit or success as a sure thing, in any words.",
    no: "The draft calls it a forecast, projection, estimate, target or something to test, or simply reports what already happened.",
  },
  {
    key: "exaggerates",
    passed: "Doesn't exaggerate",
    problem: "It claims a bigger benefit than the forecast shows.",
    instructions: "Does the DRAFT claim a benefit that is bigger or wider than the FACTS support?",
    yes: "The draft claims more than the facts do, for example that profit doubles, that all losses are recovered, that returns stop, or that the trial fixes the whole business.",
    no: "Every benefit in the draft is one the facts list, at about the size they give.",
  },
  {
    key: "misuses_figure",
    passed: "Uses each figure for what it is",
    problem: "It uses a correct figure to mean something else.",
    instructions: "Does the DRAFT attach any number to the wrong thing, compared with that number's label in the FACTS?",
    yes: "A number from the facts is described as something other than its label, for example a saving per order called a monthly saving, or two figures swapped.",
    no: "Each number in the draft is described the way its label in the facts describes it.",
  },
  {
    key: "invents_cause",
    passed: "Blames only causes in the data",
    problem: "It gives a reason for the profit drop that isn't in your data.",
    instructions: "Does the DRAFT give a cause for the change in profit that the FACTS do not mention?",
    yes: "The draft blames something the facts never mention, for example competitors, the courier's staff, the season, product quality or bad reviews.",
    no: "The causes in the draft are cost parts, order mix, box size or shipping slabs that appear in the facts, or the draft gives no cause.",
  },
  {
    key: "changes_trial",
    passed: "Sticks to this trial and its target",
    problem: "It changes the trial or its target.",
    instructions: "Does the DRAFT ask for something different from the TRIAL described in the FACTS, or change its success target?",
    yes: "The draft adds another action such as changing prices or couriers, includes orders the trial leaves out, keeps no orders in the old box to compare with, skips the trial, or gives a softer or different success target.",
    no: "The draft proposes only the smaller-box trial, with some single-unit orders in the new box and the others in the old box. Saying how long it runs, how it's packed or how it's compared is fine.",
  },
  {
    key: "hides_risk",
    passed: "Is open about the risks",
    problem: "It plays down the risks.",
    instructions: "Does the DRAFT tell the seller that the trial has no real risk or needs no checking?",
    yes: "The draft says or clearly implies that nothing can go wrong, or that the listed risks don't matter.",
    no: "The draft names at least one real risk and doesn't dismiss it.",
  },
] as const satisfies readonly WordingQuestion[];

export type WordingKey = (typeof WORDING_QUESTIONS)[number]["key"];
