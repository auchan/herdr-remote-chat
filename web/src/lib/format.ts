import type { Terminal } from "./types";

export const providerName = (provider: string | null) =>
  provider === "claude-code" ? "Claude Code"
  : provider === "codex" ? "Codex"
  : provider === "antigravity" ? "Antigravity"
  : (provider ?? "终端");

export const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Machine for remote terminals, otherwise the folder it works in. */
export const projectOf = (t: Terminal) => (t.remote ? t.address.split("/")[0]! : baseName(t.cwd) || "其他");

export function timeAgo(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时`;
  return `${Math.floor(minutes / 1440)} 天`;
}

export function clock(timestamp: string | undefined): string {
  const date = new Date(timestamp ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const today = date.toDateString() === new Date().toDateString();
  return today ? time : `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}
