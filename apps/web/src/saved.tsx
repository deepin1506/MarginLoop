// In the demo without internet, what the AI helpers say was saved earlier (apps/server/src/demo.ts). This marks it everywhere it shows.

import { shortDate } from "./format";
import { currentDataset } from "./api";
import { t } from "./i18n";
import type { Health } from "./types";

type Saved = NonNullable<Health["saved"]>;
let saved: Saved | undefined;
/** Set from the server's answer about what this copy is. */
export const setSaved = (s: Saved | undefined) => void (saved = s);
export const isSavedDemo = () => saved !== undefined;

/** Beside every saved answer. Nothing at all in the usual app. */
export function SavedMark({ of }: { of: keyof Saved }) {
  return saved ? <span className="saved-mark">{t("Saved answer from {date}", { date: shortDate(saved[of]) })}</span> : null;
}

export function SavedBanner() {
  return saved ? (
    <p className="saved-banner" role="note">
      <b>{t("Demo without internet.")}</b> {currentDataset.get() === null
        ? t("MarginLoop calculates the numbers now. What the AI helpers say was saved earlier, and is marked. Nothing is sent to anyone.")
        : t("MarginLoop calculates the numbers now. The AI helpers' saved answers are only for the first sample shop, so here it works without them.")}
    </p>
  ) : null;
}
