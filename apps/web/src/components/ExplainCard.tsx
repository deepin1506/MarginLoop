// Asks Drilldown, a separate agent, why a figure moved. MarginLoop checks every number before it shows the answer.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, messageOf } from "../api";
import type { ComponentKey, DimensionKey, Explanation, ExplanationsView } from "../types";
import { RowBones, Spinner } from "./loading";
import { useToast } from "./toast";

const MAX_MISSES = 6;
/** Short, so each new step shows up soon after it happens. */
const WAIT_MS = 1500;
const SPLIT: Record<DimensionKey, string> = { zone: "shipping zone", qty: "units per order", status: "order outcome", box: "box" };

const busy = (v: ExplanationsView | undefined) => v?.questions.some((q) => q.explanation?.state === "asking") ?? false;

export function ExplainCard({ onLook }: { onLook: (component: ComponentKey, split: DimensionKey) => void }) {
  const [view, setView] = useState<ExplanationsView | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const following = useRef<AbortController | null>(null);
  const toast = useToast();

  /** Reads where every question stands, and keeps reading while Drilldown works. Picks up again after a refresh. */
  const follow = useCallback(async (from?: ExplanationsView) => {
    following.current?.abort();
    const stop = (following.current = new AbortController());
    let v = from;
    if (v) setView(v);
    let watched = busy(v);
    for (let misses = 0; !v || busy(v); ) {
      try {
        v = await api.get<ExplanationsView>(`/api/explain?waitMs=${v ? WAIT_MS : 0}`, stop.signal);
        if (stop.signal.aborted) return;
        misses = 0;
        watched ||= busy(v);
        setError(null);
        setView(v);
      } catch (e) {
        if (stop.signal.aborted) return;
        if (!(e instanceof ApiError) || !e.passing || ++misses > MAX_MISSES) return setError(messageOf(e));
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** misses, 15_000)));
        if (stop.signal.aborted) return;
      }
    }
    if (watched && location.hash && location.hash !== "#analyze") {
      toast.show({ id: "explain", tone: "info", text: "Drilldown has finished with your question.", action: { label: "Go to it", run: () => void (location.hash = "analyze") } });
    }
  }, [toast]);

  useEffect(() => {
    void follow();
    return () => following.current?.abort();
  }, [follow]);

  const ask = async (question: string, again = false) => {
    setPicked(question);
    setSending(question);
    setError(null);
    try {
      void follow(await api.post<ExplanationsView>("/api/explain", { question, again }));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSending(null);
    }
  };

  // Without a choice, the question that was asked last.
  const asked = view?.questions.filter((q) => q.explanation).sort((a, b) => b.explanation!.startedAt.localeCompare(a.explanation!.startedAt)) ?? [];
  const open = view?.questions.find((q) => q.id === picked) ?? asked[0];
  const x = open?.explanation;

  return (
    <section className="card explain">
      <h2>Ask Drilldown why</h2>
      <p className="muted">
        Drilldown is a separate AI agent that looks for the reason behind a number. It gets only totals for each group of orders, never an order number or a name.
        MarginLoop checks every number in its answer before you see it.
      </p>
      {!view && !error && <RowBones rows={2} />}
      {view && (
        <div className="questions" role="group" aria-label="Questions for Drilldown">
          {view.questions.map((q) => (
            <button
              key={q.id}
              aria-pressed={open?.id === q.id}
              disabled={sending !== null || (!view.connected && !q.explanation)}
              onClick={() => (q.explanation ? setPicked(q.id) : void ask(q.id))}
            >
              {(sending === q.id || q.explanation?.state === "asking") && <Spinner />}
              {q.text}
            </button>
          ))}
        </div>
      )}
      {view && !view.connected && <p className="badge info">Drilldown isn't connected yet, so it can't answer. <a href="#agents">See your agents</a></p>}
      {error && <p className="badge bad" role="alert">{error} <button className="link" onClick={() => { setError(null); void follow(); }}>Check again</button></p>}

      {x?.state === "asking" && <Live x={x} />}
      {open && x?.state === "done" && x.result && (
        <>
          <blockquote className="agent-quote">
            <b>{open.text}</b>
            <p role="status">{x.result.answer}</p>
          </blockquote>
          <p className="small muted">
            {x.result.writtenBy === "gemini" ? `Written by Gemini (${x.result.model}) for Drilldown.` : "Built from the numbers by Drilldown, without AI wording."} MarginLoop checked every number against its own.
          </p>
          <div className="explain-next">
            {x.result.lookAt && open.id !== "profit" && (
              <button onClick={() => onLook(open.id as ComponentKey, x.result!.lookAt!)}>See the split by {SPLIT[x.result.lookAt]}</button>
            )}
            {view?.connected && <button className="link" disabled={sending !== null} onClick={() => void ask(open.id, true)}>Ask again</button>}
          </div>
        </>
      )}
      {open && x?.state === "failed" && (
        <div className="explain-next">
          <p className="badge warn" role="alert">{x.error}</p>
          {view?.connected && <button className="primary" disabled={sending !== null} onClick={() => void ask(open.id)}>Try again</button>}
        </div>
      )}
      {x && x.state !== "asking" && (
        <details>
          <summary>What happened</summary>
          <Steps x={x} />
        </details>
      )}
    </section>
  );
}

function Live({ x }: { x: Explanation }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(x.startedAt)) / 1000));
  return (
    <div className="badge info live">
      <Steps x={x} live />
      <p className="small" role="status">
        {seconds > 8 ? "If Drilldown was asleep, waking up takes about a minute. " : ""}You can leave this screen.
      </p>
      <span className="clock" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit" });

function Steps({ x, live = false }: { x: Explanation; live?: boolean }) {
  return (
    <ol className="live-steps">
      {x.steps.map((s, i) => {
        const now = live && i === x.steps.length - 1;
        return (
          <li key={i} className={now ? "now" : undefined}>
            {now ? <Spinner /> : <span aria-hidden>{x.state === "failed" && i === x.steps.length - 1 ? "✕" : "✓"}</span>}
            <span>{s.text}</span>
            <time className="muted" dateTime={s.at}>{clock(s.at)}</time>
          </li>
        );
      })}
    </ol>
  );
}
