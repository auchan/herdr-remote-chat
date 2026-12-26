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

const OPTION = /^[\s│┃|]*([❯›▶➤>])?\s*(\d{1,2})[.)]\s+(.*?)[\s│┃|]*$/;
const RULE = /^[\s│┃|]*[─━═╭╮╰╯┌┐└┘-]{4,}/;
/** Claude Code sets the command or the change apart with these, within the question. */
const DASHES = /^\s*[╌┄┈╍┅┉]{4,}\s*$/;
/** Lines of a question that has a rule above it, and of one that hasn't. */
const [MOST, FEW] = [60, 14];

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

  const top = found[0]!.line;
  // Between solid rules it is all the question's. Without one, what is above may be anything.
  const rule = lines.slice(0, top).findLastIndex((line) => RULE.test(line));
  const first = rule >= 0 && top - rule <= MOST ? rule + 1 : Math.max(0, top - FEW);
  const question = lines.slice(first, top)
    .filter((line) => !DASHES.test(line))
    .map((line) => line.replace(/^\s*[│┃|]/, "").replace(/[│┃|]\s*$/, "").trimEnd());
  return {
    question: dedent(question).join("\n").trim(),
    options: found.map((option, i) => ({
      label: option.label,
      keys: [...Array<string>(Math.abs(i - cursor)).fill(i > cursor ? "down" : "up"), "enter"],
    })),
    expect: lines.slice(first, found.at(-1)!.line + 1).filter((line) => line.trim()),
  };
}

function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents, 80);
  return lines.map((l) => l.slice(indent));
}
