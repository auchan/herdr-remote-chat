export interface PromptOption {
  label: string;
  /** Keys that select it from where the cursor is now. */
  keys: string[];
}

export interface Prompt {
  question: string;
  options: PromptOption[];
  /** Screen lines that must still be there, cursor included, for the keys to mean the same. */
  expect: string[];
}

const OPTION = /^[\s│┃|]*([❯›▶➤>])?\s*(\d{1,2})[.)]\s+(.*?)[\s│┃|]*$/;
const RULE = /^[\s│┃|]*[─━═╌╭╮╰╯┌┐└┘-]{4,}/;

/**
 * Finds the numbered menu an agent is waiting on. Requires the selection cursor: without it,
 * a numbered list in ordinary output would look the same.
 */
export function findPrompt(screen: string): Prompt | null {
  const lines = screen.split("\n");
  const found: { line: number; number: number; cursor: boolean; label: string }[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = OPTION.exec(lines[i]!);
    if (!match) {
      // Long options wrap, but not over many lines.
      if (found.length && found[0]!.line - i > 4) break;
      continue;
    }
    const number = Number(match[2]);
    if (found.length && number !== found[0]!.number - 1) break;
    found.unshift({ line: i, number, cursor: Boolean(match[1]), label: match[3]! });
    if (number === 1) break;
  }
  const cursor = found.findIndex((o) => o.cursor);
  if (found.length < 2 || found[0]!.number !== 1 || cursor < 0) return null;

  const question: string[] = [];
  for (let i = found[0]!.line - 1; i >= 0 && question.length < 14; i--) {
    if (RULE.test(lines[i]!)) break;
    question.unshift(lines[i]!.replace(/^\s*[│┃|]/, "").replace(/[│┃|]\s*$/, "").trimEnd());
  }
  return {
    question: dedent(question).join("\n").trim(),
    options: found.map((option, i) => ({
      label: option.label,
      keys: [...Array<string>(Math.abs(i - cursor)).fill(i > cursor ? "down" : "up"), "enter"],
    })),
    expect: found.map((o) => lines[o.line]!),
  };
}

function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents, 80);
  return lines.map((l) => l.slice(indent));
}
