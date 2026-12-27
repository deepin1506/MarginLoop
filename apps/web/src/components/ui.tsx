// Small pieces shared by every screen.

import type { ReactNode } from "react";
import { inrSigned } from "../format";
import { t } from "../i18n";

/** A step's title. Focus moves here when the step opens, so screen readers announce it. */
export function PageHead({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <header className="page-head">
      <h1 tabIndex={-1}>{title}</h1>
      {children && <p>{children}</p>}
      {action}
    </header>
  );
}

export function Stat(p: { label: string; value: ReactNode; sub: ReactNode; lead?: boolean }) {
  return (
    <div className={`stat${p.lead ? " lead" : ""}`}>
      <div className="stat-label">{p.label}</div>
      <div className="stat-value">{p.value}</div>
      <div className="stat-sub">{p.sub}</div>
    </div>
  );
}

export interface Column<T> {
  head: string;
  num?: boolean;
  cell: (row: T) => ReactNode;
  className?: (row: T) => string;
}

interface TableProps<T> {
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  rowClass?: (row: T) => string;
  /** One cell per column. Null leaves the cell empty. */
  total?: ReactNode[];
}

/**
 * A table on wide screens. On phones each row becomes a small block with its own labels (see styles.css),
 * so nothing has to scroll sideways. The roles keep it a table for screen readers either way.
 */
export function DataTable<T>({ label, columns, rows, rowKey, rowClass, total }: TableProps<T>) {
  const cls = (c: Column<T>, extra = "") => `${c.num ? "num" : ""} ${extra}`.trim() || undefined;
  return (
    <table className="data" role="table" aria-label={label}>
      <thead role="rowgroup">
        <tr role="row">{columns.map((c, i) => <th key={i} role="columnheader" scope="col" className={cls(c)}>{c.head}</th>)}</tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((r) => (
          <tr key={rowKey(r)} role="row" className={rowClass?.(r)}>
            {columns.map((c, i) => <td key={i} role="cell" data-label={c.head} className={cls(c, c.className?.(r))}>{c.cell(r)}</td>)}
          </tr>
        ))}
        {total && (
          <tr role="row" className="total-row">
            {columns.map((c, i) => (
              <td key={i} role="cell" data-label={c.head} className={cls(c, total[i] == null ? "blank" : "")}>{total[i]}</td>
            ))}
          </tr>
        )}
      </tbody>
    </table>
  );
}

const PATHS = {
  analyze: "M4 19h16M6.5 15.5v-9M11.5 15.5V9M16.5 15.5v-3.5",
  plan: "M7 3.5h7.5L18.5 7.5v13h-13v-17H7ZM9 11h6M9 15h4",
  verify: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM8.4 12.2l2.5 2.5 4.8-5.2",
  agents: "M6 7.5a2.5 2.5 0 1 0 0 .1M18 5.5a2.5 2.5 0 1 0 0 .1M14.5 18.5a2.5 2.5 0 1 0 0 .1M8.3 8.6l2.6 7.6M8.4 7l4.7-1M16.6 7.9l-3.4 8.3",
  box: "M12 3.5 4.5 7.6v8.8L12 20.5l7.5-4.1V7.6L12 3.5ZM4.7 7.8 12 11.8l7.3-4M12 11.8v8.5",
  tag: "M4 4h7.5l8.5 8.5-7.5 7.5L4 11.5V4ZM8.2 8.2v.01",
  back: "M8 5 4 9l4 4M4 9h10.5a5 5 0 0 1 0 10H9",
  truck: "M3 6h11v10.5H3V6ZM14 10h3.8l3.2 3.2v3.3h-7V10ZM5.5 18a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0M15.5 18a1.8 1.8 0 1 0 3.6 0 1.8 1.8 0 1 0-3.6 0",
  percent: "M6.5 17.5l11-11M7.5 9.7a2.1 2.1 0 1 0 0-4.2 2.1 2.1 0 0 0 0 4.2ZM16.5 18.5a2.1 2.1 0 1 0 0-4.2 2.1 2.1 0 0 0 0 4.2Z",
  receipt: "M6 3.5h12v17l-3-2-3 2-3-2-3 2v-17ZM9 8.5h6M9 12.5h6",
  bag: "M5 8.5h14l-1.2 12H6.2L5 8.5ZM9 8.5a3 3 0 0 1 6 0",
  rupee: "M7 4.5h10M7 8.5h10M7 4.5h3.5c5 0 5 8 0 8H7l7.5 7.5",
  help: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM9.7 9.6a2.3 2.3 0 1 1 3.5 2c-.8.5-1.2 1-1.2 2M12 16.6v.01",
  bulb: "M9 17.5h6M10 20.5h4M8.6 14.5a5.8 5.8 0 1 1 6.8 0c-.5.4-.7.9-.7 1.5v1.5H9.3V16c0-.6-.2-1.1-.7-1.5Z",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM12 7.5V12l3 2",
  person: "M12 4a3.8 3.8 0 1 0 0 7.6A3.8 3.8 0 0 0 12 4ZM4.8 20c.6-4 3.4-6 7.2-6s6.600 2 7.2 6",
  mic: "M12 3.5a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0v-5a3 3 0 0 0-3-3ZM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6",
  speaker: "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11",
  stop: "M7 7h10v10H7V7Z",
  send: "M4 12h15M13 6l6 6-6 6",
  alert: "M12 4 3 19.5h18L12 4ZM12 10v4.5M12 17v.01",
} as const;
export type IconName = keyof typeof PATHS;
export type StepId = "analyze" | "plan" | "verify";
export type PageId = StepId | "agents" | "activity";

/** Always beside words, never instead of them. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

const JOURNEY = ["Problem", "Fix", "Your OK", "Result"];

/** Where the seller is, from 1 to 4. An uploaded sheet has no result to check yet. */
export function Progress({ at, done, steps = 4 }: { at: number; done: number; steps?: number }) {
  return (
    <ol className="progress" aria-label={t("Your progress")}>
      {JOURNEY.slice(0, steps).map((label, i) => {
        const n = i + 1;
        const isDone = n <= done && n !== at;
        return (
          <li key={label} className={n === at ? "here" : isDone ? "done" : ""} aria-current={n === at ? "step" : undefined}>
            <span className="dot" aria-hidden>{isDone ? "✓" : n}</span>
            <span>{t(label)}{isDone && <span className="sr-only"> ({t("done")})</span>}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** One amount per line, with a bar, so the biggest one is seen before it's read. */
export function AmountList({ rows }: { rows: { key: string; icon: IconName; label: ReactNode; amount: number; good: boolean }[] }) {
  const max = Math.max(...rows.map((r) => Math.abs(r.amount)), 0.01);
  return (
    <ul className="amounts">
      {rows.map((r) => (
        <li key={r.key} className={r.good ? "good" : "bad"}>
          <Icon name={r.icon} />
          <span className="amount-label">{r.label}</span>
          <b className={r.good ? "pos" : "neg"}>{inrSigned(r.amount)}</b>
          <span className="amount-bar" aria-hidden><i style={{ width: `${(Math.abs(r.amount) / max) * 100}%` }} /></span>
        </li>
      ))}
    </ul>
  );
}

/** Stays in view at the bottom, so the next thing to do never has to be looked for. */
export function NextBar({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <div className="next-bar" role="group" aria-label={t("Do this next")}>
      <p><small>{t("Do this next")}</small>{text}</p>
      <div className="next-buttons">{children}</div>
    </div>
  );
}

/** Tables and charts for whoever wants them. Built only once opened. */
export function More({ open, onOpen, hint, children }: { open: boolean; onOpen: (open: boolean) => void; hint: string; children: ReactNode }) {
  return (
    <section className="more">
      <button className="more-toggle" aria-expanded={open} onClick={() => onOpen(!open)}>
        <span><b>{open ? t("Hide details") : t("Show details")}</b><small>{hint}</small></span>
        <span className="chevron" aria-hidden />
      </button>
      {open && <div className="more-body">{children}</div>}
    </section>
  );
}

export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M18.6 7.6A8 8 0 1 0 20 12" className="loop" />
        <path d="M19.6 2.8v5.4h-5.4" className="tip" />
      </svg>
      <b>MarginLoop</b>
    </span>
  );
}
