// Short messages at the bottom of the screen, for things that finish or fail while the seller is doing something else.

import { t } from "../i18n";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export interface ToastOptions {
  /** A new message with the same ID replaces the old one. */
  id?: string;
  tone?: "ok" | "info" | "warn" | "bad";
  text: string;
  action?: { label: string; run: () => void };
  /** Stays until dismissed. Always true for failures, so nobody misses one. */
  stay?: boolean;
}
type Toast = ToastOptions & { id: string };

interface Toaster {
  show: (t: ToastOptions) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<Toaster>({ show: () => {}, dismiss: () => {} });
export const useToast = () => useContext(ToastContext);

const MARK = { ok: "✓", info: "i", warn: "!", bad: "!" } as const;
const MAX_SHOWN = 3;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const dismiss = useCallback((id: string) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const show = useCallback((t: ToastOptions) => {
    const id = t.id ?? `toast-${next.current++}`;
    setToasts((all) => [...all.filter((x) => x.id !== id), { ...t, id }].slice(-MAX_SHOWN));
  }, []);
  const toaster = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  // Losing the connection matters on every screen, so it's handled here once.
  useEffect(() => {
    const lost = () => show({ id: "connection", tone: "warn", stay: true, text: t("You're offline. What's on screen stays here.") });
    const back = () => show({ id: "connection", tone: "ok", text: t("You're back online.") });
    if (!navigator.onLine) lost();
    window.addEventListener("offline", lost);
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("offline", lost);
      window.removeEventListener("online", back);
    };
  }, [show]);

  return (
    <ToastContext value={toaster}>
      {children}
      <div className="toasts" role="region" aria-label={t("Messages")} aria-live="polite">
        {toasts.map((t) => <ToastCard key={t.id} toast={t} onClose={() => dismiss(t.id)} />)}
      </div>
    </ToastContext>
  );
}

function ToastCard({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const { tone = "info", text, action } = toast;
  const stay = toast.stay || tone === "bad";
  const [held, setHeld] = useState(false); // while pointed at or focused
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (stay || held) return;
    const timer = setTimeout(() => close.current(), action ? 12_000 : 5_000);
    return () => clearTimeout(timer);
  }, [toast, stay, held, action]);

  return (
    <div className={`toast ${tone}`} role={tone === "bad" ? "alert" : undefined} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <span className="toast-mark" aria-hidden>{MARK[tone]}</span>
      <p>{text}</p>
      {action && (
        <button
          className="link"
          onClick={() => {
            onClose();
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
      <button className="toast-close" aria-label={t("Close")} onClick={onClose}>✕</button>
    </div>
  );
}
