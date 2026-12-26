// How this device shows the page: the web's version of Herdr's Settings > Look.

import { useSyncExternalStore } from "react";
import { locale, setLanguage } from "./i18n";
import { type Theme, THEMES } from "./themes";

export interface Look {
  language: "system" | "en" | "zh";
  appearance: "system" | "light" | "dark";
  dark: string;
  light: string;
  /** Percent. */
  zoom: number;
  /** "" is the default font. */
  font: string;
  monoFont: string;
  monoSize: number;
  monoWeight: number;
  /** Percent of what the font asks for. */
  lineHeight: number;
  /** Drawn here from the program's output, or only its text with colours, which needs far less data. */
  terminal: "live" | "text";
  /** How agents are shown at first. */
  view: "chat" | "terminal";
  gaps: 0 | 4 | 8 | 12;
  sidebar: "rail" | "hide";
  marks: "color" | "letter";
}

export const touch = matchMedia("(pointer: coarse)");
const system = matchMedia("(prefers-color-scheme: dark)");

export const DEFAULT_LOOK: Look = {
  language: "system", appearance: "system", dark: "graphite", light: "paper",
  // Text for a mouse is laid out smaller than for a finger.
  zoom: touch.matches ? 100 : 120,
  font: "", monoFont: "", monoSize: 12, monoWeight: 400, lineHeight: 100, terminal: "live", view: "chat", gaps: 0, sidebar: "rail", marks: "color",
};

/** Limits and steps of the numbers. */
export const STEPS = { zoom: [80, 200, 10], monoSize: [8, 24, 1], monoWeight: [100, 900, 100], lineHeight: [80, 200, 10] } as const;

/** Keeps what is valid; anything else falls back to the default. */
export function cleanLook(saved: unknown): Look {
  const look: Record<string, unknown> = { ...DEFAULT_LOOK };
  const given = (typeof saved === "object" && saved !== null ? saved : {}) as Record<string, unknown>;
  const allowed: Record<string, unknown[]> = {
    language: ["system", "en", "zh"], appearance: ["system", "light", "dark"], gaps: [0, 4, 8, 12], sidebar: ["rail", "hide"], marks: ["color", "letter"], terminal: ["live", "text"], view: ["chat", "terminal"],
    dark: THEMES.filter((t) => !t.light).map((t) => t.name), light: THEMES.filter((t) => t.light).map((t) => t.name),
  };
  for (const [key, values] of Object.entries(allowed)) if (values.includes(given[key])) look[key] = given[key];
  for (const [key, [min, max]] of Object.entries(STEPS)) {
    const value = given[key];
    if (typeof value === "number" && value >= min && value <= max) look[key] = value;
  }
  for (const key of ["font", "monoFont"]) {
    const value = given[key];
    if (typeof value === "string") look[key] = value.replace(/["\\;{}<>]/g, "").slice(0, 80);
  }
  return look as unknown as Look;
}

const SAVED = "look";

function load(): Look {
  try {
    const saved = localStorage.getItem(SAVED);
    // Before there was a look, only the appearance was saved.
    return cleanLook(saved ? JSON.parse(saved) : { appearance: localStorage.getItem("theme") });
  } catch {
    return DEFAULT_LOOK;
  }
}

let look = load();
const listeners = new Set<() => void>();

export const currentLook = () => look;
export const onLook = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
export const useLook = () => useSyncExternalStore(onLook, currentLook);
/** For what is drawn only when its own data changes. */
export const useLanguage = () => useSyncExternalStore(onLook, () => look.language);

export function themeOf(l: Look): Theme {
  const dark = l.appearance === "dark" || (l.appearance === "system" && system.matches);
  return THEMES.find((t) => t.name === (dark ? l.dark : l.light))!;
}

export function applyLook() {
  const { light, colors } = themeOf(look);
  const root = document.documentElement;
  setLanguage(look.language);
  root.lang = locale;
  root.dataset.theme = light ? "light" : "dark";
  for (const [name, color] of Object.entries(colors)) root.style.setProperty(`--${name}`, color);
  root.style.setProperty("--bad", colors.ansi1);
  root.style.setProperty("--good", colors.ansi2);
  // Every size in the page is in rem.
  root.style.fontSize = `${(16 * look.zoom) / 100}px`;
  const font = (name: string, family: string) =>
    family ? root.style.setProperty(name, `"${family}", var(${name}-default)`) : root.style.removeProperty(name);
  font("--ui-font", look.font);
  font("--code-font", look.monoFont);
  // An emulator draws on a canvas, where variables don't work.
  root.style.setProperty("--code-font-resolved", getComputedStyle(root).getPropertyValue("--code-font"));
  root.style.setProperty("--screen-size", `${look.monoSize / 16}rem`);
  root.style.setProperty("--screen-weight", String(look.monoWeight));
  root.style.setProperty("--screen-bold", String(Math.min(900, look.monoWeight + 300)));
  root.style.setProperty("--screen-line", String((1.25 * look.lineHeight) / 100));
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = colors.bg;
}

export function changeLook(patch: Partial<Look>) {
  look = cleanLook({ ...look, ...patch });
  localStorage.setItem(SAVED, JSON.stringify(look));
  applyLook();
  for (const listener of listeners) listener();
}

system.addEventListener("change", () => {
  applyLook();
  look = { ...look };
  for (const listener of listeners) listener();
});
// Another window of this browser changed it.
window.addEventListener("storage", (e) => {
  if (e.key !== SAVED) return;
  look = load();
  applyLook();
  for (const listener of listeners) listener();
});

/** Of the usual ones, those this device has. */
export function installedFonts(names: string[]): string[] {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return [];
  const width = (font: string) => {
    context.font = `40px ${font}`;
    return context.measureText("mmmwwwiiilll10OQ").width;
  };
  return names.filter((name) => ["monospace", "serif"].some((base) => width(`"${name}", ${base}`) !== width(base)));
}
