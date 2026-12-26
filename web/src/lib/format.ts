import { locale, w } from "./i18n";
import type { Terminal } from "./types";

export const providerName = (provider: string | null) =>
  provider === "claude-code" ? "Claude Code"
  : provider === "codex" ? "Codex"
  : provider === "antigravity" ? "Antigravity"
  : (provider ?? w.terminal);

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
