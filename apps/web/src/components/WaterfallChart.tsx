// Profit-per-order bridge in INR. Spec asked to adapt Drilldown's WaterfallChart.tsx; that repo was not
// reachable, so this is a fresh SVG implementation with the same role: start total → signed steps → end total.
// Polarity encoding: blue raises profit, red lowers it, neutral ink for totals. Sign is also carried
// by bar direction and the +/− label, so color is never the only cue.

import { useEffect, useMemo, useRef, useState } from "react";
import { inr, inrSigned } from "../format";
import { t, tr, useLang } from "../i18n";
import type { Waterfall } from "../types";
import { DataTable } from "./ui";

const SHORT: Record<string, string> = {
  listValue: "List value",
  discount: "Discounts",
  commission: "Commission",
  fixedFee: "Fixed fee",
  shipping: "Shipping",
  packaging: "Packaging",
  cogs: "Goods cost",
  returns: "Returns",
};

interface Bar {
  key: string;
  label: string;
  kind: "total" | "up" | "down" | "flat";
  from: number;
  to: number;
  value: number;
  baseValue?: number;
  currentValue?: number;
}

interface Props {
  waterfall: Waterfall;
  startLabel: string;
  endLabel: string;
  selected?: string;
  onSelect?: (key: string) => void;
}

const H = 330;
const M = { top: 28, right: 8, bottom: 34, left: 52 };
/** Below this width the column labels would collide, so the bars lie on their side, one per row. */
const MIN_COLUMNS = 700;

/** The chart's width in pixels. It draws at that size, so its text never shrinks. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(860);
  useEffect(() => {
    const el = ref.current!;
    const measure = () => el.clientWidth > 0 && setWidth(el.clientWidth); // 0 while its screen is hidden
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

function niceStep(range: number): number {
  const raw = range / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
}

/** Rect with a 4px radius on the data end only (the end away from where the bar starts). */
function barPath(x: number, y0: number, y1: number, w: number, r = 4): string {
  const top = Math.min(y0, y1);
  const h = Math.abs(y1 - y0);
  if (h < 0.5) return `M${x},${top}h${w}`;
  const rr = Math.min(r, h / 2, w / 2);
  const dataEndIsTop = y1 <= y0;
  if (dataEndIsTop) {
    return `M${x},${top + h}V${top + rr}Q${x},${top} ${x + rr},${top}H${x + w - rr}Q${x + w},${top} ${x + w},${top + rr}V${top + h}Z`;
  }
  return `M${x},${top}V${top + h - rr}Q${x},${top + h} ${x + rr},${top + h}H${x + w - rr}Q${x + w},${top + h} ${x + w},${top + h - rr}V${top}Z`;
}

export function WaterfallChart({ waterfall, startLabel, endLabel, selected, onSelect }: Props) {
  const [ref, W] = useWidth();
  const lang = useLang();
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  const bars = useMemo<Bar[]>(() => {
    const out: Bar[] = [{ key: "start", label: startLabel, kind: "total", from: 0, to: waterfall.start, value: waterfall.start }];
    let run = waterfall.start;
    for (const s of waterfall.steps) {
      const next = run + s.delta;
      out.push({
        key: s.key,
        label: t(SHORT[s.key] ?? s.label),
        kind: Math.abs(s.delta) < 0.005 ? "flat" : s.delta > 0 ? "up" : "down",
        from: run,
        to: next,
        value: s.delta,
        baseValue: s.baseValue,
        currentValue: s.currentValue,
      });
      run = next;
    }
    out.push({ key: "end", label: endLabel, kind: "total", from: 0, to: waterfall.end, value: waterfall.end });
    return out;
  }, [waterfall, startLabel, endLabel, lang]);

  const maxV = Math.max(...bars.map((b) => Math.max(b.from, b.to)));
  const minV = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to)));
  const step = niceStep(maxV - minV);
  const yMax = Math.ceil((maxV * 1.08) / step) * step;
  const yMin = Math.floor(minV / step) * step;
  const ih = H - M.top - M.bottom;
  const iw = W - M.left - M.right;
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin)) * ih;
  const band = iw / bars.length;
  const bw = Math.min(48, band * 0.62);
  const ticks: number[] = [];
  for (let t = yMin; t <= yMax + 1e-9; t += step) ticks.push(t);

  const wide = W >= MIN_COLUMNS;
  const at = (v: number) => ((v - minV) / (maxV - minV)) * 100;

  const hb = hover !== null ? bars[hover] : null;

  return (
    <div className="viz-root waterfall" ref={ref}>
      {wide ? <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Profit per order, from {from} to {to}", { from: inr(waterfall.start), to: inr(waterfall.end) })}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} className={v === 0 ? "axis-base" : "grid"} />
            <text x={M.left - 8} y={y(v)} className="tick" textAnchor="end" dominantBaseline="middle">
              {inr(v, true)}
            </text>
          </g>
        ))}

        {bars.map((b, i) => {
          const x = M.left + i * band + (band - bw) / 2;
          const next = bars[i + 1];
          const isSel = selected === b.key;
          const clickable = b.kind !== "total" && !!onSelect;
          const labelY = b.kind === "down" ? y(Math.min(b.from, b.to)) + 14 : y(Math.max(b.from, b.to)) - 7;
          const showLabel = b.kind === "total" || Math.abs(b.value) >= 1;
          return (
            <g
              key={b.key}
              className={`bar bar-${b.kind}${isSel ? " is-selected" : ""}${clickable ? " is-clickable" : ""}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onClick={() => clickable && onSelect!(b.key)}
              tabIndex={clickable ? 0 : -1}
              onKeyDown={(e) => clickable && (e.key === "Enter" || e.key === " ") && onSelect!(b.key)}
              role={clickable ? "button" : undefined}
              aria-label={`${b.label}: ${b.kind === "total" ? inr(b.value) : inrSigned(b.value)}`}
            >
              {/* Hit target larger than the mark. */}
              <rect x={M.left + i * band} y={M.top} width={band} height={ih} className="hit" />
              {b.kind === "flat" ? (
                <line x1={x} x2={x + bw} y1={y(b.to)} y2={y(b.to)} className="flat-mark" />
              ) : (
                <path d={barPath(x, y(b.from), y(b.to), bw)} className="mark" />
              )}
              {next && (
                <line x1={x + bw} x2={x + band} y1={y(b.to)} y2={y(b.to)} className="connector" />
              )}
              {showLabel && (
                <text x={x + bw / 2} y={labelY} textAnchor="middle" className={`value-label${b.kind === "total" ? " total" : ""}`}>
                  {b.kind === "total" ? inr(b.value) : inrSigned(b.value)}
                </text>
              )}
              <text x={x + bw / 2} y={H - M.bottom + 18} textAnchor="middle" className={`x-label${isSel ? " is-selected" : ""}`}>
                {b.label}
              </text>
            </g>
          );
        })}
      </svg> : (
        <ul className="bars">
          {bars.map((b) => {
            const row = (
              <>
                <span className="bar-label">{b.label}</span>
                <span className="track" aria-hidden>
                  <i style={{ left: `${at(Math.min(b.from, b.to))}%`, width: `${Math.abs(at(b.to) - at(b.from))}%` }} />
                </span>
                <span className="bar-value">{b.kind === "total" ? inr(b.value) : inrSigned(b.value)}</span>
              </>
            );
            return (
              <li key={b.key} className={`bar-${b.kind}`}>
                {b.kind !== "total" && onSelect ? (
                  <button onClick={() => onSelect(b.key)} aria-pressed={selected === b.key}>{row}</button>
                ) : (
                  <div>{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {wide && hb && (
        <div className="tooltip" style={{ left: Math.min(Math.max(M.left + (hover! + 0.5) * band, 150), W - 150) }}>
          <strong>{hb.label}</strong>
          {hb.kind === "total" ? (
            <div>{t("Profit per order")}: {inr(hb.value)}</div>
          ) : (
            <>
              <div>
                {startLabel}: {inr(hb.baseValue!)} → {endLabel}: {inr(hb.currentValue!)}
              </div>
              <div>
                {t("Effect on profit")}: <b>{inrSigned(hb.value)}</b>
              </div>
              {onSelect && <div className="muted">{t("Click to see source orders")}</div>}
            </>
          )}
        </div>
      )}

      <div className="chart-foot">
        <span className="legend">
          <i className="sw sw-up" /> {t("raises profit")} <i className="sw sw-down" /> {t("lowers profit")} <i className="sw sw-total" /> {t("Profit per order")}
        </span>
        <span className={Math.abs(waterfall.residual) < 1e-6 ? "ok" : "bad"}>
          {t("The steps add up to {sum}. The change is {change}.", { sum: inrSigned(waterfall.totalDelta - waterfall.residual), change: inrSigned(waterfall.totalDelta) })}
        </span>
        <button className="link" onClick={() => setShowTable((s) => !s)}>
          {showTable ? t("Hide table") : t("Show as table")}
        </button>
      </div>

      {showTable && (
        <DataTable
          label={t("Profit per order, part by part")}
          rows={waterfall.steps}
          rowKey={(s) => s.key}
          columns={[
            { head: t("Part"), cell: (s) => tr(s.label) },
            { head: startLabel, num: true, cell: (s) => inr(s.baseValue) },
            { head: endLabel, num: true, cell: (s) => inr(s.currentValue) },
            { head: t("Effect on profit"), num: true, cell: (s) => inrSigned(s.delta) },
          ]}
          total={[t("Profit per order"), inr(waterfall.start), inr(waterfall.end), inrSigned(waterfall.totalDelta)]}
        />
      )}
    </div>
  );
}
