// Small pieces shared by every screen.

import type { ReactNode } from "react";

/** A step's title. Focus moves here when the step opens, so screen readers announce it. */
export function PageHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="page-head">
      <h1 tabIndex={-1}>{title}</h1>
      <p>{children}</p>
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
  forecast: "M12 3.5 4.5 7.6v8.8L12 20.5l7.5-4.1V7.6L12 3.5ZM4.7 7.8 12 11.8l7.3-4M12 11.8v8.5",
  ticket: "M7 3.5h7.5L18.5 7.5v13h-13v-17H7ZM9 11h6M9 15h4",
  verify: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17ZM8.4 12.2l2.5 2.5 4.8-5.2",
  agents: "M6 7.5a2.5 2.5 0 1 0 0 .1M18 5.5a2.5 2.5 0 1 0 0 .1M14.5 18.5a2.5 2.5 0 1 0 0 .1M8.3 8.6l2.6 7.6M8.4 7l4.7-1M16.6 7.9l-3.4 8.3",
} as const;
export type PageId = keyof typeof PATHS;
export type StepId = Exclude<PageId, "agents">;

export function StepIcon({ id }: { id: PageId }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden>
      <path d={PATHS[id]} />
    </svg>
  );
}

export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M18.6 7.6A8 8 0 1 0 20 12" className="loop" />
        <path d="M19.6 2.8v5.4h-5.4" className="tip" />
      </svg>
      MarginLoop
    </span>
  );
}
