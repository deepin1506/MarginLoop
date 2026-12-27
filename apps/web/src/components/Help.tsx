// Help that's always one tap away: a short tour on the first visit, a panel for each screen, and what the harder words mean.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { WORDS, type WordId } from "../words";
import { LanguageButtons } from "./language";
import { Icon, type IconName, type PageId } from "./ui";

const TOUR_KEY = "marginloop.tour";

const TOUR: { icon: IconName; title: string; text: string }[] = [
  { icon: "analyze", title: "See where your money goes", text: "MarginLoop compares two months of your orders and shows why you earn less on each one." },
  { icon: "bulb", title: "Get one clear fix", text: "It suggests one change to try, and shows how much you could save." },
  { icon: "plan", title: "You decide", text: "Read the plan, then say yes or no. Nothing is saved or sent without your yes." },
  { icon: "verify", title: "Check if it worked", text: "After the test, it compares your real payments and tells you if the change saved money." },
];

const PAGES: Record<PageId, { title: string; what: string; now: string; next: string; words: WordId[] }> = {
  analyze: {
    title: "The problem",
    what: "This screen shows how much less (or more) you earn on each order, and the biggest reasons.",
    now: "Look at the reason with the longest bar. Then press the big button at the bottom.",
    next: "You will see one change you can try.",
    words: ["profit_per_order", "paid_orders", "discount", "returns", "shipping", "commission"],
  },
  plan: {
    title: "The plan",
    what: "This screen shows one change to try, what it could save, and the exact plan you are asked to agree to.",
    now: "Read the plan. Press “Yes, start this plan” if you agree, or “No” if you don't.",
    next: "If you say yes, the plan is saved with its own number. If you say no, nothing changes.",
    words: ["single_order", "test", "goal", "ticket", "packaging"],
  },
  verify: {
    title: "The result",
    what: "This screen compares what you really paid after the change with what you paid before.",
    now: "Read the answer at the top. If the marketplace charged you too much, you can ask a helper to write a complaint.",
    next: "You read the complaint first. Nothing is filed until you say yes.",
    words: ["goal", "paid_orders", "returns", "shipping"],
  },
  agents: {
    title: "Your helpers",
    what: "These AI helpers do small jobs for you, such as writing the plan or finding the reason behind a number.",
    now: "You don't have to do anything here. You can check that they are connected.",
    next: "Your numbers never come from an AI helper. MarginLoop calculates them itself.",
    words: ["helper", "ticket"],
  },
  activity: {
    title: "What happened",
    what: "This screen lists everything done in this shop: what happened, when, and who did it.",
    now: "Look for “Didn't work” first. It says what failed and why.",
    next: "New things appear at the top by themselves.",
    words: ["helper", "ticket"],
  },
};

interface HelpControls {
  openHelp: () => void;
  openWord: (id: WordId) => void;
}
const HelpContext = createContext<HelpControls>({ openHelp: () => {}, openWord: () => {} });
export const useHelp = () => useContext(HelpContext);

type Open = { kind: "tour" } | { kind: "help" } | { kind: "word"; id: WordId } | null;

const tourSeen = () => {
  try {
    return localStorage.getItem(TOUR_KEY) !== null;
  } catch {
    return true; // storage is blocked, so don't show it on every visit
  }
};

export function HelpProvider({ page, children }: { page: PageId; children: ReactNode }) {
  const [open, setOpen] = useState<Open>(() => (tourSeen() ? null : { kind: "tour" }));
  const controls = useMemo<HelpControls>(() => ({ openHelp: () => setOpen({ kind: "help" }), openWord: (id) => setOpen({ kind: "word", id }) }), []);
  const close = useCallback(() => {
    try {
      localStorage.setItem(TOUR_KEY, "seen");
    } catch {
      /* nothing to remember it in */
    }
    setOpen(null);
  }, []);

  return (
    <HelpContext value={controls}>
      {children}
      {open?.kind === "tour" && <Tour onClose={close} />}
      {open?.kind === "help" && <HelpPanel page={page} onClose={close} onTour={() => setOpen({ kind: "tour" })} />}
      {open?.kind === "word" && (
        <Sheet title={t(WORDS[open.id].word)} onClose={close}>
          <p>{t(WORDS[open.id].meaning)}</p>
          <button className="primary" onClick={close}>{t("OK, got it")}</button>
        </Sheet>
      )}
    </HelpContext>
  );
}

/** A word that explains itself when tapped. */
export function Term({ id, children }: { id: WordId; children: ReactNode }) {
  const { openWord } = useHelp();
  return <button type="button" className="term" title={t("What does this mean?")} onClick={() => openWord(id)}>{children}</button>;
}

export function HelpButton() {
  const { openHelp } = useHelp();
  return <button className="help-button" onClick={openHelp}><Icon name="help" /> {t("Help")}</button>;
}

function HelpPanel({ page, onClose, onTour }: { page: PageId; onClose: () => void; onTour: () => void }) {
  const p = PAGES[page];
  return (
    <Sheet title={t(p.title)} onClose={onClose}>
      <h3>{t("What this shows")}</h3>
      <p>{t(p.what)}</p>
      <h3>{t("What to do now")}</h3>
      <p>{t(p.now)}</p>
      <h3>{t("What happens next")}</h3>
      <p>{t(p.next)}</p>
      <h3>{t("Words on this screen")}</h3>
      <dl className="word-list">
        {p.words.map((w) => (
          <div key={w}><dt>{t(WORDS[w].word)}</dt><dd>{t(WORDS[w].meaning)}</dd></div>
        ))}
      </dl>
      <div className="sheet-buttons">
        <button className="primary" onClick={onClose}>{t("OK, got it")}</button>
        <button onClick={onTour}>{t("Show the short tour")}</button>
      </div>
    </Sheet>
  );
}

function Tour({ onClose }: { onClose: () => void }) {
  const [at, setAt] = useState(0);
  const card = TOUR[at]!;
  const last = at === TOUR.length - 1;
  return (
    <Sheet title={t(card.title)} onClose={onClose} className="tour" top={<>{at === 0 && <LanguageButtons />}<span className="tour-icon"><Icon name={card.icon} /></span></>}>
      <p role="status">{t(card.text)}</p>
      <p className="muted small">{t("{n} of {total}", { n: at + 1, total: TOUR.length })}</p>
      <div className="sheet-buttons">
        <button className="primary" autoFocus onClick={() => (last ? onClose() : setAt(at + 1))}>{last ? t("Show my numbers") : t("Next")}</button>
        {!last && <button onClick={onClose}>{t("Skip")}</button>}
      </div>
    </Sheet>
  );
}

/** Slides up from the bottom on a phone, and sits in the middle on a laptop. */
export function Sheet({ title, top, className = "", onClose, children }: { title: string; top?: ReactNode; className?: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = box.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={box}
      className={`sheet ${className}`}
      aria-labelledby="sheet-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === box.current && onClose()} // outside the box
    >
      <div className="sheet-body">
        {top}
        <div className="sheet-head">
          <h2 id="sheet-title">{title}</h2>
          <button className="sheet-close" aria-label={t("Close")} onClick={onClose}>✕</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
