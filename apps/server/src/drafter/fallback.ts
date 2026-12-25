import { LlmError, type LlmErrorKind } from "../llm/errors";
import type { Drafter, DraftOptions, DraftResult, EvidencePack } from "./types";

const NOTICE: Partial<Record<LlmErrorKind, string>> = {
  busy: "Gemini is busy, so this draft uses the offline template.",
  quota: "Gemini's usage limit was reached, so this draft uses the offline template.",
  timeout: "Gemini took too long, so this draft uses the offline template.",
};

/**
 * Uses the backup drafter when Gemini is temporarily unavailable, and says so on the draft.
 * A wrong key or model name still fails: hiding that behind a draft that looks fine would leave it broken.
 */
export class FallbackDrafter implements Drafter {
  readonly kind: Drafter["kind"];
  readonly model: string;

  constructor(
    private readonly main: Drafter,
    private readonly backup: Drafter,
  ) {
    this.kind = main.kind;
    this.model = main.model;
  }

  async draft(evidence: EvidencePack, feedback?: string[], opts?: DraftOptions): Promise<DraftResult> {
    try {
      return await this.main.draft(evidence, feedback, opts);
    } catch (err) {
      if (!(err instanceof LlmError) || !err.temporary) throw err;
      return { ...(await this.backup.draft(evidence, feedback, opts)), notice: NOTICE[err.kind] };
    }
  }
}
