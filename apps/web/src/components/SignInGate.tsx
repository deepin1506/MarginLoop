import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, forgetVisit, messageOf, SIGNED_OUT_EVENT } from "../api";
import { t, tr } from "../i18n";
import { LanguagePicker } from "./language";
import { BusyButton, Spinner, useSlow, WAKING } from "./loading";
import { useToast } from "./toast";
import { Brand } from "./ui";

/** Signs the visitor out. Null when the server has no passcode. */
const SignOutContext = createContext<(() => void) | null>(null);
export const useSignOut = () => useContext(SignOutContext);

interface Session {
  required: boolean;
  signedIn: boolean;
  /** Anyone may try the sample shops, without the passcode. */
  demo?: boolean;
}

/** Shows the app once the visitor is signed in. When the server has no passcode, it shows it straight away. */
export function SignInGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState<"passcode" | "demo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const slow = useSlow(4_000);
  const toast = useToast();

  const load = useCallback(() => {
    setError(null);
    api.get<Session>("/api/session").then(setSession, (e) => setError(messageOf(e)));
  }, []);
  useEffect(load, [load]);

  // If the first try failed because the connection was down, try again when it's back.
  const stuck = !session && error !== null;
  useEffect(() => {
    if (!stuck) return;
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, [stuck, load]);

  useEffect(() => {
    const onSignedOut = () => {
      setSession((s) => ({ ...s, required: true, signedIn: false }));
      setError("Your session ended. Sign in again to carry on.");
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy("passcode");
    setError(null);
    try {
      setSession(await api.post<Session>("/api/session", { passcode }));
      setPasscode("");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  /** One press, no passcode. The visitor gets a fresh copy of the sample shops, so nothing old may show. */
  const tryDemo = async () => {
    setBusy("demo");
    setError(null);
    try {
      const next = await api.post<Session>("/api/session/demo");
      forgetVisit();
      history.replaceState(null, "", location.pathname);
      setSession(next);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    try {
      setSession(await api.post<Session>("/api/session/sign-out"));
      setError(null);
    } catch (err) {
      toast.show({ id: "sign-out", tone: "bad", text: tr(`You're still signed in. ${messageOf(err)}`) });
    }
  };

  if (!session) {
    return (
      <main className="sign-in">
        {error ? (
          <>
            <p className="badge bad" role="alert">{tr(error)}</p>
            <button onClick={load}>{t("Try again")}</button>
          </>
        ) : (
          <>
            <Brand />
            <p className="muted waking" role="status"><Spinner /> {slow ? t(WAKING) : t("Loading…")}</p>
          </>
        )}
      </main>
    );
  }

  if (!session.signedIn) {
    return (
      <main className="sign-in">
        <form className="card" onSubmit={submit}>
          <div className="sign-in-top"><Brand /><LanguagePicker /></div>
          <h1>{t("See why your profit per order fell, and whether your fix worked.")}</h1>
          {session.demo && (
            <>
              <BusyButton type="button" className="primary" busy={busy === "demo"} busyLabel={t("Opening the demo…")} disabled={busy !== null} onClick={tryDemo}>{t("Try the demo")}</BusyButton>
              <p className="muted small">{t("No passcode needed. You get your own copy of the sample shops, so press anything you like.")}</p>
              <p className="sign-in-or" aria-hidden="true"><span>{t("or")}</span></p>
            </>
          )}
          <label htmlFor="passcode">{t("Passcode")}</label>
          <input id="passcode" type="password" autoComplete="current-password" autoFocus={!session.demo} required value={passcode} onChange={(e) => setPasscode(e.target.value)} />
          {error && <p className="badge bad" role="alert">{tr(error)}</p>}
          <BusyButton className={session.demo ? "" : "primary"} busy={busy === "passcode"} busyLabel={t("Signing in…")} disabled={!passcode.trim() || busy !== null}>{t("Sign in")}</BusyButton>
        </form>
      </main>
    );
  }

  return (
    <SignOutContext value={session.required ? signOut : null}>
      {children}
    </SignOutContext>
  );
}
