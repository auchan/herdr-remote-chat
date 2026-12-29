import { memo, useEffect, useMemo, useState } from "react";
import { type DiffRow, markRows, readDiff } from "../lib/diff";

const LINE: Partial<Record<DiffRow["kind"], { mark: string; row: string; tone: string }>> = {
  same: { mark: "", row: "", tone: "text-faint" },
  add: { mark: "+", row: "bg-add", tone: "text-good" },
  del: { mark: "−", row: "bg-del", tone: "text-bad" },
};

/** What an edit changed, with line numbers where the agent tells them. Long lines wrap. */
export const Diff = memo(function Diff({ text, file }: { text: string; file: string }) {
  const rows = useMemo(() => readDiff(text), [text]);
  const [marked, setMarked] = useState<(string | null)[]>([]);
  useEffect(() => {
    let current = true;
    void import("highlight.js/lib/common").then(({ default: hljs }) => {
      // Its output is escaped; only its own <span>s are markup.
      if (current) setMarked(markRows(rows, file, (code, language) => (hljs.getLanguage(language) ? hljs.highlight(code, { language }).value : null)));
    });
    return () => {
      current = false;
    };
  }, [rows, file]);
  const digits = String(Math.max(0, ...rows.map((row) => row.number ?? 0))).length;
  const numbered = rows.some((row) => row.number !== undefined);
  return (
    <div className="max-h-96 overflow-y-auto rounded-lg border border-line bg-bg py-1.5 font-mono text-[0.78125rem] leading-[1.6]">
      {rows.map((row, i) => {
        const look = LINE[row.kind];
        if (!look) {
          return (
            <div key={i} className={`px-3 break-all ${row.kind === "file" ? "py-1.5 text-muted" : "my-1 bg-fill text-faint"}`}>
              {row.kind === "gap" ? `⋯ ${row.text}` : row.text}
            </div>
          );
        }
        const html = marked[i];
        return (
          <div key={i} className={`flex pr-3 pl-2 ${look.row}`}>
            {numbered && (
              <span className={`shrink-0 text-right tabular-nums select-none ${look.tone}`} style={{ width: `${digits + 0.5}ch` }}>{row.number}</span>
            )}
            <span aria-hidden className={`w-[3ch] shrink-0 text-center select-none ${look.tone}`}>{look.mark}</span>
            {html ?
              <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]" dangerouslySetInnerHTML={{ __html: html }} />
            : <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{row.text || " "}</code>}
          </div>
        );
      })}
    </div>
  );
});
