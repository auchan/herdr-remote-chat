export interface DiffRow {
  kind: "same" | "add" | "del" | "file" | "gap" | "note";
  /** Without the mark in front. For a gap, what the patch says about the place. */
  text: string;
  /** In the new file, or in the old one for a removed line; not every agent tells. */
  number?: number;
}

const FILE = /^\*\*\* (?:Update|Add|Delete) File: (.*)$/;
const MARKS: Record<string, "same" | "add" | "del"> = { "+": "add", "-": "del", " ": "same" };

/** Reads unified hunks, bare +/- lines, and the patches Codex writes. */
export function readDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let before: number | undefined;
  let after: number | undefined;
  for (const raw of diff.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const file = FILE.exec(line);
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
    if (file) {
      rows.push({ kind: "file", text: file[1]! });
      before = after = line.startsWith("*** Add") ? 1 : undefined;
    } else if (line.startsWith("*** ")) {
      if (line.startsWith("*** Move to: ")) rows.push({ kind: "note", text: `→ ${line.slice(13)}` });
    } else if (line.startsWith("@@")) {
      before = at ? Number(at[1]) : undefined;
      after = at ? Number(at[2]) : undefined;
      const text = at ? at[3]! : line.replace(/^@@ ?|@@$/g, "").trim();
      const last = rows.at(-1)?.kind;
      // Nothing is left out before the first one.
      if (text || (last && last !== "file")) rows.push({ kind: "gap", text });
    } else if (line.startsWith("…") || line.startsWith("\\")) {
      rows.push({ kind: "note", text: line.replace(/^\\ /, "") });
    } else {
      const kind = MARKS[line[0] ?? " "] ?? "same";
      const number = kind === "del" ? before : after;
      if (kind !== "add" && before !== undefined) before++;
      if (kind !== "del" && after !== undefined) after++;
      rows.push({ kind, text: MARKS[line[0] ?? ""] ? line.slice(1) : line, number });
    }
  }
  // One file is named above already.
  const files = rows.filter((row) => row.kind === "file").length;
  return files === 1 && rows.length > 1 ? rows.filter((row) => row.kind !== "file") : rows;
}

/** Highlighted markup cut into lines, each with the elements that are open there. */
export function splitMarkup(html: string): string[] {
  const open: string[] = [];
  return html.split("\n").map((line) => {
    const start = open.join("");
    for (const [tag] of line.matchAll(/<\/?span[^>]*>/g)) {
      if (tag.startsWith("</")) open.pop();
      else open.push(tag);
    }
    return start + line + "</span>".repeat(open.length);
  });
}

/** Markup for each row of code. Old and new are read apart, as each makes sense only by itself. */
export function markRows(rows: DiffRow[], target: string, highlight: (code: string, extension: string) => string | null): (string | null)[] {
  const marked: (string | null)[] = rows.map(() => null);
  let name = target;
  let part: number[] = [];
  const finish = () => {
    const extension = /\.([\w+#-]+)$/.exec(name)?.[1]?.toLowerCase();
    for (const other of ["add", "del"] as const) {
      const side = part.filter((i) => rows[i]!.kind !== other);
      const html = extension && side.length ? highlight(side.map((i) => rows[i]!.text).join("\n"), extension) : null;
      if (html !== null) splitMarkup(html).forEach((line, i) => (marked[side[i]!] = line));
    }
    part = [];
  };
  rows.forEach((row, i) => {
    if (row.kind === "same" || row.kind === "add" || row.kind === "del") part.push(i);
    else finish();
    if (row.kind === "file") name = row.text;
  });
  finish();
  return marked;
}
