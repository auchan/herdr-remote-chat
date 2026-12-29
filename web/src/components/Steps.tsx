import { Bot, Brain, ChevronRight, FileText, Globe, ListTodo, type LucideIcon, Pencil, Search, Terminal, Wrench } from "lucide-react";
import { useState } from "react";
import { baseName } from "../lib/format";
import { w } from "../lib/i18n";
import { countDiff, type Step, summarize } from "../lib/turns";
import type { ToolCall } from "../lib/types";
import { CopyButton } from "./Markdown";
import { type Picture, Thumbnail } from "./Pictures";

const ICONS: Record<ToolCall["kind"], LucideIcon> = {
  command: Terminal,
  read: FileText,
  edit: Pencil,
  search: Search,
  web: Globe,
  agent: Bot,
  plan: ListTodo,
  other: Wrench,
};

const isFile = (tool: ToolCall) => (tool.kind === "edit" || tool.kind === "read") && !!tool.target;
const labelOf = (tool: ToolCall) =>
  isFile(tool) ? baseName(tool.target!) : (tool.target?.replace(/\s+/g, " ") ?? tool.name.replace(/^mcp__/, "").replaceAll("__", " · "));

const picturesOf = (tool: ToolCall): Picture[] => (tool.images ?? []).map((id) => ({ id, name: isFile(tool) ? tool.target : undefined }));

/** The last few pictures at the end of a row, which has to stay a row. */
function RowPictures({ pictures }: { pictures: Picture[] }) {
  const SHOWN = 3;
  const hidden = Math.max(0, pictures.length - SHOWN);
  if (!pictures.length) return null;
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 pr-1">
      {hidden > 0 && <span className="pr-0.5 text-xs text-faint tabular-nums">+{hidden}</span>}
      {pictures.slice(hidden).map((picture, i) => (
        <Thumbnail key={picture.id} pictures={pictures} index={hidden + i} className="h-7 w-11 rounded-md touch:h-8 touch:w-12" fit="size-full object-cover" />
      ))}
    </div>
  );
}

function DiffCount({ diff }: { diff: string }) {
  const { added, removed } = countDiff(diff);
  return (
    <span className="shrink-0 font-mono text-xs">
      {added > 0 && <span className="text-good">+{added}</span>} {removed > 0 && <span className="text-bad">−{removed}</span>}
    </span>
  );
}

export function Diff({ text }: { text: string }) {
  const tone = (line: string) =>
    line.startsWith("+") ? "bg-add" : line.startsWith("-") ? "bg-del" : line.startsWith("@@") || line.startsWith("***") ? "text-faint" : "";
  return (
    <pre className="max-h-96 overflow-auto rounded-lg border border-line bg-bg py-2 font-mono text-[0.78125rem] leading-[1.6]">
      <div className="w-max min-w-full">
        {text.split("\n").map((line, i) => <div key={i} className={`px-3 ${tone(line)}`}>{line || " "}</div>)}
      </div>
    </pre>
  );
}

function Output({ label, text, bad }: { label: string; text: string; bad?: boolean }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-bg">
      <div className={`flex items-center justify-between pr-1 pl-3 text-xs ${bad ? "text-bad" : "text-faint"}`}>
        {label}
        <CopyButton text={text} />
      </div>
      <pre className="max-h-72 overflow-auto px-3 pb-2.5 font-mono text-[0.78125rem] leading-[1.55] break-words whitespace-pre-wrap">{text}</pre>
    </div>
  );
}

function ToolRow({ tool, running }: { tool: ToolCall; running: boolean }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[tool.kind];
  const pictures = picturesOf(tool);
  return (
    <li>
      <div className="flex items-center rounded-lg hover:bg-fill">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left text-sm text-muted hover:text-fg touch:min-h-10"
        >
          <Icon size="0.9375rem" className={`shrink-0 ${tool.isError ? "text-bad" : "text-faint"}`} />
          <span className={`min-w-0 truncate ${tool.kind === "command" ? "font-mono text-[0.78125rem]" : ""} ${running ? "shimmer" : ""}`}>
            {labelOf(tool)}
          </span>
          {tool.diff && <DiffCount diff={tool.diff} />}
          {tool.isError && <span className="shrink-0 text-xs text-bad">{w.failed}</span>}
          <ChevronRight size="0.875rem" className={`ml-auto shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {!open && <RowPictures pictures={pictures} />}
      </div>
      {open && (
        <div className="space-y-2 py-2 pr-1 pl-2 sm:pl-8">
          {isFile(tool) && <div className="font-mono text-xs break-all text-faint">{tool.target}</div>}
          {tool.diff ? <Diff text={tool.diff} />
          : tool.kind === "command" && tool.target ? <Output label={w.command} text={tool.target} />
          : tool.input && !isFile(tool) && <Output label={tool.name} text={tool.input} />}
          {tool.output && !(tool.diff && !tool.isError) && <Output label={tool.isError ? w.error : w.result} text={tool.output} bad={tool.isError} />}
          {pictures.map((picture, i) => (
            <Thumbnail key={picture.id} pictures={pictures} index={i} full className="block max-w-full rounded-lg" fit="max-h-96 min-h-10 max-w-full object-contain" />
          ))}
          {running && <div className="text-xs text-faint">{w.stillRunning}</div>}
        </div>
      )}
    </li>
  );
}

function ThinkingRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm text-muted hover:bg-fill hover:text-fg touch:min-h-10"
      >
        <Brain size="0.9375rem" className="shrink-0 text-faint" />
        <span className="min-w-0 truncate">{text.replace(/[*#`\s]+/g, " ").trim()}</span>
        <ChevronRight size="0.875rem" className={`ml-auto shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && <p className="py-1 pr-2 pl-2 text-sm break-words whitespace-pre-wrap text-muted sm:pl-8">{text}</p>}
    </li>
  );
}

/** One quiet line for a run of work; the details are a tap away. It moves while the agent is at it, also between two steps. */
export function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const running = (step: Step) => live && step.type === "tool" && step.tool.output === undefined;
  const current = steps.findLast(running);
  const diffs = steps.flatMap((s) => (s.type === "tool" && s.tool.diff ? [s.tool.diff] : []));
  const pictures = steps.flatMap((s) => (s.type === "tool" ? picturesOf(s.tool) : []));
  const failed = steps.some((s) => s.type === "tool" && s.tool.isError);
  return (
    <div className="-mx-2">
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm text-muted hover:text-fg touch:min-h-10"
        >
          <span className={`truncate ${live ? "shimmer" : ""}`}>
            {current?.type === "tool" ? (current.tool.kind === "command" ? w.running : w.handling)(labelOf(current.tool)) : summarize(steps)}
          </span>
          {diffs.length > 0 && <DiffCount diff={diffs.join("\n")} />}
          {failed && <span className="beside-text size-1.5 shrink-0 rounded-full bg-bad" title={w.stepFailed} />}
          <ChevronRight size="0.875rem" className={`beside-text shrink-0 text-faint transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {!open && <RowPictures pictures={pictures} />}
      </div>
      {open && (
        <ul className="mt-1 mb-2 ml-2 border-l border-line pl-1.5">
          {steps.map((s) => s.type === "tool" ?
            <ToolRow key={s.key} tool={s.tool} running={running(s)} />
          : <ThinkingRow key={s.key} text={s.text} />)}
        </ul>
      )}
    </div>
  );
}
