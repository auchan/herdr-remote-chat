// What the view as text shows above a terminal's screen.

import { plainText } from "./ansi";
import type { Message } from "./types";

/** The lines of `longer` above the ones that `shown` begins with. Null if those aren't in it. */
export function linesAbove(longer: string, shown: string): string | null {
  const lines = longer.split("\n");
  const plain = lines.map((line) => plainText(line).trimEnd());
  const head = plainText(shown).split("\n", 30).map((line) => line.trimEnd());
  for (let at = lines.length - head.length; at >= 0; at--) {
    if (head.every((line, i) => plain[at + i] === line)) return lines.slice(0, at).join("\n");
  }
  return null;
}

/** Without what terminals leave out of Markdown, and how they wrap. */
const bare = (text: string) => text.replace(/[\s*#`_│|]+/g, "");

/** The messages above the screen: those before the first one that begins on it. */
export function messagesAbove(messages: Message[], screen: string): Message[] {
  const on = bare(plainText(screen));
  const from = Math.max(0, messages.length - 40);
  const first = messages.findIndex((m, i) => {
    const start = i < from ? "" : bare(m.text ?? "").slice(0, 24);
    return start.length >= 6 && on.includes(start);
  });
  return first < 0 ? messages : messages.slice(0, first);
}

/** A message as a terminal would show it. Empty for one that only thinks. */
export function asText({ role, text, tools = [], images = [] }: Message, picture: string): string {
  const parts = images.map(() => `\x1b[2m${picture}\x1b[0m`);
  if (text) parts.push(role === "user" ? `\x1b[1m❯ ${text}\x1b[0m` : text);
  for (const { name, target, isError } of tools) {
    const what = (target ?? "").split("\n", 1)[0]!.slice(0, 200);
    parts.push(`\x1b[${isError ? 31 : 2}m● ${name}${what && ` ${what}`}\x1b[0m`);
  }
  return parts.join("\n");
}
