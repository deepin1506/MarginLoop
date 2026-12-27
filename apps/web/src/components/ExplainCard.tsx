// Asks Drilldown, a separate agent, why a figure moved. MarginLoop checks every number before it shows the answer.

import { useCallback, useEffect, useState } from "react";
import { useExplain } from "../explain";
import { isFollowing } from "../follow";
import type { ComponentKey, DimensionKey, Explanation } from "../types";
import { clockTime } from "../format";
import { t, tr } from "../i18n";
import { SavedMark } from "../saved";
import { InMyLanguage } from "./language";
import { RowBones, Spinner } from "./loading";
import { useToast } from "./toast";

const SPLIT: Record<DimensionKey, string> = { zone: "See the split by shipping zone", qty: "See the split by units per order", status: "See the split by order outcome", box: "See the split by box" };

export function ExplainCard({ onLook }: { onLook: (component: ComponentKey, split: DimensionKey) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const toast = useToast();
  const finished = useCallback(() => {
    if (!isFollowing() && location.hash && location.hash !== "#analyze") {
      toast.show({ id: "explain", tone: "info", text: t("Drilldown has finished with your question."), action: { label: t("Go to it"), run: () => void (location.hash = "analyze") } });
    }
  }, [toast]);
  const { view, error, sending, ask: send, retry } = useExplain(finished);
  const ask = (question: string, again = false) => {
    setPicked(question);
    return send(question, again);
  };

  // Without a choice, the question that was asked last.
  const asked = view?.questions.filter((q) => q.explanation).sort((a, b) => b.explanation!.startedAt.localeCompare(a.explanation!.startedAt)) ?? [];
  const open = view?.questions.find((q) => q.id === picked) ?? asked[0];
  const x = open?.explanation;

  return (
    <section className="card explain">
      <h2 tabIndex={-1}>{t("Want to know why?")}</h2>
      <p className="muted">
        {t("Tap a question. Drilldown, an AI helper, looks for the reason. It sees only totals, never an order number or a name, and MarginLoop checks its numbers.")}
      </p>
      {!view && !error && <RowBones rows={2} />}
      {view && (
        <div className="questions" role="group" aria-label={t("Questions for Drilldown")}>
          {view.questions.map((q) => (
            <button
              key={q.id}
              aria-pressed={open?.id === q.id}
              disabled={sending !== null || (!view.connected && !q.explanation)}
              onClick={() => (q.explanation ? setPicked(q.id) : void ask(q.id))}
            >
              {(sending === q.id || q.explanation?.state === "asking") && <Spinner />}
              {tr(q.text)}
            </button>
          ))}
        </div>
      )}
      {view && !view.connected && <p className="badge info">{t("Drilldown isn't connected yet, so it can't answer.")} <a href="#agents">{t("See your helpers")}</a></p>}
      {error && <p className="badge bad" role="alert">{tr(error)} <button className="link" onClick={retry}>{t("Check again")}</button></p>}

      {x?.state === "asking" && <Live x={x} />}
      {open && x?.state === "done" && x.result && (
        <>
          <InMyLanguage key={open.id} of={{ kind: "explanation", id: open.id }} texts={[x.result.answer]} note={t("Drilldown answered in English. This says the same thing.")}>
            {(english) => (
              <blockquote className="agent-quote">
                <b>{english ? open.text : tr(open.text)}</b>
                <p role="status">{english ? x.result!.answer : tr(x.result!.answer)}</p>
              </blockquote>
            )}
          </InMyLanguage>
          <p className="small muted">
            {x.result.writtenBy === "gemini" ? t("Written by Gemini ({model}) for Drilldown.", { model: x.result.model ?? "" }) : t("Built from the numbers by Drilldown, without AI wording.")} {t("MarginLoop checked every number against its own.")} <SavedMark of="drilldown" />
          </p>
          <div className="explain-next">
            {x.result.lookAt && open.id !== "profit" && (
              <button onClick={() => onLook(open.id as ComponentKey, x.result!.lookAt!)}>{t(SPLIT[x.result.lookAt])}</button>
            )}
            {view?.connected && <button className="link" disabled={sending !== null} onClick={() => void ask(open.id, true)}>{t("Ask again")}</button>}
          </div>
        </>
      )}
      {open && x?.state === "failed" && (
        <div className="explain-next">
          <p className="badge warn" role="alert">{tr(x.error ?? "")}</p>
          {view?.connected && <button className="primary" disabled={sending !== null} onClick={() => void ask(open.id)}>{t("Try again")}</button>}
        </div>
      )}
      {x && x.state !== "asking" && (
        <details>
          <summary>{t("What happened")}</summary>
          <Steps x={x} />
        </details>
      )}
    </section>
  );
}

export function Live({ x }: { x: Explanation }) {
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
        {seconds > 8 && `${t("If Drilldown was asleep, waking up takes about a minute.")} `}{t("You can leave this screen.")}
      </p>
      <span className="clock" aria-hidden>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
    </div>
  );
}

export function Steps({ x, live = false }: { x: Explanation; live?: boolean }) {
  return (
    <ol className="live-steps">
      {x.steps.map((s, i) => {
        const now = live && i === x.steps.length - 1;
        return (
          <li key={i} className={now ? "now" : undefined}>
            {now ? <Spinner /> : <span aria-hidden>{x.state === "failed" && i === x.steps.length - 1 ? "✕" : "✓"}</span>}
            <span>{tr(s.text)}</span>
            <time className="muted" dateTime={s.at}>{clockTime(s.at)}</time>
          </li>
        );
      })}
    </ol>
  );
}
