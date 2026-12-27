import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, currentDataset, messageOf } from "./api";
import { ActivityNote, ActivitySection, WorkingStrip } from "./components/ActivitySection";
import { AgentsSection } from "./components/AgentsSection";
import { AnalyzeSection } from "./components/AnalyzeSection";
import { AskButton, Chat } from "./components/Chat";
import { Display } from "./components/Display";
import { Follow } from "./components/Follow";
import { HelpButton, HelpProvider } from "./components/Help";
import { LanguagePicker } from "./components/language";
import { ScreenSkeleton } from "./components/loading";
import { useSignOut } from "./components/SignInGate";
import { ShopPicker } from "./components/ShopPicker";
import { PlanSection } from "./components/PlanSection";
import { useToast } from "./components/toast";
import { Brand, Icon, type PageId, type StepId } from "./components/ui";
import { UploadPanel } from "./components/UploadPanel";
import { VerifySection } from "./components/VerifySection";
import { HOME, type FollowKind } from "./follow";
import { fixState } from "./fix";
import { inr } from "./format";
import { t, tr } from "./i18n";
import { LiveProvider } from "./live";
import { SavedBanner, setSaved } from "./saved";
import { FIRST_SHOP, SAMPLES } from "./shops";
import { stopSpeaking, setNaturalVoice } from "./voice";
import type { BoxForecast, DatasetInfo, Health, MarginAnalysis, Ticket } from "./types";

interface Loaded {
  health: Health;
  info: DatasetInfo;
  analysis: MarginAnalysis;
  forecast: BoxForecast;
}

const STEP_IDS: StepId[] = ["analyze", "plan", "verify"];
const LABELS: Record<StepId, string> = { analyze: "Problem", plan: "Plan", verify: "Result" };
/** Addresses from before the forecast and the ticket became one screen. */
const MOVED: Record<string, StepId> = { forecast: "plan", ticket: "plan" };

const VERIFY_NOTE: Record<Ticket["status"], string> = {
  open: "Ready to see",
  trial_met: "Goal reached",
  trial_not_met: "Goal not reached",
  awaiting_settlements: "Waiting for payments",
};

/** The page in the address, so the back button and links work. */
function usePage(steps: StepId[]): PageId {
  const [hash, setHash] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const onChange = () => {
      const now = location.hash.slice(1);
      if (MOVED[now]) history.replaceState(null, "", `#${MOVED[now]}`); // the address always names the screen that's open
      setHash(MOVED[now] ?? now);
    };
    onChange();
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash === "agents" || hash === "activity" ? hash : (steps.find((s) => s === hash) ?? "analyze");
}

const isUploadId = (id: string | null) => id?.startsWith("up_") ?? false;
const sample = (id: string | null) => SAMPLES[id ?? FIRST_SHOP] ?? SAMPLES[FIRST_SHOP]!;

export function App() {
  const [data, setData] = useState<Loaded | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [uploading, setUploading] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [asking, setAsking] = useState(false);
  const stopAsking = useCallback(() => setAsking(false), []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const signOut = useSignOut();
  const toast = useToast();
  const latest = useRef(0); // so a slow answer for the old data can't replace the new data

  const load = useCallback(async (): Promise<boolean> => {
    const turn = ++latest.current;
    setData(null);
    setTicket(null);
    setError(null);
    try {
      const [health, info, analysis, forecast, saved] = await Promise.all([
        api.get<Health>("/api/health"),
        api.get<DatasetInfo>("/api/dataset"),
        api.get<MarginAnalysis>("/api/analysis"),
        api.get<BoxForecast>("/api/forecast"),
        api.get<{ tickets: Ticket[] }>("/api/tickets"),
      ]);
      if (turn !== latest.current) return false;
      setTicket(saved.tickets[0] ?? null);
      setNaturalVoice(health.naturalVoice === true);
      setSaved(health.saved);
      setData({ health, info, analysis, forecast });
      return true;
    } catch (e) {
      if (turn !== latest.current) return false;
      if (e instanceof ApiError && e.status === 410 && currentDataset.get()) {
        currentDataset.set(null);
        setNotice("Your upload is no longer available, so this is the sample shop again. Uploads aren't saved.");
        return load();
      }
      setError(messageOf(e));
      return false;
    }
  }, []);
  useEffect(() => {
    void load();
    return () => void latest.current++;
  }, [load]);

  // A failed load tries again by itself once the connection is back.
  useEffect(() => {
    if (!error) return;
    const again = () => void load();
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [error, load]);

  const show = (datasetId: string | null) => {
    currentDataset.set(datasetId);
    setNotice(null);
    for (const id of ["gemini", "ticket", "verify", "dispute", "explain"]) toast.dismiss(id); // they were about the other data
    setUploading(false);
    location.hash = "analyze";
    window.scrollTo(0, 0);
    void load().then((ok) => ok && toast.show({ id: "dataset", tone: "ok", text: isUploadId(datasetId) ? t("Your sheets are in. These are your numbers.") : t("This is a sample shop: {problem}.", { problem: t(sample(datasetId).problem) }) }));
  };

  const isUpload = data ? data.info.kind === "upload" : isUploadId(currentDataset.get());
  const steps = isUpload ? STEP_IDS.filter((s) => s !== "verify") : STEP_IDS;
  const step = usePage(steps);

  // A new step starts at its top, with focus on its title.
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    stopSpeaking((id) => id.startsWith("page"));
    const card = landing.current && document.querySelector<HTMLElement>(`#step-${step} ${landing.current}`);
    landing.current = null;
    if (card) {
      card.scrollIntoView({ block: "start" });
      card.classList.add("arrived");
      card.addEventListener("animationend", () => card.classList.remove("arrived"), { once: true });
      card.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
      return;
    }
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>(`#step-${step} h1`)?.focus({ preventScroll: true });
  }, [step]);
  /** The card to show when the seller is brought back from watching an agent. */
  const landing = useRef<string | null>(null);
  const comeBack = (kind: FollowKind) => {
    landing.current = HOME[kind].card;
    location.hash = HOME[kind].page;
  };

  const seller = data?.analysis.seller;
  const change = data?.analysis.waterfall.totalDelta ?? 0;
  const notes: Record<StepId, string> = {
    analyze: data ? t(change < 0 ? "{amount} less an order" : "{amount} more an order", { amount: inr(Math.abs(change)) }) : "",
    plan: !data ? "" : ticket ? t("You said yes") : fixState(data.forecast) !== "worth_trying" ? t("No change needed") : t("Save {amount} an order", { amount: inr(data.forecast.savingsPerOrder.total) }),
    verify: !data ? "" : ticket ? t(VERIFY_NOTE[ticket.status]) : fixState(data.forecast) === "worth_trying" ? t("After your yes") : t("Nothing to check"),
  };
  const done = (s: StepId) => (s === "plan" && !!ticket) || (s === "verify" && ticket?.status === "trial_met");
  const upload = () => {
    setAsking(false);
    setChoosing(false);
    setUploading(true);
    window.scrollTo(0, 0);
  };
  const shop = (
    <section className="card shop">
      <p><b>{isUpload ? t("These are your own numbers.") : t("This is a sample shop.")}</b> {isUpload ? t("They aren't saved, and they go when you close this tab.") : t("Do you want to see your own numbers?")}</p>
      <div>
        <button onClick={() => setChoosing(true)}>{isUpload ? t("Back to the sample shops") : t("Try another shop")}</button>
        <button onClick={upload}>{isUpload ? t("Upload again") : t("Use my own sheets")}</button>
      </div>
    </section>
  );

  return (
    <LiveProvider key={currentDataset.get() ?? "demo"} watching={step === "activity" && !uploading}>
    <HelpProvider page={step}>
    <div className={`shell${asking ? " is-asking" : ""}${uploading ? " is-uploading" : ""}${isUpload ? " is-upload" : ""}`}>
      <header className="rail">
        <Brand />
        <HelpButton />
        <LanguagePicker />
        <Display />
        {!uploading && (
          <nav className="steps" aria-label={t("Steps")}>
            {data && <AskButton open={asking} onOpen={() => setAsking(!asking)} />}
            {steps.map((s) => (
              <a key={s} href={`#${s}`} aria-current={s === step ? "step" : undefined}>
                <Icon name={s} />
                <span>
                  {t(LABELS[s])}
                  {done(s) && <i className="done" role="img" aria-label={t("done")}>✓</i>}
                  <small>{notes[s] || (error ? "" : <span className="bone" />)}</small>
                </span>
              </a>
            ))}
            <a className="agents-link" href="#agents" aria-current={step === "agents" ? "page" : undefined}>
              <Icon name="agents" />
              <span>
                {t("Helpers")}
                <small>{t("Who works for you")}</small>
              </span>
            </a>
            <a className="activity-link" href="#activity" aria-current={step === "activity" ? "page" : undefined}>
              <Icon name="clock" />
              <span>
                {t("Activity")}
                <ActivityNote />
              </span>
            </a>
          </nav>
        )}
        {seller && (
          <div className="seller">
            <div>
              <b>{tr(seller.name)}</b>
              <small>{[tr(seller.city), seller.synthetic ? t("Sample data") : t("Not saved")].filter(Boolean).join(" · ")}</small>
            </div>
            {!uploading && <button className="change-shop" onClick={() => setChoosing(true)}>{t("Change shop")}</button>}
          </div>
        )}
        {!seller && <div className="seller" />}
        {signOut && <button className="link sign-out" onClick={signOut}>{t("Sign out")}</button>}
      </header>

      <main className="main">
        {data && <SavedBanner />}
        {data && step === "analyze" && !uploading && (
          <p className="shop-bar"><Icon name="bag" /><span><b>{tr(data.analysis.seller.name)}</b> <small>{isUpload ? t("Your own numbers") : t("Sample shop")}</small></span><button onClick={() => setChoosing(true)}>{t("Change shop")}</button></p>
        )}
        {step !== "activity" && step !== "agents" && <WorkingStrip />}
        <Follow page={step} can={!uploading && !(asking && innerWidth < 700)} onBack={comeBack} />
        {notice && <p className="badge warn" role="status">{tr(notice)}</p>}
        {error && (
          <div className="badge bad" role="alert">
            {t("Your numbers didn't load.")} {tr(error)} <button className="link" onClick={() => void load()}>{t("Try again")}</button>
          </div>
        )}
        {!data && !error && <ScreenSkeleton />}

        {uploading && <UploadPanel onDone={show} onCancel={() => setUploading(false)} />}

        {/* Every step stays mounted, so a draft or a waiting Gemini answer survives switching screens. */}
        {data && (
          <div hidden={uploading}>
            <div id="step-analyze" hidden={step !== "analyze"}>
              <AnalyzeSection analysis={data.analysis} forecast={data.forecast} ticket={ticket} isUpload={isUpload} shop={shop}>
                {isUpload && <ToldCard info={data.info} />}
              </AnalyzeSection>
            </div>
            <div id="step-plan" hidden={step !== "plan"}>
              <PlanSection active={step === "plan" && !uploading} forecast={data.forecast} isUpload={isUpload} health={data.health} ticket={ticket} onTicket={setTicket} defaultApprover={isUpload ? "" : sample(currentDataset.get()).owner} />
            </div>
            {!isUpload && (
              <div id="step-verify" hidden={step !== "verify"}>
                <VerifySection active={step === "verify" && !uploading} hasPlan={fixState(data.forecast) === "worth_trying"} ticket={ticket} onTicket={setTicket} />
              </div>
            )}

            <div id="step-agents" hidden={step !== "agents"}>
              <AgentsSection active={step === "agents" && !uploading} />
            </div>

            <div id="step-activity" hidden={step !== "activity"}>
              <ActivitySection isUpload={isUpload} />
            </div>

            <footer className="muted small">
              {step !== "activity" && <p className="activity-foot"><a href="#activity">{t("See everything that happened")}</a></p>}
              {tr(data.analysis.seller.note)} {t("MarginLoop calculates every number itself. AI only writes the words.")}
            </footer>
          </div>
        )}
      </main>
      {choosing && <ShopPicker onClose={() => setChoosing(false)} onUpload={upload} onPick={(id) => { setChoosing(false); setAsking(false); show(id); }} />}
      {asking && data && (
        <Chat shop={{ analysis: data.analysis, forecast: data.forecast, ticket, isUpload, naturalVoice: data.health.naturalVoice, offline: data.health.saved !== undefined }} voice={data.health.voice ? "server" : data.health.saved ? "device" : null} page={step} onClose={stopAsking} onUpload={upload} onTicket={setTicket} />
      )}
    </div>
    </HelpProvider>
    </LiveProvider>
  );
}

/** The seller's own answers sit beside the results, so nobody mistakes them for marketplace data. */
function ToldCard({ info }: { info: DatasetInfo }) {
  return (
    <section className="card told">
      <div>
        <h2>{t("What you told us")}</h2>
        <dl>
          {info.told.map((x) => (
            <div key={x.label}>
              <dt>{tr(x.label)}</dt>
              <dd>{tr(x.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div>
        <h2>{t("How your sheets were read")}</h2>
        <ul>
          <li>{t("From {files}.", { files: info.files.join(" + ") })}</li>
          {info.notes.map((n) => <li key={n}>{tr(n)}</li>)}
        </ul>
      </div>
    </section>
  );
}
