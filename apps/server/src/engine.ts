import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyzeMargin,
  checkOrders,
  compareGroups,
  forecastBoxChange,
  loadDataset,
  verifyTrial,
  type BoxForecast,
  type Dataset,
  type GroupComparison,
  type MarginAnalysis,
  type OrderChecks,
  type PeriodSummary,
  type TrialVerification,
} from "@marginloop/core";

export type ReadFile = (name: string) => string;

/** Reads files from a folder, such as fixtures/. */
export const readFrom = (dir: string): ReadFile => (f) => readFileSync(join(dir, f), "utf8");

/** Loads one seller's data once and caches every computed result. All math lives in @marginloop/core. */
export class Engine {
  readonly ds: Dataset;
  readonly analysis: MarginAnalysis;
  readonly base: PeriodSummary;
  readonly cur: PeriodSummary;
  readonly forecast: BoxForecast;
  readonly checks: OrderChecks;
  private trialDs?: Dataset;
  private verification?: TrialVerification;
  private groups?: GroupComparison;

  readonly read: ReadFile;

  /** Takes a folder, or a function that returns a file's text by name (used for uploads). */
  constructor(source: string | ReadFile) {
    this.read = typeof source === "string" ? readFrom(source) : source;
    this.ds = loadDataset(this.read);
    const r = analyzeMargin(this.ds);
    this.analysis = r.analysis;
    this.base = r.base;
    this.cur = r.cur;
    this.forecast = forecastBoxChange(this.ds, this.cur);
    this.checks = checkOrders(this.ds, this.base, this.cur);
  }

  get trialKey(): string {
    const { seller, sku, trialConfig: t } = this.ds;
    return `${seller.sellerId}:${sku.sku}:${t.fromBox}->${t.toBox}:${t.startDate}`;
  }

  /** "Load a later synthetic settlement": reads the trial files only when they are first needed. */
  trialData(): Dataset {
    return (this.trialDs ??= loadDataset(this.read, { includeTrial: true }));
  }

  verify(): TrialVerification {
    const ds = this.trialData();
    return (this.verification ??= verifyTrial(ds, ds.trial!, this.forecast));
  }

  /** The trial against orders kept in the old box on the same dates. Undefined when no orders were kept back. */
  compare(): GroupComparison | undefined {
    const ds = this.trialData();
    if (!ds.control) return undefined;
    return (this.groups ??= compareGroups(ds, ds.trial!, ds.control, this.forecast, this.verify()));
  }
}
