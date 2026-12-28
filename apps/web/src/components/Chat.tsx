// The helper: ask by voice, by typing or with one tap. It answers from the numbers on screen, opens the right screen and reads aloud.
// There is no way to say yes to a plan from here. That button is only on the plan itself.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, messageOf } from "../api";
import { useDispute } from "../dispute";
import { useExplain } from "../explain";
import { followUps, isClear, isLookup, isTopic, lookupReply, nearestTo, replyTo, suggestions, type LookupTopic, type Reply, type Shop, type Suggestion, type Topic } from "../helper";
import { inr } from "../format";
import { currentLang, stop, switchLang, t, tr } from "../i18n";
import { findTopic } from "../lang/heard";
import { answerOf } from "../result";
import { SavedMark } from "../saved";
import type { Lookup, Ticket, TrialVerification } from "../types";
import { allowSpeaking, chime, deviceHearing, getDeviceHearing, messageOfVoice, openMicrophone, speak, stopSpeaking, useSounding, useSpeaking, VoiceError, type Microphone, type Recording } from "../voice";
import { Live } from "./ExplainCard";
import { InMyLanguage } from "./language";
import { Listen } from "./Listen";
import { Spinner } from "./loading";
import { useToast } from "./toast";
import { Icon, type PageId } from "./ui";

interface Turn {
  id: number;
  /** What the seller asked, in their own words. */
  said: string;
  /** Null while Gemini works out what an unusual question is about. */
  topic: Topic | null;
  /** What the agent is doing for this question right now. */
  doing?: string[];
  /** Gemini's words. MarginLoop's figures go in the blanks. */
  advice?: Advice;
  /** Gemini couldn't be asked, so this is the nearest answer without it. */
  unavailable?: boolean;
  /** Asked by voice, so the answer is read aloud too. */
  aloud?: boolean;
  /** From before a refresh. It's shown again, but nothing is read or asked again. */
  old?: boolean;
}

interface Advice {
  answer: string;
  values: Record<string, string>;
  /** What it looked up, in order. */
  steps?: string[];
  /** A screen or a card to put under the answer. */
  show?: string;
  /** What Drilldown should look into. */
  dig?: string;
  /** What the seller may want to ask next. */
  next?: string[];
  /** What it will still know next time. */
  remembered?: string;
}
/** The agent's names for the screens. */
const SCREENS: Record<string, PageId> = { problem: "analyze", plan: "plan", result: "verify", activity: "activity", helpers: "agents" };

const KEPT = 20;
const KEY = "marginloop.chat";
const HANDS_FREE_KEY = "marginloop.handsfree";
/** Hands-free ends after this many questions without a tap, so a radio in the shop can't keep it going. */
const MAX_ROUNDS = 15;
/** And after this many answers in a row that weren't understood. */
const MAX_LOST = 3;
/** Hands-free listens this many times to silence or noise, eight seconds each, before it turns the mic off. */
const MAX_SILENT = 5;

const isAdvice = (x: unknown): x is Advice => typeof (x as Advice)?.answer === "string" && typeof (x as Advice).values === "object" && (x as Advice).values !== null;

function savedTurns(): Turn[] {
  try {
    const all = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Turn[];
    return all.filter((x) => typeof x.said === "string" && isTopic(x.topic) && (x.topic !== "advice" || isAdvice(x.advice))).map((x, id) => ({ id, said: x.said, topic: x.topic, advice: x.advice, unavailable: x.unavailable, old: true }));
  } catch {
    return [];
  }
}

function save(turns: Turn[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(turns.filter((x) => x.topic).slice(-KEPT).map(({ said, topic, advice, unavailable }) => ({ said, topic, advice, unavailable }))));
  } catch {
    /* it lasts until the chat closes */
  }
}

const OPEN_LABEL: Record<PageId, string> = { analyze: "See the problem", plan: "See the plan", verify: "See the result", agents: "See your helpers", activity: "See what happened" };
const onPhone = () => innerWidth < 700;

/** The big button that's on every screen. */
export function AskButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return (
    <button className="ask-button" aria-expanded={open} aria-haspopup="dialog" onClick={onOpen}>
      <span className="ask-mark"><Icon name="mic" /></span>
      <span>{t("Ask")}<small>{t("Speak or type")}</small></span>
    </button>
  );
}

/** What turns speech into text: Google's model, Chrome itself in the demo without internet, or nothing. */
type Voice = "server" | "device" | null;

interface Props {
  shop: Shop;
  voice: Voice;
  page: PageId;
  onClose: () => void;
  onUpload: () => void;
  onTicket: (t: Ticket) => void;
}

export function Chat({ shop, voice, page, onClose, onUpload, onTicket }: Props) {
  const [turns, setTurns] = useState(savedTurns);
  const latest = useRef(turns);
  /** Saved at once, because opening a screen on a phone closes the chat in the same moment. */
  const change = (how: (all: Turn[]) => Turn[]) => {
    latest.current = how(latest.current);
    save(latest.current);
    setTurns(latest.current);
  };
  /** What the seller is saying right now, word by word. */
  const [live, setLive] = useState("");
  const box = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const next = useRef(turns.length);
  const toast = useToast();

  useEffect(() => {
    const d = box.current!;
    if (!d.open) onPhone() ? d.showModal() : d.show();
    return () => d.close();
  }, []);
  // Answers grow while an agent works, so the end stays in view.
  useEffect(() => {
    const el = log.current!;
    const down = () => void (el.scrollTop = el.scrollHeight);
    down();
    const watch = new ResizeObserver(down);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => watch.disconnect();
  }, [turns.length, live !== ""]);

  const close = useCallback(() => {
    stopSpeaking((id) => id.startsWith("chat"));
    onClose();
  }, [onClose]);

  const go = (to: PageId) => {
    location.hash = to;
    if (onPhone()) onClose(); // what's being read aloud goes on
  };

  const [handsFree, setHandsFree] = useState(() => {
    try {
      return localStorage.getItem(HANDS_FREE_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const wantsMore = useRef(handsFree); // an answer that's being read aloud must see a later change
  const changeHandsFree = (on: boolean) => {
    wantsMore.current = on;
    setHandsFree(on);
    try {
      localStorage.setItem(HANDS_FREE_KEY, on ? "on" : "off");
    } catch {
      /* it lasts until the chat closes */
    }
  };
  /** Goes up by one each time the seller's turn comes and the microphone should listen again by itself. */
  const [again, setAgain] = useState(0);
  /** Why hands-free ended by itself. A new object each time, so the seller is told each time. */
  const [ended, setEnded] = useState<{ why: string | null } | null>(null);
  const rounds = useRef({ asked: 0, lost: 0 });
  /** The spoken question that's still being answered. Only its answer is read aloud. */
  const [answering, setAnswering] = useState<number | null>(null);
  const waitingFor = useRef<number | null>(null);
  const wait = (id: number | null) => {
    waitingFor.current = id;
    setAnswering(id);
  };
  const answered = (id: number, topic: Topic, stopped: boolean) => {
    if (waitingFor.current !== id) return; // another question came in between
    wait(null);
    if (stopped || !wantsMore.current || topic === "bye") return setEnded({ why: null });
    if (document.hidden) return setEnded({ why: AWAY });
    rounds.current.asked++;
    rounds.current.lost = topic === "none" ? rounds.current.lost + 1 : 0;
    if (rounds.current.lost >= MAX_LOST) setEnded({ why: LOST });
    else if (rounds.current.asked >= MAX_ROUNDS) setEnded({ why: LONG });
    else setAgain((n) => n + 1);
  };

  const settle = (id: number, topic: Topic, open: boolean, aloud: boolean, advice?: Advice, unavailable?: boolean) => {
    if (topic === "lang:hi" || topic === "lang:en") switchLang(topic === "lang:hi" ? "hi" : "en");
    change((all) => all.map((x) => (x.id === id ? { ...x, topic, advice, unavailable } : x)));
    if (!open) return;
    const reply = replyTo(topic, shop);
    if (!reply.page) return;
    if (onPhone()) {
      // The chat closes to show the screen, so the answer goes on without it.
      const talk = aloud && reply.lines.length > 0;
      if (talk) speak(`chat-${id}`, reply.lines.join("\n")).catch(() => {}); // it's on the screen as well
      toast.show({ id: "chat", tone: "info", text: reply.lines[0] ?? t("Here is the result."), action: talk ? { label: t("Stop"), run: () => stopSpeaking() } : undefined });
    }
    go(reply.page);
  };

  const ask = async (said: string, aloud = false, known?: Topic) => {
    const id = next.current++;
    stopSpeaking();
    wait(aloud ? id : null);
    const before = latest.current.filter((x) => x.topic).slice(-6).map(({ said, topic, advice }) => ({ said, topic: topic!, answer: advice?.answer }));
    const found = known ? { topic: known, open: false } : findTopic(said, before.at(-1)?.topic);
    const clear = found && !found.opinion && (known !== undefined || isClear(said, found.topic, before.at(-1)?.topic));
    change((all) => [...all.slice(1 - KEPT), { id, said, topic: null, aloud }]);
    if (clear) return settle(id, found.topic, found.open, aloud);
    const instead = found?.topic ?? nearestTo(said); // the nearest figure, when there's no advice to give
    const nearest = (unavailable?: boolean) => settle(id, instead, found?.open === true && !found.opinion, aloud, undefined, unavailable);
    try {
      let x: { topic?: string; unavailable?: boolean } & Partial<Advice> = {};
      await api.stream("/api/helper/ask", { question: said, lang: currentLang(), before }, ({ step, done }) => {
        if (typeof step === "string") change((all) => all.map((turn) => (turn.id === id ? { ...turn, doing: [...(turn.doing ?? []), step] } : turn)));
        if (done) x = done as typeof x;
      });
      const { topic: _, ...words } = x;
      const advice = x.topic === "advice" && isAdvice(words) ? words : undefined;
      if (advice?.remembered) setLearned((n) => n + 1);
      // An order's number can't come from Gemini, so it's asked for. Advice without words is no answer.
      if (isTopic(x.topic) && x.topic !== "none" && (x.topic !== "advice" || advice)) settle(id, x.topic, false, aloud, advice);
      else nearest(x.unavailable);
    } catch {
      nearest();
    }
  };

  /** Goes up by one when the agent remembered something new. */
  const [learned, setLearned] = useState(0);
  const tap = (topic: Topic, text: string) => void ask(text, false, topic);

  return (
    <dialog
      ref={box}
      className="chat"
      aria-labelledby="chat-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => e.key === "Escape" && close()}
      onClick={(e) => e.target === box.current && onPhone() && close()}
    >
      <div className="chat-head">
        <h2 id="chat-title">{t("Ask MarginLoop")}</h2>
        <button className="sheet-close" aria-label={t("Close")} onClick={close}>✕</button>
      </div>
      <div className="chat-log" ref={log} role="log" aria-live="polite">
        <div className="answer-bubble">
          <p>{t("Hello! Ask me anything about your numbers.")}</p>
          {!turns.length && <Suggestions shop={shop} onPick={tap} />}
          <Memory learned={learned} onForget={() => {
            stopSpeaking();
            wait(null);
            change(() => []);
          }} />
        </div>
        {turns.map((turn, i) => (
          <TurnView
            key={turn.id}
            turn={turn}
            last={i === turns.length - 1}
            shop={shop}
            page={page}
            onGo={go}
            onUpload={() => {
              close();
              onUpload();
            }}
            onPick={tap}
            onAsk={(text) => void ask(text)}
            onTicket={onTicket}
            mayTalk={() => waitingFor.current === turn.id}
            onSaid={(topic, stopped) => answered(turn.id, topic, stopped)}
          />
        ))}
        {live && <p className="asked live" aria-hidden="true">{live}</p>}
      </div>
      <Composer voice={voice} onWords={setLive} ended={ended} onAsk={(text, aloud) => void ask(text, aloud)} onTap={() => {
        rounds.current = { asked: 0, lost: 0 };
        wait(null);
      }} answering={answering !== null} again={again} handsFree={handsFree} onHandsFree={changeHandsFree} />
    </dialog>
  );
}

function Suggestions({ shop, list = suggestions(shop), onPick }: { shop: Shop; list?: Suggestion[]; onPick: (topic: Topic, text: string) => void }) {
  if (!list.length) return null;
  return (
    <div className="chat-suggestions" role="group" aria-label={t("Questions you can ask")}>
      {list.map((s) => <button key={s.topic} onClick={() => onPick(s.topic, s.text)}>{s.text}</button>)}
    </div>
  );
}

interface TurnProps {
  turn: Turn;
  last: boolean;
  shop: Shop;
  page: PageId;
  onGo: (to: PageId) => void;
  onUpload: () => void;
  onPick: (topic: Topic, text: string) => void;
  onAsk: (text: string) => void;
  onTicket: (t: Ticket) => void;
  /** False once the seller has asked something else. */
  mayTalk: () => boolean;
  /** The answer was read aloud, or there was none to read. `stopped` when the seller cut it short. */
  onSaid: (topic: Topic, stopped: boolean) => void;
}

function TurnView({ turn, last, shop, page, onGo, onUpload, onPick, onAsk, onTicket, mayTalk, onSaid }: TurnProps) {
  const { topic, advice } = turn;
  const checking = topic === "result" && shop.ticket !== null && !shop.isUpload;
  const result = useResult(checking ? shop.ticket : null, onTicket);
  const looked = useLookup(topic && isLookup(topic) ? topic : null);
  const reply: Reply | null = !topic
    ? null
    : advice
      ? { lines: [t(advice.answer, advice.values)], page: SCREENS[advice.show ?? ""], upload: advice.show === "upload" }
      : isLookup(topic)
        ? looked.reply ?? { lines: [] }
        : checking
          ? { ...replyTo(topic, shop), lines: result.lines }
          : replyTo(topic, shop);
  const own = reply?.lines ?? [];
  const lines = !turn.unavailable || !own.length
    ? own
    : topic === "none"
      ? [t("Gemini isn't answering right now, so I can't answer that one."), ...(last ? [t("I can still answer these from your own numbers:")] : [])] // the buttons leave once something else is asked
      : [t("Gemini isn't answering right now. Here is the nearest answer from your own numbers."), ...own];
  const text = lines.join("\n");
  const error = result.error ?? looked.error;
  const toast = useToast();

  const said = useRef(turn.old === true || !turn.aloud);
  // An error is said too. Someone who isn't looking would otherwise wait for an answer that never comes.
  const words = text || (error ? t("Sorry, I couldn't get that answer. Ask me again, or ask something else.") : "");
  useEffect(() => {
    if (said.current || !words) return;
    said.current = true;
    if (!mayTalk()) return;
    const done = (stopped = false) => onSaid(text ? topic! : "none", stopped);
    speak(`chat-${turn.id}`, words).then(
      (all) => done(!all),
      (e) => {
        toast.show({ id: "voice", tone: "warn", text: tr(messageOfVoice(e)) });
        done(); // the answer is on the screen, so the conversation goes on
      },
    );
  }, [words]);

  return (
    <>
      <p className="asked"><span className="sr-only">{t("You asked:")} </span>{turn.said}</p>
      <div className="answer-bubble">
        {!topic && <Steps done={turn.doing?.slice(0, -1) ?? []} now={turn.doing?.at(-1) ?? "Gemini is thinking about your question."} />}
        {advice?.steps && advice.steps.length > 0 && <Steps done={advice.steps} />}
        {looked.waiting && <p className="waiting" role="status"><Spinner /> {t("Looking through your orders…")}</p>}
        {checking && !result.lines.length && !result.error && <p className="waiting" role="status"><Spinner /> {t("Checking your payments…")}</p>}
        {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={result.error ? result.retry : looked.retry}>{t("Try again")}</button></p>}
        {lines.map((line, i) => <p key={i}>{line}</p>)}
        {advice && <p className="small muted">{Object.keys(advice.values).length ? t("Gemini wrote this, and MarginLoop put in your numbers. You decide.") : t("Gemini wrote this. It can be wrong.")}</p>}
        {advice?.remembered && <p className="badge ok">{t("I'll remember this: {name}", { name: advice.remembered })}</p>}
        {advice?.show === "drilldown" && advice.dig && !shop.isUpload && <Dig question={advice.dig} auto={!turn.old} />}
        {reply?.orders && last && <Suggestions shop={shop} list={reply.orders.map((id) => ({ topic: `order:${id.toLowerCase().replace(/[^a-z\d]+/g, " ").trim()}` as Topic, text: id }))} onPick={onPick} />}
        {(topic === "complaint" || advice?.show === "complaint") && shop.ticket && !shop.isUpload && <Complain onGo={() => onGo("verify")} />}
        {topic && !shop.isUpload && (topic === "why" || topic.startsWith("cost:")) && <Dig question={topic === "why" ? "profit" : topic.slice(5)} auto={topic !== "why" && !turn.old} />}
        {reply?.suggest && last && <Suggestions shop={shop} onPick={onPick} />}
        {lines.length > 0 && (
          <div className="answer-buttons">
            {reply!.upload && <button className="primary" onClick={onUpload}>{t("Use my own sheets")}</button>}
            {reply!.page && (reply!.page !== page || onPhone()) && <button className="primary" onClick={() => onGo(reply!.page!)}>{t(OPEN_LABEL[reply!.page])}</button>}
            <Listen id={`chat-${turn.id}`} text={text} />
          </div>
        )}
        {topic && last && lines.length > 0 && <Suggestions shop={shop} list={followUps(topic, shop)} onPick={onPick} />}
        {last && advice?.next && advice.next.length > 0 && (
          <div className="chat-suggestions" role="group" aria-label={t("Questions you can ask")}>
            {advice.next.map((q) => <button key={q} onClick={() => onAsk(q)}>{q}</button>)}
          </div>
        )}
      </div>
    </>
  );
}

/** What the agent did for this answer, and what it's doing now. */
function Steps({ done, now }: { done: string[]; now?: string }) {
  return (
    <ul className="chat-steps" role={now ? "status" : undefined} aria-label={t("What I did")}>
      {done.map((step, i) => <li key={i}><span aria-hidden="true">✓</span> {tr(step)}</li>)}
      {now && <li className="now"><Spinner /> {tr(now)}</li>}
    </ul>
  );
}

interface Remembered {
  notes: { at: string; text: string }[];
  asked: number;
}

/** Everything the agent remembers about this shop, and one button to clear it. */
function Memory({ learned, onForget }: { learned: number; onForget: () => void }) {
  const [memory, setMemory] = useState<Remembered | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    let here = true;
    api.get<Remembered>("/api/helper/memory").then((m) => here && setMemory(m), () => {}); // the chat works without it
    return () => void (here = false);
  }, [learned]);
  const forget = async () => {
    setBusy(true);
    try {
      setMemory(await api.post<Remembered>("/api/helper/forget"));
      onForget();
      toast.show({ id: "chat", tone: "ok", text: t("Forgotten. We start fresh.") });
    } catch (e) {
      toast.show({ id: "chat", tone: "warn", text: tr(messageOf(e)) });
    } finally {
      setBusy(false);
    }
  };
  if (!memory || (!memory.notes?.length && !memory.asked)) return null;
  return (
    <div className="chat-memory">
      <b>{memory.notes.length ? t("What I remember about this shop") : t("I remember your last questions here.")}</b>
      {memory.notes.length > 0 && <ul>{memory.notes.map((n) => <li key={n.at + n.text}>{n.text}</li>)}</ul>}
      <button className="link" disabled={busy} onClick={() => void forget()}>{t("Forget all of this")}</button>
    </div>
  );
}

/** The page is newer than the program that answers it. */
const OLD_SERVER = "MarginLoop was updated but not restarted, so it can't answer this yet. Restart it and try again.";

/** Figures the server works out from single orders. */
function useLookup(topic: LookupTopic | null) {
  const [found, setFound] = useState<Lookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!topic) return;
    let here = true;
    setError(null);
    api.post<Lookup>("/api/helper/lookup", { topic }).then((x) => here && setFound(x), (e) => here && setError(e instanceof ApiError && e.status === 404 ? OLD_SERVER : messageOf(e)));
    return () => void (here = false);
  }, [topic, tries]);
  return { reply: found && lookupReply(found), error, waiting: topic !== null && !found && !error, retry: () => setTries((n) => n + 1) };
}

/** Asks TriageAgent to write the complaint. Filing it takes a yes on the result screen, where the whole text can be read. */
function Complain({ onGo }: { onGo: () => void }) {
  const { view, error, busy, send, retry } = useDispute();
  const d = view?.dispute;
  const request = d?.request ?? view?.request;
  const ask = (label: string) =>
    view?.connected ? (
      <button className="primary" disabled={busy !== null} onClick={() => void send("ask", "/api/dispute")}>{label}</button>
    ) : (
      <p className="badge warn">{t("TriageAgent isn't connected, so it can't prepare this.")}</p>
    );
  return (
    <div className="dig">
      {!view && !error && <p className="waiting" role="status"><Spinner /> {t("Checking your delivery charges…")}</p>}
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={retry}>{t("Check again")}</button></p>}
      {view && !request && <p>{t("No order was charged more than our rate list, so there is nothing to complain about.")}</p>}
      {request && <p><b>{t("You may have paid {amount} too much for delivery", { amount: inr(request.total_overcharged) })}</b></p>}
      {view && request && !d && ask(t("Write my complaint"))}
      {d?.state === "asking" && <p className="waiting" role="status"><Spinner /> {t("TriageAgent is preparing your dispute.")} {t("It can take a minute or two.")}</p>}
      {d?.state === "filing" && <p className="waiting" role="status"><Spinner /> {t("Approved. TriageAgent is filing the ticket.")}</p>}
      {d?.state === "awaiting_approval" && (
        <>
          <p role="status">{t("Your complaint is ready. Read it, then say yes or no there.")} <SavedMark of="triageagent" /></p>
          <button className="primary" onClick={onGo}>{t("Read my complaint")}</button>
        </>
      )}
      {d?.state === "filed" && d.ticket && <p className="badge ok" role="status">{t("Filed as {id} in TriageAgent's practice system.", { id: d.ticket.number })}</p>}
      {d?.state === "rejected" && <><p role="status">{t("You rejected this dispute. Nothing was filed.")}</p>{ask(t("Ask for a new one"))}</>}
      {d?.state === "failed" && <><p className="badge warn" role="alert">{tr(d.error ?? "")}</p>{ask(t("Try again"))}</>}
      {d?.state === "unconfirmed" && <><p className="badge warn" role="alert">{tr(d.error ?? "")}</p>{ask(t("Check whether it was filed"))}</>}
    </div>
  );
}

/** The same check that opening the result screen does. */
function useResult(ticket: Ticket | null, onTicket: (t: Ticket) => void) {
  const [v, setV] = useState<TrialVerification | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const id = ticket?.ticketId;
  useEffect(() => {
    if (!id) return;
    let here = true;
    setError(null);
    api.post<{ ticket: Ticket; verification: TrialVerification }>(`/api/tickets/${id}/verify`).then(
      (r) => {
        if (!here) return;
        setV(r.verification);
        onTicket(r.ticket);
      },
      (e) => here && setError(messageOf(e)),
    );
    return () => void (here = false);
  }, [id, tries]);
  const a = v && answerOf(v);
  return { error, lines: a ? [a.title + stop(), `${inr(Math.abs(a.saved))} ${a.savedOn}${stop()}`, a.text] : [], retry: () => setTries((n) => n + 1) };
}

/** Drilldown looks into one cost, and each thing it does shows here as it happens. */
function Dig({ question, auto }: { question: string; auto: boolean }) {
  const { view, error, sending, ask, retry } = useExplain();
  const q = view?.questions.find((x) => x.id === question);
  const x = q?.explanation;
  const can = view?.connected === true && q !== undefined;
  const asked = useRef(false);
  useEffect(() => {
    if (!auto || asked.current || !can || x) return;
    asked.current = true;
    void ask(question);
  }, [can, auto]);

  if (!q || (!can && !x)) return null;
  return (
    <div className="dig">
      {!x && !sending && <button onClick={() => void ask(question)}>{t("Ask Drilldown to look deeper")}</button>}
      {!x && sending && <p className="waiting" role="status"><Spinner /> {t("Contacting Drilldown.")}</p>}
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={retry}>{t("Check again")}</button></p>}
      {x?.state === "asking" && <Live x={x} />}
      {x?.state === "failed" && <p className="badge warn" role="alert">{tr(x.error ?? "")} {can && <button className="link" onClick={() => void ask(question)}>{t("Try again")}</button>}</p>}
      {x?.state === "done" && x.result && (
        <InMyLanguage of={{ kind: "explanation", id: question }} texts={[x.result.answer]} note={t("Drilldown answered in English. This says the same thing.")}>
          {(english) => {
            const answer = english ? x.result!.answer : tr(x.result!.answer);
            return (
              <blockquote className="agent-quote">
                <b>{t("Drilldown says:")}</b>
                <p>{answer}</p>
                <p className="small muted">{t("MarginLoop checked every number against its own.")} <SavedMark of="drilldown" /></p>
                <Listen id={`chat-drilldown-${question}`} text={answer} />
              </blockquote>
            );
          }}
        </InMyLanguage>
      )}
    </div>
  );
}

type Mic = { state: "off" } | { state: "starting" } | { state: "again" } | { state: "listening"; recording: Recording } | { state: "writing" };

interface ComposerProps {
  voice: Voice;
  onAsk: (text: string, aloud: boolean) => void;
  /** The seller used the button, so someone is there. */
  onTap: () => void;
  /** Opens the microphone by itself when this goes up. */
  again: number;
  /** A spoken question is being answered. */
  answering: boolean;
  /** Set when the conversation ended by itself, with the reason, if the seller needs one. */
  ended: { why: string | null } | null;
  /** The words so far, while the seller is talking. Empty once they're asked. */
  onWords: (text: string) => void;
  handsFree: boolean;
  onHandsFree: (on: boolean) => void;
}

const SILENT = "I didn't hear you for a while, so I turned the microphone off.";
const AWAY = "You left this page, so I turned the microphone off.";
const LOST = "I couldn't answer the last few questions. Try one of the questions above.";
const LONG = "We've talked for a while, so I turned the microphone off.";

function Composer({ voice, onAsk, onTap, answering, again, ended, onWords, handsFree, onHandsFree }: ComposerProps) {
  const [text, setText] = useState("");
  const [mic, setMic] = useState<Mic>({ state: "off" });
  const [problem, setProblem] = useState<string | null>(null);
  /** Why the conversation stopped. Null when it's simply the seller's turn to start one. */
  const [paused, setPaused] = useState<string | null>(null);
  const [talked, setTalked] = useState(false);
  const loudness = useRef<HTMLSpanElement>(null);
  const microphone = useRef<Microphone | null>(null);
  const running = useRef<Recording | null>(null);
  const here = useRef(true);
  const micOff = () => {
    microphone.current?.close();
    microphone.current = null;
  };
  useEffect(() => {
    here.current = true;
    // Going to another app or tab turns the microphone off, and so does closing the chat.
    const away = () => {
      if (!document.hidden || !microphone.current) return;
      setPaused(AWAY);
      running.current?.cancel();
      micOff();
    };
    document.addEventListener("visibilitychange", away);
    return () => {
      here.current = false;
      document.removeEventListener("visibilitychange", away);
      running.current?.cancel();
      micOff();
    };
  }, []);

  useEffect(() => {
    if (again && handsFree) void talk(true);
  }, [again]);
  useEffect(() => {
    if (!ended) return;
    micOff();
    setPaused(ended.why);
  }, [ended]);
  useEffect(() => {
    if (!handsFree && mic.state === "off") micOff();
  }, [handsFree]);

  const keepOn = useRef(handsFree); // the switch can be turned off while the microphone is on
  keepOn.current = handsFree;
  const silent = useRef(0);
  const tapped = useRef(false);
  const ending = useRef(false);

  const talk = async (byItself = false) => {
    if (mic.state === "listening") {
      if (byItself) return;
      tapped.current = true;
      return mic.recording.finish();
    }
    if (mic.state !== "off") return;
    if (!byItself) onTap();
    silent.current = 0;
    tapped.current = false;
    ending.current = false;
    let asked = false;
    stopSpeaking();
    allowSpeaking();
    setProblem(null);
    setPaused(null);
    setTalked(true);
    setMic({ state: byItself ? "again" : "starting" });
    try {
      if (!microphone.current?.alive()) {
        micOff();
        const opened = await openMicrophone();
        if (!here.current || document.hidden || ending.current) return opened.close();
        microphone.current = opened;
      }
      if (byItself) await chime();
      for (let heard: string | null = null; heard === null; ) {
        if (!here.current || !microphone.current) return;
        heard = await listen(byItself);
        if (heard) {
          asked = true;
          return onAsk(heard, true);
        }
      }
    } catch (e) {
      if (here.current) setProblem(e instanceof VoiceError || e instanceof ApiError ? e.message : "The microphone didn't start. Another app may be using it. Try again, or type your question.");
    } finally {
      running.current = null;
      loudness.current?.style.setProperty("--loud", "0");
      if (!asked || !keepOn.current) micOff(); // in a conversation it stays open for the next question
      if (here.current) {
        onWords("");
        setMic({ state: "off" });
      }
    }
  };

  /** The seller's own end of the conversation. */
  const end = () => {
    ending.current = true;
    onTap();
    stopSpeaking((id) => id.startsWith("chat"));
    setPaused(null);
    setProblem(null);
    running.current?.cancel();
    micOff();
  };

  /** Listens once. The words, null to listen again, or an empty text when it's over. */
  const listen = async (byItself: boolean): Promise<string | null> => {
    let live = "";
    let open = true;
    const recording = microphone.current!.record(
      (x) => loudness.current?.style.setProperty("--loud", String(Math.min(1, x * 9))),
      (words) => open && here.current && onWords((live = words)),
      voice === "device",
    );
    running.current = recording;
    setMic({ state: "listening", recording });
    const over = () => !here.current || ending.current || document.hidden;
    /** In a conversation, a pause or a cough isn't the end. */
    const again = () => keepOn.current && !tapped.current && microphone.current?.alive() === true && ++silent.current < MAX_SILENT;
    try {
      const sound = await recording.sound;
      running.current = null;
      if (over()) return "";
      if (!sound) {
        if (live) return live; // too soft for the recording, but Chrome made it out
        if (again()) return null;
        if (!byItself && (tapped.current || !keepOn.current)) throw new VoiceError("I didn't hear anything. Tap the button and speak close to the phone.");
        return setPaused(SILENT), "";
      }
      setMic({ state: "writing" });
      let heard = "";
      let failed: unknown;
      try {
        heard = voice === "device" ? await recording.words : (await api.sound<{ text: string }>(`/api/helper/hear?lang=${currentLang()}`, sound)).text;
      } catch (e) {
        failed = e;
      }
      if (over()) return "";
      heard ||= live; // Chrome's own words are nearly as good
      if (heard) return setProblem(null), heard;
      const more = again();
      if (failed && !more) throw failed;
      if (failed) setProblem(failed instanceof ApiError || failed instanceof VoiceError ? failed.message : "I didn't hear any words. Try again, or type your question.");
      if (more) return null; // it listens on, and says what went wrong
      throw new VoiceError("I didn't hear any words. Try again, or type your question.");
    } finally {
      open = false;
    }
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    const question = text.trim();
    if (!question) return;
    setText("");
    setProblem(null);
    onAsk(question, false);
  };

  // The language decides what Chrome needs, so a change of language looks again.
  const lang = currentLang();
  const [device, setDevice] = useState<"looking" | "ready" | "needs_download" | "downloading" | "no">("looking");
  useEffect(() => {
    if (voice !== "device") return;
    let current = true;
    setDevice("looking");
    void deviceHearing().then((x) => current && setDevice(x));
    return () => void (current = false);
  }, [voice, lang]);
  const download = async () => {
    setProblem(null);
    setDevice("downloading");
    try {
      await getDeviceHearing();
    } catch (e) {
      if (here.current) setProblem((e as Error).message);
    }
    const now = await deviceHearing();
    if (here.current) setDevice(now);
  };
  const canTalk = voice === "server" || (voice === "device" && device === "ready");

  const sounding = useSounding();
  const reading = useSpeaking()?.startsWith("chat") === true && sounding;
  const phase = mic.state !== "off" ? mic.state : reading ? "speaking" : answering ? "thinking" : paused ? "paused" : talked && !problem ? "yours" : "off";
  const active = phase !== "off" && phase !== "paused" && phase !== "yours" && phase !== "starting";
  const busy = phase === "starting" || phase === "again" || phase === "writing";
  /** What's happening, what to do next, and what the button does. */
  const [title, hint, does] = {
    off: [t("Talk to me"), t("Tap the button and ask, for example: Why did my profit fall?"), t("Tap and speak")],
    starting: [t("Starting the microphone…"), t("If your browser asks, allow the microphone."), t("One moment…")],
    again: [t("Your turn"), t("Speak after the sound."), t("One moment…")],
    listening: [t("I'm listening. Speak now"), t("When you stop talking, I answer by myself."), t("I'm done talking")],
    writing: [t("Writing down what you said…"), t("Your answer comes next."), t("One moment…")],
    thinking: [t("Finding your answer…"), handsFree ? t("I'll read it aloud, then listen again.") : t("I'll read it aloud."), t("Ask something else")],
    speaking: [t("I'm answering"), handsFree && answering ? t("When I finish, I listen again by myself.") : t("Tap the button to ask the next question."), t("Stop and let me talk")],
    yours: [t("Your turn"), t("Tap the button to ask the next question."), t("Tap and speak")],
    paused: [t("I stopped listening"), paused ? tr(paused) : "", t("Tap to go on")],
  }[phase];
  return (
    <div className="composer">
      {problem && <p className="badge warn" role="alert">{tr(problem)}</p>}
      {canTalk ? (
        <>
          <div className="talk-state" data-phase={phase} role="status">
            <span className="mic-mark" ref={loudness}>{(busy && phase !== "again") || phase === "thinking" ? <Spinner /> : <Icon name={phase === "speaking" ? "speaker" : "mic"} />}</span>
            <p><b>{title}</b><small>{hint}</small></p>
          </div>
          <div className="talk-buttons">
            <button className={`mic primary${phase === "listening" ? " on" : ""}`} onClick={() => void talk()} disabled={busy} autoFocus>
              <Icon name={phase === "listening" ? "stop" : "mic"} /> {does}
            </button>
            {active && <button className="end-talk" onClick={end}>{t("End")}</button>}
          </div>
          <label className="hands-free">
            <input type="checkbox" role="switch" checked={handsFree} onChange={(e) => onHandsFree(e.target.checked)} />
            <span>{t("Keep talking")}<small>{t("I listen again after each answer. Say “stop” to end.")}</small></span>
          </label>
          <p className="muted small mic-note">{voice === "device" ? t("Chrome turns your voice into text on this computer. It isn't sent anywhere.") : t("Google turns your voice into text, and may use it to improve its products. MarginLoop doesn't keep it.")}</p>
        </>
      ) : device === "needs_download" || device === "downloading" ? (
        <div className="get-voice">
          <button className="primary" disabled={device === "downloading"} onClick={() => void download()}>{device === "downloading" ? <><Spinner /> {t("Downloading…")}</> : t("Get talking without internet")}</button>
          <p className="muted small mic-note">{t("Chrome downloads your language once. This needs internet, and takes a minute.")}</p>
        </div>
      ) : (
        <p className="muted small mic-note">{voice === "device" ? (device === "looking" ? "" : t("Talking without internet works only in Chrome on a computer. Type your question instead.")) : t("Talking isn't set up on this copy of MarginLoop. Type your question instead.")}</p>
      )}
      <form onSubmit={send}>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={t("Or type your question")} aria-label={t("Type your question")} enterKeyHint="send" />
        <button className="send" aria-label={t("Send")} disabled={!text.trim()}><Icon name="send" /></button>
      </form>
    </div>
  );
}
