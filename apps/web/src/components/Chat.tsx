// The helper: ask by voice, by typing or with one tap. It answers from the numbers on screen, opens the right screen and reads aloud.
// There is no way to say yes to a plan from here. That button is only on the plan itself.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, messageOf } from "../api";
import { useDispute } from "../dispute";
import { useExplain } from "../explain";
import { followUps, isLookup, isTopic, lookupReply, replyTo, suggestions, type LookupTopic, type Reply, type Shop, type Suggestion, type Topic } from "../helper";
import { inr } from "../format";
import { currentLang, setLang, stop, t, tr } from "../i18n";
import { findTopic } from "../lang/heard";
import { answerOf } from "../result";
import { SavedMark } from "../saved";
import type { Lookup, Ticket, TrialVerification } from "../types";
import { allowSpeaking, chime, deviceHearing, getDeviceHearing, messageOfVoice, record, speak, stopSpeaking, VoiceError, type Recording } from "../voice";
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
  /** Gemini's words, only for advice. MarginLoop's figures go in the blanks. */
  advice?: Advice;
  /** Asked by voice, so the answer is read aloud too. */
  aloud?: boolean;
  /** From before a refresh. It's shown again, but nothing is read or asked again. */
  old?: boolean;
}

interface Advice {
  answer: string;
  values: Record<string, string>;
}

const KEPT = 20;
const KEY = "marginloop.chat";
const HANDS_FREE_KEY = "marginloop.handsfree";
/** Hands-free ends after this many questions without a tap, so a radio in the shop can't keep it going. */
const MAX_ROUNDS = 15;
/** And after this many answers in a row that weren't understood. */
const MAX_LOST = 3;
/** Hands-free listens this many times to silence or noise before it turns the mic off. */
const MAX_SILENT = 2;

const isAdvice = (x: unknown): x is Advice => typeof (x as Advice)?.answer === "string" && typeof (x as Advice).values === "object" && (x as Advice).values !== null;

function savedTurns(): Turn[] {
  try {
    const all = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Turn[];
    return all.filter((x) => typeof x.said === "string" && isTopic(x.topic) && (x.topic !== "advice" || isAdvice(x.advice))).map((x, id) => ({ id, said: x.said, topic: x.topic, advice: x.advice, old: true }));
  } catch {
    return [];
  }
}

function save(turns: Turn[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(turns.filter((x) => x.topic).slice(-KEPT).map(({ said, topic, advice }) => ({ said, topic, advice }))));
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
      return localStorage.getItem(HANDS_FREE_KEY) === "on";
    } catch {
      return false;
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
  /** Goes up by one each time the microphone should open again by itself. */
  const [again, setAgain] = useState(0);
  /** Goes up by one when hands-free ends by itself, so the seller is told. */
  const [ended, setEnded] = useState(0);
  const rounds = useRef({ asked: 0, lost: 0 });
  const answered = (topic: Topic) => {
    if (!wantsMore.current || topic === "bye" || document.hidden) return;
    rounds.current.asked++;
    rounds.current.lost = topic === "none" ? rounds.current.lost + 1 : 0;
    (rounds.current.asked < MAX_ROUNDS && rounds.current.lost < MAX_LOST ? setAgain : setEnded)((n) => n + 1);
  };

  const settle = (id: number, topic: Topic, open: boolean, aloud: boolean, advice?: Advice) => {
    if (topic === "lang:hi" || topic === "lang:en") setLang(topic === "lang:hi" ? "hi" : "en");
    change((all) => all.map((x) => (x.id === id ? { ...x, topic, advice } : x)));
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
    const before = latest.current.filter((x) => x.topic).slice(-3).map(({ said, topic }) => ({ said, topic: topic! }));
    const found = known ? { topic: known, open: false } : findTopic(said, before.at(-1)?.topic);
    change((all) => [...all.slice(1 - KEPT), { id, said, topic: null, aloud }]);
    if (found && !found.opinion) return settle(id, found.topic, found.open, aloud);
    const instead = found?.topic ?? "none"; // the nearest figure, when there's no advice to give
    try {
      const x = await api.post<{ topic: string; answer?: string; values?: Record<string, string> }>("/api/helper/topic", { question: said, lang: currentLang(), before });
      const advice = x.topic === "advice" && isAdvice(x) ? { answer: x.answer, values: x.values } : undefined;
      // An order's number can't come from Gemini, so it's asked for. Advice without words is no answer.
      settle(id, isTopic(x.topic) && x.topic !== "none" && (x.topic !== "advice" || advice) ? x.topic : instead, false, aloud, advice);
    } catch {
      settle(id, instead, false, aloud);
    }
  };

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
            onTicket={onTicket}
            onSaid={answered}
          />
        ))}
        {live && <p className="asked live" aria-hidden="true">{live}</p>}
      </div>
      <Composer voice={voice} onWords={setLive} ended={ended} onAsk={(text, aloud) => void ask(text, aloud)} onTap={() => void (rounds.current = { asked: 0, lost: 0 })} again={again} handsFree={handsFree} onHandsFree={changeHandsFree} />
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
  onTicket: (t: Ticket) => void;
  /** The answer was read aloud to the end, or there was none to read. */
  onSaid: (topic: Topic) => void;
}

function TurnView({ turn, last, shop, page, onGo, onUpload, onPick, onTicket, onSaid }: TurnProps) {
  const { topic, advice } = turn;
  const checking = topic === "result" && shop.ticket !== null && !shop.isUpload;
  const result = useResult(checking ? shop.ticket : null, onTicket);
  const looked = useLookup(topic && isLookup(topic) ? topic : null);
  const reply: Reply | null = !topic
    ? null
    : advice
      ? { lines: [t(advice.answer, advice.values)] }
      : isLookup(topic)
        ? looked.reply ?? { lines: [] }
        : checking
          ? { ...replyTo(topic, shop), lines: result.lines }
          : replyTo(topic, shop);
  const lines = reply?.lines ?? [];
  const text = lines.join("\n");
  const error = result.error ?? looked.error;
  const toast = useToast();

  const said = useRef(turn.old === true || !turn.aloud);
  // An error is said too. Someone who isn't looking would otherwise wait for an answer that never comes.
  const words = text || (error ? t("Sorry, I couldn't get that answer. Ask me again, or ask something else.") : "");
  useEffect(() => {
    if (said.current || !words) return;
    said.current = true;
    const done = () => onSaid(text ? topic! : "none");
    speak(`chat-${turn.id}`, words).then(
      (all) => all && done(),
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
        {!topic && <p className="waiting" role="status"><Spinner /> {t("Asking Gemini what you mean…")}</p>}
        {looked.waiting && <p className="waiting" role="status"><Spinner /> {t("Looking through your orders…")}</p>}
        {checking && !result.lines.length && !result.error && <p className="waiting" role="status"><Spinner /> {t("Checking your payments…")}</p>}
        {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={result.error ? result.retry : looked.retry}>{t("Try again")}</button></p>}
        {lines.map((line, i) => <p key={i}>{line}</p>)}
        {advice && <p className="small muted">{t("Gemini wrote this advice, and MarginLoop put in your numbers. You decide.")}</p>}
        {reply?.orders && last && <Suggestions shop={shop} list={reply.orders.map((id) => ({ topic: `order:${id.toLowerCase().replace(/[^a-z\d]+/g, " ").trim()}` as Topic, text: id }))} onPick={onPick} />}
        {topic === "complaint" && shop.ticket && !shop.isUpload && <Complain onGo={() => onGo("verify")} />}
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
      </div>
    </>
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
  return { error, lines: a ? [a.title + stop(), `${inr(a.saved)} ${a.savedOn}${stop()}`, a.text] : [], retry: () => setTries((n) => n + 1) };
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

type Mic = { state: "off" } | { state: "starting" } | { state: "listening"; recording: Recording } | { state: "writing" };

interface ComposerProps {
  voice: Voice;
  onAsk: (text: string, aloud: boolean) => void;
  /** The seller used the button, so someone is there. */
  onTap: () => void;
  /** Opens the microphone by itself when this goes up. */
  again: number;
  /** Goes up when the conversation ended by itself. */
  ended: number;
  /** The words so far, while the seller is talking. Empty once they're asked. */
  onWords: (text: string) => void;
  handsFree: boolean;
  onHandsFree: (on: boolean) => void;
}

const STOPPED = "I stopped listening. Tap the button to go on.";

function Composer({ voice, onAsk, onTap, again, ended, onWords, handsFree, onHandsFree }: ComposerProps) {
  const [text, setText] = useState("");
  const [mic, setMic] = useState<Mic>({ state: "off" });
  const [problem, setProblem] = useState<string | null>(null);
  const loudness = useRef<HTMLSpanElement>(null);
  const running = useRef<Recording | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    const away = () => document.hidden && running.current?.cancel(); // so does going to another app or tab
    document.addEventListener("visibilitychange", away);
    return () => {
      here.current = false;
      document.removeEventListener("visibilitychange", away);
      running.current?.cancel(); // closing the chat turns the microphone off
    };
  }, []);

  useEffect(() => {
    if (again && handsFree) void talk(true);
  }, [again]);
  useEffect(() => {
    if (ended) setProblem(STOPPED);
  }, [ended]);

  const keepOn = useRef(handsFree); // the switch can be turned off while the microphone is on
  keepOn.current = handsFree;
  const silent = useRef(0);
  const tapped = useRef(false);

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
    stopSpeaking();
    allowSpeaking();
    setProblem(null);
    setMic({ state: "starting" });
    try {
      if (byItself) await chime();
      for (let heard: string | null = null; heard === null; ) {
        if (!here.current) return;
        heard = await listen(byItself);
        if (heard) return onAsk(heard, true);
      }
    } catch (e) {
      if (here.current) setProblem(e instanceof VoiceError || e instanceof ApiError ? e.message : "The microphone didn't start. Another app may be using it. Try again, or type your question.");
    } finally {
      running.current = null;
      loudness.current?.style.setProperty("--loud", "0");
      if (here.current) {
        onWords("");
        setMic({ state: "off" });
      }
    }
  };

  /** Listens once. The words, null to listen again, or an empty text when it's over. */
  const listen = async (byItself: boolean): Promise<string | null> => {
    let live = "";
    let open = true;
    const recording = await record(
      (x) => loudness.current?.style.setProperty("--loud", String(Math.min(1, x * 9))),
      (words) => open && here.current && onWords((live = words)),
      voice === "device",
    );
    if (!here.current) return recording.cancel(), "";
    running.current = recording;
    setMic({ state: "listening", recording });
    /** In a conversation, a pause or a cough isn't the end. */
    const again = () => keepOn.current && !tapped.current && !document.hidden && ++silent.current < MAX_SILENT;
    try {
      const sound = await recording.sound;
      running.current = null;
      if (!here.current) return "";
      if (!sound) {
        if (live && !document.hidden) return live; // too soft for the recording, but Chrome made it out
        if (again()) return null;
        if (!byItself && !keepOn.current) throw new VoiceError("I didn't hear anything. Tap the button and speak close to the phone.");
        return setProblem(STOPPED), "";
      }
      setMic({ state: "writing" });
      let heard = "";
      let failed: unknown;
      try {
        heard = voice === "device" ? await recording.words : (await api.sound<{ text: string }>(`/api/helper/hear?lang=${currentLang()}`, sound)).text;
      } catch (e) {
        failed = e;
      }
      if (!here.current) return "";
      heard ||= live; // Chrome's own words are nearly as good
      if (heard) return heard;
      if (failed) throw failed;
      if (again()) return null;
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

  const listening = mic.state === "listening";
  return (
    <div className="composer">
      {problem && <p className="badge warn" role="alert">{tr(problem)}</p>}
      {canTalk ? (
        <>
          <button className={`mic primary${listening ? " on" : ""}`} onClick={() => void talk()} disabled={mic.state === "starting" || mic.state === "writing"} autoFocus>
            <span className="mic-mark" ref={loudness}>{mic.state === "starting" || mic.state === "writing" ? <Spinner /> : <Icon name={listening ? "stop" : "mic"} />}</span>
            <span role="status">
              {listening ? t("I'm listening. Tap when you're done") : mic.state === "writing" ? t("Writing down what you said…") : mic.state === "starting" ? t("Starting the microphone…") : t("Tap and speak")}
            </span>
          </button>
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
