// Light or dark, and the app's colour. Both stay on this device. The colours themselves are in styles.css.

export const MODES = ["light", "dark", "auto"] as const;
export type Mode = (typeof MODES)[number];
export const COLOURS = ["blue", "green", "purple", "brown"] as const;
export type Colour = (typeof COLOURS)[number];

const MODE_KEY = "marginloop.mode";
const COLOUR_KEY = "marginloop.colour";

function read<T extends string>(key: string, known: readonly T[], otherwise: T): T {
  try {
    const x = localStorage.getItem(key);
    return known.find((k) => k === x) ?? otherwise;
  } catch {
    return otherwise;
  }
}
function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* it lasts until the page closes */
  }
}

let mode: Mode = "auto";
let colour: Colour = "blue";
export const currentMode = () => mode;
export const currentColour = () => colour;

const deviceIsDark = () => matchMedia("(prefers-color-scheme: dark)");

function apply() {
  const root = document.documentElement;
  root.dataset.mode = mode === "auto" ? (deviceIsDark().matches ? "dark" : "light") : mode;
  root.dataset.colour = colour;
  // The bar around the page on phones.
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(root).getPropertyValue("--rail").trim());
}

/** Before anything is drawn, so nothing flashes. Follows the device for as long as "auto" is chosen. */
export function startTheme() {
  mode = read(MODE_KEY, MODES, "auto");
  colour = read(COLOUR_KEY, COLOURS, "blue");
  apply();
  deviceIsDark().addEventListener("change", apply);
}
export function setMode(next: Mode) {
  mode = next;
  keep(MODE_KEY, next);
  apply();
}
export function setColour(next: Colour) {
  colour = next;
  keep(COLOUR_KEY, next);
  apply();
}
