import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyzeMargin,
  forecastBoxChange,
  loadDataset,
  verifyTrial,
  type BoxForecast,
  type Dataset,
  type MarginAnalysis,
  type PeriodSummary,
  type TrialVerification,
} from "@marginloop/core";

/** Loads the fixtures once and caches every computed result. All math lives in @marginloop/core. */
export class Engine {
  readonly ds: Dataset;
  readonly analysis: MarginAnalysis;
  readonly base: PeriodSummary;
  readonly cur: PeriodSummary;
  readonly forecast: BoxForecast;
  private trialDs?: Dataset;
  private verification?: TrialVerification;

  constructor(private fixturesDir: string) {
    this.ds = loadDataset(this.read);
    const r = analyzeMargin(this.ds);
    this.analysis = r.analysis;
    this.base = r.base;
    this.cur = r.cur;
    this.forecast = forecastBoxChange(this.ds, this.cur);
  }

  private read = (f: string) => readFileSync(join(this.fixturesDir, f), "utf8");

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
}
