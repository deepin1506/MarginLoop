// The helper: ask by voice, by typing or with one tap. It answers from the numbers on screen, opens the right screen and reads aloud.
// There is no way to say yes to a plan from here. That button is only on the plan itself.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, messageOf } from "../api";
import { useExplain } from "../explain";
import { isTopic, pageOf, replyTo, suggestions, type Shop, type Topic } from "../helper";
import { inr } from "../format";
import { currentLang, setLang, stop, t, tr } from "../i18n";
import { findTopic } from "../lang/heard";
import { answerOf } from "../result";
import type { Ticket, TrialVerification } from "../types";
import { allowSpeaking, messageOfVoice, record, speak, stopSpeaking, VoiceError, type Recording } from "../voice";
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
  /** Asked by voice, so the answer is read aloud too. */
  aloud?: boolean;
  /** From before a refresh. It's shown again, but nothing is read or asked again. */
  old?: boolean;
}

const KEPT = 20;
const KEY = "marginloop.chat";

function savedTurns(): Turn[] {
  try {
    const all = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Turn[];
    return all.filter((x) => typeof x.said === "string" && isTopic(x.topic)).map((x, id) => ({ id, said: x.said, topic: x.topic, old: true }));
  } catch {
    return [];
  }
}

function save(turns: Turn[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(turns.filter((x) => x.topic).slice(-KEPT).map(({ said, topic }) => ({ said, topic }))));
  } catch {
    /* it lasts until the chat closes */
  }
}

const OPEN_LABEL: Record<PageId, string> = { analyze: "See the problem", plan: "See the plan", verify: "See the result", agents: "See your helpers" };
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

interface Props {
  shop: Shop;
  voice: boolean;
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
  }, [turns.length]);

  const close = useCallback(() => {
    stopSpeaking((id) => id.startsWith("chat"));
    onClose();
  }, [onClose]);

  const go = (to: PageId) => {
    location.hash = to;
    if (onPhone()) onClose(); // what's being read aloud goes on
  };

  const settle = (id: number, topic: Topic, open: boolean, aloud: boolean) => {
    if (topic === "lang:hi" || topic === "lang:en") setLang(topic === "lang:hi" ? "hi" : "en");
    change((all) => all.map((x) => (x.id === id ? { ...x, topic } : x)));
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
    const found = known ? { topic: known, open: false } : findTopic(said);
    change((all) => [...all.slice(1 - KEPT), { id, said, topic: null, aloud }]);
    if (found) return settle(id, found.topic, found.open, aloud);
    try {
      const { topic } = await api.post<{ topic: string }>("/api/helper/topic", { question: said });
      settle(id, isTopic(topic) ? topic : "none", false, aloud);
    } catch {
      settle(id, "none", false, aloud);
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
          />
        ))}
      </div>
      <Composer voice={voice} onAsk={(text, aloud) => void ask(text, aloud)} />
    </dialog>
  );
}

function Suggestions({ shop, onPick }: { shop: Shop; onPick: (topic: Topic, text: string) => void }) {
  return (
    <div className="chat-suggestions" role="group" aria-label={t("Questions you can ask")}>
      {suggestions(shop).map((s) => <button key={s.topic} onClick={() => onPick(s.topic, s.text)}>{s.text}</button>)}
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
}

function TurnView({ turn, last, shop, page, onGo, onUpload, onPick, onTicket }: TurnProps) {
  const { topic } = turn;
  const reply = topic && replyTo(topic, shop);
  const checking = topic === "result" && shop.ticket !== null && !shop.isUpload;
  const result = useResult(checking ? shop.ticket : null, onTicket);
  const lines = !reply ? [] : checking ? result.lines : reply.lines;
  const text = lines.join("\n");
  const toast = useToast();

  const said = useRef(turn.old === true || !turn.aloud);
  useEffect(() => {
    if (said.current || !text) return;
    said.current = true;
    speak(`chat-${turn.id}`, text).catch((e) => toast.show({ id: "voice", tone: "warn", text: tr(messageOfVoice(e)) }));
  }, [text]);

  return (
    <>
      <p className="asked"><span className="sr-only">{t("You asked:")} </span>{turn.said}</p>
      <div className="answer-bubble">
        {!topic && <p className="waiting" role="status"><Spinner /> {t("Asking Gemini what you mean…")}</p>}
        {checking && !result.lines.length && !result.error && <p className="waiting" role="status"><Spinner /> {t("Checking your payments…")}</p>}
        {result.error && <p className="badge bad" role="alert">{tr(result.error)} <button className="link" onClick={result.retry}>{t("Try again")}</button></p>}
        {lines.map((line, i) => <p key={i}>{line}</p>)}
        {topic && !shop.isUpload && (topic === "why" || topic.startsWith("cost:")) && <Dig question={topic === "why" ? "profit" : topic.slice(5)} auto={topic !== "why" && !turn.old} />}
        {reply?.suggest && last && <Suggestions shop={shop} onPick={onPick} />}
        {lines.length > 0 && (
          <div className="answer-buttons">
            {reply!.upload && <button className="primary" onClick={onUpload}>{t("Use my own sheets")}</button>}
            {reply!.page && (reply!.page !== page || onPhone()) && <button className="primary" onClick={() => onGo(reply!.page!)}>{t(OPEN_LABEL[reply!.page])}</button>}
            <Listen id={`chat-${turn.id}`} text={text} />
          </div>
        )}
      </div>
    </>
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
                <p className="small muted">{t("MarginLoop checked every number against its own.")}</p>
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

function Composer({ voice, onAsk }: { voice: boolean; onAsk: (text: string, aloud: boolean) => void }) {
  const [text, setText] = useState("");
  const [mic, setMic] = useState<Mic>({ state: "off" });
  const [problem, setProblem] = useState<string | null>(null);
  const loudness = useRef<HTMLSpanElement>(null);
  const running = useRef<Recording | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      running.current?.cancel(); // closing the chat turns the microphone off
    };
  }, []);

  const talk = async () => {
    if (mic.state === "listening") return mic.recording.finish();
    if (mic.state !== "off") return;
    stopSpeaking();
    allowSpeaking();
    setProblem(null);
    setMic({ state: "starting" });
    try {
      const recording = await record((x) => loudness.current?.style.setProperty("--loud", String(Math.min(1, x * 9))));
      if (!here.current) return recording.cancel();
      running.current = recording;
      setMic({ state: "listening", recording });
      const sound = await recording.sound;
      running.current = null;
      if (!here.current) return;
      if (!sound) throw new VoiceError("I didn't hear anything. Tap the button and speak close to the phone.");
      setMic({ state: "writing" });
      const { text: heard } = await api.sound<{ text: string }>(`/api/helper/hear?lang=${currentLang()}`, sound);
      if (!here.current) return;
      if (!heard) throw new VoiceError("I didn't hear any words. Try again, or type your question.");
      onAsk(heard, true);
    } catch (e) {
      if (here.current) setProblem(e instanceof VoiceError || e instanceof ApiError ? e.message : "The microphone didn't start. Another app may be using it. Try again, or type your question.");
    } finally {
      running.current = null;
      if (here.current) setMic({ state: "off" });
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

  const listening = mic.state === "listening";
  return (
    <div className="composer">
      {problem && <p className="badge warn" role="alert">{tr(problem)}</p>}
      {voice ? (
        <>
          <button className={`mic primary${listening ? " on" : ""}`} onClick={() => void talk()} disabled={mic.state === "starting" || mic.state === "writing"} autoFocus>
            <span className="mic-mark" ref={loudness}>{mic.state === "starting" || mic.state === "writing" ? <Spinner /> : <Icon name={listening ? "stop" : "mic"} />}</span>
            <span role="status">
              {listening ? t("I'm listening. Tap when you're done") : mic.state === "writing" ? t("Writing down what you said…") : mic.state === "starting" ? t("Starting the microphone…") : t("Tap and speak")}
            </span>
          </button>
          <p className="muted small mic-note">{t("Google turns your voice into text, and may use it to improve its products. MarginLoop doesn't keep the recording.")}</p>
        </>
      ) : (
        <p className="muted small mic-note">{t("Talking isn't set up on this copy of MarginLoop. Type your question instead.")}</p>
      )}
      <form onSubmit={send}>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={t("Or type your question")} aria-label={t("Type your question")} enterKeyHint="send" />
        <button className="send" aria-label={t("Send")} disabled={!text.trim()}><Icon name="send" /></button>
      </form>
    </div>
  );
}
