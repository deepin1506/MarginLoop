import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, SIGNED_OUT_EVENT } from "../api";
import { Brand } from "./ui";

/** Signs the visitor out. Null when the server has no passcode. */
const SignOutContext = createContext<(() => void) | null>(null);
export const useSignOut = () => useContext(SignOutContext);

interface Session {
  required: boolean;
  signedIn: boolean;
}

/** Shows the app once the visitor is signed in. When the server has no passcode, it shows it straight away. */
export function SignInGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.get<Session>("/api/session").then(setSession, () => setError("Can't reach MarginLoop. Check your connection and try again."));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    const onSignedOut = () => {
      setSession({ required: true, signedIn: false });
      setError("Your session ended. Sign in again.");
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSession(await api.post<Session>("/api/session", { passcode }));
      setPasscode("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      setSession(await api.post<Session>("/api/session/sign-out"));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!session) {
    return (
      <main className="sign-in">
        {error ? (
          <>
            <p className="badge bad" role="alert">{error}</p>
            <button onClick={load}>Try again</button>
          </>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
    );
  }

  if (!session.signedIn) {
    return (
      <main className="sign-in">
        <form className="card" onSubmit={submit}>
          <Brand />
          <h1>See why your profit per order fell, and whether your fix worked.</h1>
          <label htmlFor="passcode">Passcode</label>
          <input id="passcode" type="password" autoComplete="current-password" autoFocus required value={passcode} onChange={(e) => setPasscode(e.target.value)} />
          {error && <p className="badge bad" role="alert">{error}</p>}
          <button className="primary" disabled={busy || !passcode.trim()}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      </main>
    );
  }

  return (
    <SignOutContext value={session.required ? signOut : null}>
      {error && <p className="badge bad" role="alert">{error}</p>}
      {children}
    </SignOutContext>
  );
}
