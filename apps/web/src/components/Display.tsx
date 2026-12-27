// "Aa": the text size, light or dark, and the colour of the app. The choices stay on this device.

import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { COLOURS, currentColour, currentMode, MODES, setColour, setMode, type Colour, type Mode } from "../theme";

const SIZES = [["small", "Small"], ["normal", "Normal"], ["large", "Large"], ["largest", "Largest"]] as const;
type Size = (typeof SIZES)[number][0];
const KEY = "marginloop.text";

const saved = (): Size => {
  try {
    const x = localStorage.getItem(KEY);
    return SIZES.find(([id]) => id === x)?.[0] ?? "normal";
  } catch {
    return "normal";
  }
};
const apply = (size: Size) => void (document.documentElement.dataset.text = size);
/** Before anything is drawn, so nothing jumps. */
export const applyTextSize = () => apply(saved());

const MODE_NAMES: Record<Mode, { icon: string; name: string }> = {
  light: { icon: "☀", name: "Light" },
  dark: { icon: "☾", name: "Dark" },
  auto: { icon: "◐", name: "Like my device" },
};
const COLOUR_NAMES: Record<Colour, string> = { blue: "Blue", green: "Green", purple: "Purple", brown: "Brown" };

export function Display() {
  const [mode, showMode] = useState(currentMode);
  const [colour, showColour] = useState(currentColour);
  const [size, setSize] = useState(saved);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const at = SIZES.findIndex(([id]) => id === size);
  const choose = (i: number) => {
    const next = SIZES[i]?.[0];
    if (!next) return;
    setSize(next);
    apply(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* it lasts until the page closes */
    }
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current!.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div className="text-size" ref={box}>
      <button className="text-button" aria-expanded={open} aria-label={t("Text and colours")} onClick={() => setOpen(!open)}>
        <span aria-hidden="true"><small>A</small>A</span> <span className="text-label">{t("Text and colours")}</span>
      </button>
      {open && (
        <div className="text-panel" role="group" aria-label={t("Text and colours")}>
          <h2>{t("Text size")}</h2>
          <div className="sizes">
            <button aria-label={t("Smaller text")} disabled={at === 0} onClick={() => choose(at - 1)}>A−</button>
            <button aria-label={t("Bigger text")} disabled={at === SIZES.length - 1} onClick={() => choose(at + 1)}>A+</button>
          </div>
          <ol aria-hidden="true">{SIZES.map(([id], i) => <li key={id} className={i <= at ? "on" : ""} />)}</ol>
          <p role="status">{t(SIZES[at]![1])}</p>
          <h2>{t("Light or dark")}</h2>
          <div className="modes" role="group" aria-label={t("Light or dark")}>
            {MODES.map((m) => (
              <button key={m} aria-pressed={mode === m} onClick={() => { setMode(m); showMode(m); }}><span aria-hidden>{MODE_NAMES[m].icon}</span>{t(MODE_NAMES[m].name)}</button>
            ))}
          </div>
          <h2>{t("Colour")}</h2>
          <div className="colours" role="group" aria-label={t("Colour")}>
            {COLOURS.map((c) => (
              <button key={c} aria-pressed={colour === c} onClick={() => { setColour(c); showColour(c); }}><i data-swatch={c} aria-hidden>{colour === c && "✓"}</i>{t(COLOUR_NAMES[c])}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
