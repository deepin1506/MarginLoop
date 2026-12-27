// The Activity screen's cards: one per job, with each step in order, who does it, and when it really happened.
//
// Built from what is already recorded (the question, the complaint, the log), so nothing here can claim more than
// that. A step is shown as done only if there is a record of it. Steps that may still come are shown as "next".

import { createHash } from "node:crypto";
import type { ActivityEntry, Who, Working } from "./activity";
import type { Dispute } from "./agents/disputes";
import { EXPLAIN_STEP, type Explanation } from "./agents/explanations";

export interface JobStep {
  who: Who;
  /** In the simple present, so it reads right before, during and after. */
  text: string;
  state: "done" | "now" | "next" | "problem";
  at?: string;
  note?: string;
}

export interface Job {
  id: string;
  kind: "question" | "complaint" | "plan";
  title: string;
  /** waiting: for the seller. stopped: the seller said no. */
  state: "running" | "waiting" | "done" | "stopped" | "problem";
  startedAt: string;
  updatedAt: string;
  steps: JobStep[];
  result?: string;
  /** What an AI wrote, and where its translation is found. */
  answer?: { of: string; text: string };
  page: "analyze" | "plan" | "verify";
  /** The same job on the other agent's own site. */
  link?: { agent: "TriageAgent" | "Drilldown"; url: string };
}

const lastOf = <T>(list: T[], is: (x: T) => boolean): T | undefined => list.filter(is).at(-1);

type Plan = { who: Who; text: string; at?: string; note?: string };

/** The last step with a time is where the job is. Later ones come next, or are left out once it's over. */
function line(plan: Plan[], over: boolean, problem?: string): JobStep[] {
  const last = plan.reduce((found, s, i) => (s.at ? i : found), -1);
  return plan.flatMap((s, i): JobStep[] => {
    if (i > last) return over ? [] : [{ ...s, state: "next" }];
    if (!s.at) return []; // it was skipped, or there's no record of it
    if (i < last || (over && !problem)) return [{ ...s, state: "done" }];
    return [{ ...s, state: problem ? "problem" : "now", ...(problem && { note: problem }) }];
  });
}

export function questionJob(question: string, x: Explanation): Job {
  const at = (step: keyof typeof EXPLAIN_STEP) => lastOf(x.steps, (s) => EXPLAIN_STEP[step].test(s.text))?.at;
  const orders = x.steps.map((s) => /added up (\d+) settled/.exec(s.text)?.[1]).find(Boolean);
  const steps = line(
    [
      { who: "seller", text: "Ask the question", at: x.startedAt },
      { who: "marginloop", text: orders ? `Adds up ${orders} orders and sends only the totals` : "Adds up the orders and sends only the totals", at: at("contacting") },
      ...(at("opening") ? [{ who: "drilldown" as const, text: "Opens its saved answer", at: at("opening") }] : [
        { who: "drilldown" as const, text: "Compares the two months, group by group", at: at("comparing") },
        { who: "gemini" as const, text: "Writes the answer", at: at("writing"), note: at("rewrite") && "Needed a second try." },
        { who: "drilldown" as const, text: "Checks every number", at: at("checking") },
      ]),
      { who: "marginloop", text: "Checks every number again", at: at("own") },
    ],
    x.state !== "asking",
    x.state === "failed" ? (x.error ?? "Something went wrong.") : undefined,
  );
  return {
    id: x.explanationId,
    kind: "question",
    title: question,
    state: x.state === "asking" ? "running" : x.state === "done" ? "done" : "problem",
    startedAt: x.startedAt,
    updatedAt: x.updatedAt,
    steps,
    ...(x.result && { answer: { of: x.question, text: x.result.answer }, result: x.result.putAside ? "Gemini's wording didn't pass, so you see the version built from the numbers." : "Every number matches." }),
    page: "analyze",
    ...(x.link && { link: { agent: "Drilldown" as const, url: x.link } }),
  };
}

export function complaintJob(d: Dispute): Job {
  // Earlier tries stay in the history. This card is about the last one.
  const history = (d.history ?? []).filter((e) => e.at >= d.createdAt);
  const when = (state: Dispute["state"]) => lastOf(history, (e) => e.state === state)?.at;
  const did = (step: string) => lastOf(d.progress ?? [], (p) => p.step === step)?.at;
  const over = ["filed", "rejected", "failed", "unconfirmed"].includes(d.state);
  const waiting = d.state === "awaiting_approval";
  const n = d.request.orders.length;
  const money = `₹${d.request.total_overcharged.toFixed(2)}`;
  const seesInside = d.progress?.length || !d.task; // an older TriageAgent only says that it's working
  const steps = line(
    [
      { who: "seller", text: "Ask for the complaint", at: d.createdAt },
      { who: "marginloop", text: n === 1 ? "Sends the order, without your name" : `Sends the ${n} orders, without your name`, at: d.createdAt },
      ...(seesInside ? [{ who: "triageagent" as const, text: "Looks up the rules and the right team", at: did("searching") }] : []),
      { who: "gemini", text: "Writes the complaint", at: did("writing") ?? (d.task && !seesInside ? d.createdAt : undefined) },
      ...(seesInside ? [{ who: "triageagent" as const, text: "Puts in the exact amounts", at: did("building") }] : []),
      { who: "marginloop", text: "Checks every amount", at: when("awaiting_approval") },
      // While it waits, the step that's open is the seller's.
      { who: "seller", text: "Read it, then say yes or no", at: when("filing") ?? when("rejected") ?? (waiting ? when("awaiting_approval") : undefined) },
      { who: "triageagent", text: "Files it in its practice system", at: when("filed") ?? when("filing") },
    ],
    over,
    d.state === "failed" || d.state === "unconfirmed" ? (d.error ?? "Something went wrong.") : undefined,
  );
  return {
    id: d.disputeId,
    kind: "complaint",
    title: n === 1 ? `Get ${money} back for one order` : `Get ${money} back for ${n} orders`,
    state: waiting ? "waiting" : d.state === "filed" ? "done" : d.state === "rejected" ? "stopped" : over ? "problem" : "running",
    startedAt: d.createdAt,
    updatedAt: d.updatedAt,
    steps,
    ...(d.state === "filed" && { result: `It was filed as ${d.ticket?.number}.` }),
    ...(d.state === "rejected" && { result: "You said no. Nothing was filed." }),
    ...(waiting && { result: "Nothing is filed until you say yes." }),
    page: "verify",
    ...(d.link && { link: { agent: "TriageAgent" as const, url: d.link } }),
  };
}

/** The log's own sentences about a plan (app.ts). A test walks through a whole plan, so a changed sentence is noticed. */
const PLAN = {
  gemini: /^Gemini wrote the plan/,
  template: /^MarginLoop wrote the plan without AI/,
  words: /^A second AI check read/,
  broken: /^(The plan was stopped|Gemini didn't write the plan)/,
  notSaved: /^The plan wasn't saved/,
  yes: /said yes to the plan/,
  no: /^You said no to the plan/,
  checked: /^MarginLoop checked the payments\. /,
};
const writes = (e: ActivityEntry) => [PLAN.gemini, PLAN.template, PLAN.broken].some((re) => re.test(e.text));

/** `entries` newest first, as the log gives them. Uploaded sheets have no later payments to check yet, so no result. */
export function planJob(entries: ActivityEntry[], working: Working[], now: string, hasResult = true): Job | null {
  const about = entries.filter((e) => Object.values(PLAN).some((re) => re.test(e.text)));
  const writing = working.find((w) => w.page === "plan");
  // From the last time a plan was written. A failed try by Gemini and the version without AI belong together.
  let from = about.findIndex(writes);
  if (from >= 0 && PLAN.template.test(about[from]!.text) && about[from + 1] && PLAN.broken.test(about[from + 1]!.text)) from++;
  const mine = writing ? [] : about.slice(0, from < 0 ? about.length : from + 1);
  if (!writing && !mine.length) return null;
  const find = (re: RegExp) => mine.find((e) => re.test(e.text));
  const startedAt = writing ? new Date(Date.parse(now) - writing.elapsedMs).toISOString() : mine.at(-1)!.at;
  const [gemini, template, words, yes, no, checked] = [PLAN.gemini, PLAN.template, PLAN.words, PLAN.yes, PLAN.no, PLAN.checked].map(find);
  const written = gemini ?? template;
  const broken = find(PLAN.broken);
  const failed = broken && !written ? broken.text : undefined;
  const open = written && !yes && !no; // it waits for the seller
  const steps = line(
    [
      { who: "marginloop", text: "Works out the saving", at: startedAt },
      template
        ? { who: "marginloop", text: "Writes the plan without AI", at: template.at, note: broken?.text }
        : { who: "gemini", text: "Writes the plan", at: gemini?.at ?? broken?.at ?? (writing && startedAt) },
      { who: "marginloop", text: "Checks every number in it", at: written?.at },
      ...(words || writing ? [{ who: "gemini" as const, text: "Reads the words a second time", at: words?.at }] : []),
      { who: "seller", text: "Read it, then say yes or no", at: yes?.at ?? no?.at ?? (open ? written.at : undefined), note: open ? find(PLAN.notSaved)?.text : undefined },
      ...(no || !hasResult ? [] : [{ who: "marginloop" as const, text: "Checks the payments to see if it helped", at: checked?.at }]),
    ],
    Boolean(no || checked || failed || (yes && !hasResult)),
    failed,
  );
  // After the yes, the next thing is MarginLoop's check, and nothing is running.
  if (yes && !checked) for (const s of steps) if (s.state === "now") s.state = "done";
  return {
    id: "plan",
    kind: "plan",
    title: "Try the smaller box",
    state: writing ? "running" : failed ? "problem" : no ? "stopped" : open ? "waiting" : "done",
    startedAt,
    updatedAt: writing ? startedAt : mine[0]!.at,
    steps,
    ...(checked && { result: checked.text.replace(PLAN.checked, "") }),
    ...(yes && !checked && { result: hasResult ? "You said yes. Open the result to see if it helped." : "You said yes to the plan." }),
    ...(no && { result: "You said no. Nothing was started." }),
    ...(open && { result: "Nothing starts until you say yes." }),
    page: hasResult && yes ? "verify" : "plan",
  };
}

const ORDER: Record<Job["state"], number> = { running: 0, waiting: 1, problem: 2, done: 2, stopped: 2 };
/** What's running first, then what waits for the seller, then the newest. */
export const inOrder = (jobs: Job[]) => [...jobs].sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.updatedAt.localeCompare(a.updatedAt));

/** Names this exact list, so the page can say what it already has. */
export const nameOf = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);
