// What the seller sees while something loads, or when a screen breaks.

import { t } from "../i18n";
import { Component, useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

export const Spinner = () => <span className="spinner" aria-hidden />;

interface BusyButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  busy: boolean;
  /** Replaces the label while busy, such as "Signing in…". */
  busyLabel: string;
}

export function BusyButton({ busy, busyLabel, disabled, children, ...rest }: BusyButtonProps) {
  return (
    <button {...rest} disabled={busy || disabled} aria-busy={busy || undefined}>
      {busy ? <><Spinner /> {busyLabel}</> : children}
    </button>
  );
}

/** True once `ms` have passed, for saying why something is slow. */
export function useSlow(ms: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return slow;
}
export const WAKING = "Waking MarginLoop up. The first visit after a quiet spell takes a few seconds.";

const Bone = ({ w, h = 14 }: { w: string; h?: number }) => <span className="bone" style={{ width: w, height: h }} />;

export function RowBones({ rows }: { rows: number }) {
  return (
    <div className="row-bones" aria-hidden>
      {Array.from({ length: rows }, (_, i) => <Bone key={i} w="100%" h={18} />)}
    </div>
  );
}

/** The outline of a screen, in roughly the shape the real one takes. */
export function ScreenSkeleton() {
  const slow = useSlow(4_000);
  return (
    <div className="skeleton">
      <p className={slow ? "muted" : "sr-only"} role="status">{slow ? t(WAKING) : t("Loading your numbers…")}</p>
      <div aria-hidden>
        <div className="page-head"><Bone w="min(420px, 80%)" h={30} /><Bone w="min(560px, 95%)" /></div>
        <div className="card">
          <Bone w="90%" h={18} />
          <div className="stats">
            <div className="stat lead"><Bone w="110px" /><Bone w="170px" h={44} /></div>
            {[0, 1, 2].map((i) => <div className="stat" key={i}><Bone w="80px" /><Bone w="100px" h={24} /></div>)}
          </div>
        </div>
        <div className="card">
          <Bone w="220px" h={20} />
          <div className="chart-bones">{[88, 62, 40, 40, 52, 46, 34].map((h, i) => <span className="bone" key={i} style={{ height: `${h}%` }} />)}</div>
        </div>
      </div>
    </div>
  );
}

/** Catches a screen that breaks, so the seller gets a way out instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="sign-in">
        <div className="card broken" role="alert">
          <h1>{t("This screen stopped working.")}</h1>
          <p>{t("Your tickets are safe. Reload to carry on.")}</p>
          <button className="primary" onClick={() => location.reload()}>{t("Reload")}</button>
        </div>
      </main>
    );
  }
}
