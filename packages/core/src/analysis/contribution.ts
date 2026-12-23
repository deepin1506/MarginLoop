// Contribution analysis for a per-order metric.
//
// NOTE: The spec asked to reuse Drilldown's packages/core/src/analysis/contribution.ts. That repo
// was not reachable when this prototype was built (404), so this is a fresh implementation kept at
// the same path with a small, generic API so Drilldown's version can be swapped in later.

export interface ComponentDef<K extends string = string> {
  key: K;
  label: string;
  sign: 1 | -1; // +1 adds to the metric, −1 subtracts (a cost)
}

export interface WaterfallStep<K extends string = string> {
  key: K;
  label: string;
  baseValue: number; // per-order magnitude in the base period
  currentValue: number; // per-order magnitude in the current period
  delta: number; // signed effect on the metric: sign × (current − base)
}

export interface Waterfall<K extends string = string> {
  start: number;
  end: number;
  totalDelta: number;
  steps: WaterfallStep<K>[];
  /** end − start − Σ steps. Must be ~0 when every component shares one denominator per period. */
  residual: number;
}

/**
 * Bridge a per-order metric from base to current.
 * `basePerOrder`/`currentPerOrder` must each be computed with ONE denominator for all components
 * (that period's settled order count). Then metric = Σ sign·component and the bridge is exact.
 */
export function contributionWaterfall<K extends string>(
  defs: readonly ComponentDef<K>[],
  basePerOrder: Record<K, number>,
  currentPerOrder: Record<K, number>,
): Waterfall<K> {
  const metric = (v: Record<K, number>) => defs.reduce((acc, d) => acc + d.sign * v[d.key], 0);
  const start = metric(basePerOrder);
  const end = metric(currentPerOrder);
  const steps = defs.map((d) => ({
    key: d.key,
    label: d.label,
    baseValue: basePerOrder[d.key],
    currentValue: currentPerOrder[d.key],
    delta: d.sign * (currentPerOrder[d.key] - basePerOrder[d.key]),
  }));
  const sumSteps = steps.reduce((a, s) => a + s.delta, 0);
  return { start, end, totalDelta: end - start, steps, residual: end - start - sumSteps };
}

export interface SegmentContribution {
  segment: string;
  baseCount: number;
  currentCount: number;
  baseShare: number; // share of orders in base period
  currentShare: number;
  baseAvg: number | null; // average per order within the segment
  currentAvg: number | null;
  mixEffect: number; // change from the segment's share of orders moving
  rateEffect: number; // change from the per-order value within the segment moving
  total: number; // mixEffect + rateEffect
}

export interface DimensionBreakdown {
  dimension: string;
  baseValue: number; // overall per-order value, base
  currentValue: number;
  delta: number; // currentValue − baseValue (unsigned: magnitude of the component)
  segments: SegmentContribution[];
  residual: number; // delta − Σ segment totals, ~0
}

/**
 * Split the change in a per-order average into segment mix and within-segment rate effects:
 *   Δ = Σ_s (w1_s·a1_s → w2_s·a2_s) = Σ (w2−w1)·a1  [mix]  +  Σ w2·(a2−a1)  [rate]
 * A segment that exists in only one period is attributed entirely to mix.
 */
export function decomposeByDimension<T>(
  dimension: string,
  base: T[],
  current: T[],
  value: (row: T) => number,
  segmentOf: (row: T) => string,
): DimensionBreakdown {
  const agg = (rows: T[]) => {
    const m = new Map<string, { n: number; sum: number }>();
    for (const r of rows) {
      const s = segmentOf(r);
      const e = m.get(s) ?? { n: 0, sum: 0 };
      e.n += 1;
      e.sum += value(r);
      m.set(s, e);
    }
    return m;
  };
  const b = agg(base);
  const c = agg(current);
  const nb = base.length;
  const nc = current.length;
  const segs = [...new Set([...b.keys(), ...c.keys()])].sort();

  const segments: SegmentContribution[] = segs.map((segment) => {
    const be = b.get(segment);
    const ce = c.get(segment);
    const w1 = be && nb ? be.n / nb : 0;
    const w2 = ce && nc ? ce.n / nc : 0;
    const a1 = be ? be.sum / be.n : null;
    const a2 = ce ? ce.sum / ce.n : null;
    let mixEffect: number;
    let rateEffect: number;
    if (a1 !== null && a2 !== null) {
      mixEffect = (w2 - w1) * a1;
      rateEffect = w2 * (a2 - a1);
    } else {
      mixEffect = w2 * (a2 ?? 0) - w1 * (a1 ?? 0);
      rateEffect = 0;
    }
    return {
      segment,
      baseCount: be?.n ?? 0,
      currentCount: ce?.n ?? 0,
      baseShare: w1,
      currentShare: w2,
      baseAvg: a1,
      currentAvg: a2,
      mixEffect,
      rateEffect,
      total: mixEffect + rateEffect,
    };
  });

  const avg = (rows: T[]) => (rows.length ? rows.reduce((a, r) => a + value(r), 0) / rows.length : 0);
  const baseValue = avg(base);
  const currentValue = avg(current);
  const delta = currentValue - baseValue;
  return {
    dimension,
    baseValue,
    currentValue,
    delta,
    segments,
    residual: delta - segments.reduce((a, s) => a + s.total, 0),
  };
}
