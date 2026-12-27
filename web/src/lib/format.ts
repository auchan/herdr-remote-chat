import { locale, w } from "./i18n";
import type { Terminal } from "./types";

export const providerName = (provider: string | null) =>
  provider === "claude-code" ? "Claude Code"
  : provider === "codex" ? "Codex"
  : provider === "antigravity" ? "Antigravity"
  : provider === "pi" ? "Pi"
  : (provider ?? w.terminal);

/** Not when it only left something running. */
export const isAnswering = (t: Terminal) => t.status === "working" && !t.background;

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Machine for remote terminals, otherwise the folder it works in. */
export const projectOf = (t: Terminal) => (t.remote ? t.address.split("/")[0]! : baseName(t.cwd) || w.elsewhere);

export function timeAgo(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return w.ago.now;
  if (minutes < 60) return w.ago.minutes(minutes);
  if (minutes < 24 * 60) return w.ago.hours(Math.floor(minutes / 60));
  return w.ago.days(Math.floor(minutes / 1440));
}

export function clock(timestamp: string | undefined): string {
  const date = new Date(timestamp ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const today = date.toDateString() === new Date().toDateString();
  const day = today ? {} : ({ month: "short", day: "numeric" } as const);
  return date.toLocaleString(locale, { ...day, hour: "2-digit", minute: "2-digit" });
}

/** With the home folder as ~. */
export const tidyPath = (path: string) => path.replace(/^(\/home\/[^/]+|\/Users\/[^/]+|\/root|[a-z]:\\Users\\[^\\]+)(?=[\\/]|$)/i, "~");

/** Herdr's palette in the order it hands colours out. */
const MARKS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

/** A space's colour: the one Herdr gave it, or one by its place in the list. */
export function markOf(color: string | null, index: number): string {
  if (color && /^#[0-9a-f]{3,8}$/i.test(color)) return color;
  return `var(--${color && MARKS.includes(color) ? color : MARKS[index % MARKS.length]})`;
}

/** 42292 as "42.3K". */
export const compact = (n: number) =>
  n < 1000 ? String(n) : n < 999_950 ? `${+(n / 1000).toFixed(1)}K` : `${+(n / 1e6).toFixed(1)}M`;
