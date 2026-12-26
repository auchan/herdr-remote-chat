export interface PromptOption {
  label: string;
  /** Keys that select it from where the cursor is now. */
  keys: string[];
}

export interface Prompt {
  question: string;
  options: PromptOption[];
  /** The lines from the question to the last option, cursor included: only while they show do the keys answer this. */
  expect: string[];
}

const OPTION = /^([\s│┃|]*(?:([❯›▶➤>])\s*)?\d{1,2}[.)]\s+)(.*?)[\s│┃|]*$/;
/** Not of ASCII dashes, nor behind a bar: those may be part of the command. */
const RULE = /^\s*[─━═╭╮╰╯┌┐└┘]{4,}/;
/** Claude Code sets the command or the change apart with these, within the question. */
const DASHES = /^\s*[╌┄┈╍┅┉]{4,}\s*$/;
/** Codex draws no rule, but begins with this. */
const OPENING = /^\s*(Would you like to |Do you want to approve )/;

/**
 * Finds the numbered menu an agent is waiting on. Requires the selection cursor: without it,
 * a numbered list in ordinary output would look the same. Also null if the question's beginning isn't
 * on the screen: nobody should agree to a command of which they see half.
 */
export function findPrompt(screen: string): Prompt | null {
  const lines = screen.split("\n");
  const found: { line: number; number: number; cursor: string | undefined; label: string; indent: number }[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = OPTION.exec(lines[i]!);
    if (!match) {
      // Long options wrap, but not over many lines.
      if (found.length && found[0]!.line - i > 12) break;
      continue;
    }
    const number = parseInt(match[1]!.replace(/\D+/, ""), 10);
    if (found.length && number !== found[0]!.number - 1) break;
    found.unshift({ line: i, number, cursor: match[2], label: match[3]!, indent: match[1]!.length });
    if (number === 1) break;
  }
  const cursor = found.findIndex((o) => o.cursor);
  if (found.length < 2 || found[0]!.number !== 1 || cursor < 0) return null;

  // An option goes on below, as far in as its words begin.
  let last = 0;
  found.forEach((option, i) => {
    const next = found[i + 1]?.line ?? lines.length;
    for (last = option.line; last + 1 < next; last++) {
      const line = lines[last + 1]!;
      const inside = line.replace(/[│┃|]/g, " ");
      if (!inside.trim() || RULE.test(line) || inside.length - inside.trimStart().length < option.indent) break;
      option.label += ` ${inside.trim()}`;
    }
  });

  const top = found[0]!.line;
  const above = lines.slice(0, top);
  const rule = above.findLastIndex((line) => RULE.test(line));
  const opening = found[cursor]!.cursor === "›" ? above.findLastIndex((line) => OPENING.test(line)) : -1;
  const first = opening >= 0 ? opening : rule + 1;
  if (opening < 0 && rule < 0) return null;
  const question = lines.slice(first, top)
    .filter((line) => !DASHES.test(line))
    .map((line) => line.replace(/^\s*[│┃|]/, "").replace(/[│┃|]\s*$/, "").trimEnd());
  return {
    question: dedent(question).join("\n").trim(),
    options: found.map((option, i) => ({
      label: option.label,
      keys: [...Array<string>(Math.abs(i - cursor)).fill(i > cursor ? "down" : "up"), "enter"],
    })),
    expect: lines.slice(first, last + 1).filter((line) => line.trim()),
  };
}

function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents, 80);
  return lines.map((l) => l.slice(indent));
}
