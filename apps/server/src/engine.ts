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

  /** "Load a later synthetic settlement": reads the trial files only when verification is requested. */
  verify(): TrialVerification {
    if (!this.verification) {
      const withTrial = loadDataset(this.read, { includeTrial: true });
      this.verification = verifyTrial(withTrial, withTrial.trial!, this.forecast);
    }
    return this.verification;
  }
}
