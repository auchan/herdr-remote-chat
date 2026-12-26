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

const OPTION = /^([\s│┃|]*(?:([❯›▶➤>])\s*)?\d{1,2}[.)]\s+)(.*)$/;
/** The side of a box around the whole menu. A plain "|" never is one: it may be a pipe. */
const SIDE = /^\s*[│┃]/;
/** Not of ASCII dashes, nor behind a bar: those may be part of the command. */
const RULE = /^\s*[─━═╭╮╰╯┌┐└┘]{4,}/;
/** Claude Code sets the command or the change apart with these, within the question. */
const DASHES = /^\s*[╌┄┈╍┅┉]{4,}\s*$/;
/** What agents write below a menu about its keys. */
const FOOTER = /^\s*(press )?(esc|enter|tab|space|(ctrl|shift|alt)[+-]\w+( \w)?|[↑↓←→/]+) to \w/i;
/** Codex draws no rule, but begins with this. */
const OPENING = /^\s*(Would you like to |Do you want to approve )/;

/**
 * Finds the numbered menu an agent is waiting on. Requires the selection cursor: without it,
 * a numbered list in ordinary output would look the same. Also null if the question's beginning isn't
 * on the screen, or what is below an option may or may not belong to it: nobody should agree to a
 * command of which they see half.
 */
export function findPrompt(screen: string): Prompt | null {
  const lines = screen.split(/\r?\n/);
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

  // Only a box has its sides taken off; any other bar is part of what is asked.
  const boxed = found.every((option) => SIDE.test(lines[option.line]!));
  const open = (line: string) => (boxed ? line.replace(/[│┃]\s*$/, "").replace(SIDE, (side) => " ".repeat(side.length)) : line).trimEnd();

  // An option goes on below, as far in as its words begin.
  let last = 0;
  for (const [i, option] of found.entries()) {
    option.label = OPTION.exec(lines[option.line]!)![3]!;
    if (boxed) option.label = option.label.replace(/[│┃]\s*$/, "");
    option.label = option.label.trim();
    const next = found[i + 1]?.line ?? lines.length;
    for (last = option.line; last + 1 < next; last++) {
      const line = open(lines[last + 1]!);
      if (!line.trim() || RULE.test(line)) break;
      if (line.length - line.trimStart().length < option.indent) return null;
      option.label += ` ${line.trim()}`;
    }
    // Whose words are those after a gap? Below the menu they may only be about its keys.
    const after = lines.slice(last + 1, next).map(open).filter((line) => line.trim());
    if (i + 1 < found.length ? after.some((line) => !RULE.test(line)) : after[0] && !RULE.test(after[0]) && !isFooter(after[0], option.indent)) return null;
  }

  const top = found[0]!.line;
  const above = lines.slice(0, top);
  const rule = above.findLastIndex((line) => RULE.test(line));
  const opening = found[cursor]!.cursor === "›" ? above.findLastIndex((line) => OPENING.test(line)) : -1;
  const first = opening >= 0 ? opening : rule + 1;
  if (opening < 0 && rule < 0) return null;
  const asked = lines.slice(first, top).map(open);
  // Claude Code puts a bar before the command that it sets apart.
  const apart = asked.some((line) => DASHES.test(line));
  const question = asked.filter((line) => !DASHES.test(line)).map((line) => (apart ? line.replace(SIDE, "") : line));
  const text = dedent(question).join("\n").trim();
  if (!text) return null;
  return {
    question: text,
    options: found.map((option, i) => ({
      label: option.label,
      keys: [...Array<string>(Math.abs(i - cursor)).fill(i > cursor ? "down" : "up"), "enter"],
    })),
    expect: lines.slice(first, last + 1).filter((line) => line.trim()),
  };
}

/** Further out than the options' words, or it may be some of them. */
function isFooter(line: string, indent: number): boolean {
  return FOOTER.test(line) && line.length - line.trimStart().length < indent;
}

function dedent(lines: string[]): string[] {
  const indents = lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length);
  const indent = Math.min(...indents, 80);
  return lines.map((l) => l.slice(indent));
}
