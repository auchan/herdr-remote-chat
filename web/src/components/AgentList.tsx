import { ChevronDown, ChevronRight, Columns2, LoaderCircle, PanelLeft, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { dragTerminal } from "../lib/drag";
import { projectOf, providerName, timeAgo } from "../lib/format";
import { w } from "../lib/i18n";
import { openBeside, openInNewTab, openTerminal, useStore } from "../lib/store";
import type { Terminal } from "../lib/types";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton } from "./ui";

export const needsYou = (t: Terminal) => t.status === "blocked" || t.status === "error";

export function StatusMark({ terminal }: { terminal: Terminal }) {
  const dot = "mx-0.5 block size-[7px] shrink-0 rounded-full";
  switch (terminal.status) {
    case "working":
      return <LoaderCircle size={12} className="shrink-0 animate-spin text-warn" aria-label={w.working} />;
    case "blocked":
      return <span className={`${dot} bg-blocked`} role="img" aria-label={w.waiting} />;
    case "error":
      return <span className={`${dot} bg-bad`} role="img" aria-label={w.failed} />;
    case "done":
      return <span className={`${dot} bg-done`} role="img" aria-label={w.done} />;
    case "idle":
      return <span className={`${dot} border-[1.5px] border-faint`} role="img" aria-label={w.idle} />;
    default:
      return null;
  }
}

function Row({ terminal, selected }: { terminal: Terminal; selected: boolean }) {
  const { address, status, title } = terminal;
  const message = terminal.statusMsg?.replace(/[*`#]+/g, "") || providerName(terminal.provider);
  return (
    <li className="group relative" {...dragTerminal(address)}>
      <button
        type="button"
        aria-current={selected || undefined}
        title={`${title}\n${message}`}
        onClick={(e) => (e.ctrlKey || e.metaKey ? openBeside(address) : openTerminal(address))}
        onAuxClick={(e) => e.button === 1 && openInNewTab(address)}
        className={`flex h-[30px] w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-fill touch:h-auto touch:min-h-14 touch:gap-3 touch:py-2 ${selected ? "bg-fill-strong" : ""}`}
      >
        <ProviderIcon provider={terminal.provider} className="size-4 touch:size-5" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 gap-1.5 text-[13px] leading-5 touch:text-[15px]">
            <span className={`max-w-[45%] shrink-0 truncate ${status === "idle" && !selected ? "text-muted" : ""}`}>{projectOf(terminal)}</span>
            {title !== projectOf(terminal) && <span className="min-w-0 truncate text-faint">· {title}</span>}
          </span>
          <span className={`hidden truncate text-[13px] leading-5 touch:block ${needsYou(terminal) ? "text-blocked" : "text-faint"}`}>{message}</span>
        </span>
        {terminal.statusMs !== undefined && terminal.statusMs > 0 && (
          <span className="shrink-0 text-[11px] text-faint md:group-hover:invisible md:touch:group-hover:visible">{timeAgo(terminal.statusMs)}</span>
        )}
        <StatusMark terminal={terminal} />
      </button>
      <button
        type="button"
        aria-label={w.openBeside}
        title={w.openBeside}
        onClick={() => openBeside(address)}
        className="absolute top-1 right-7 hidden size-[22px] place-items-center rounded-md text-faint opacity-0 group-hover:opacity-100 hover:bg-fill hover:text-fg focus-visible:opacity-100 md:grid touch:hidden"
      >
        <Columns2 size={13} />
      </button>
    </li>
  );
}

function Group({ title, tone = "", count, startOpen = true, children }: {
  title: string;
  tone?: string;
  count?: number;
  startOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="mt-2 first:mt-0">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex h-[30px] w-full items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-faint hover:text-fg touch:min-h-11 touch:text-[13px]"
        >
          <span className={`truncate ${tone}`}>{title}</span>
          {count}
          <Chevron size={12} className="ml-auto shrink-0" />
        </button>
      </h2>
      {open && <ul>{children}</ul>}
    </section>
  );
}

const SECTIONS: { title: string; tone?: string; has: (t: Terminal) => boolean }[] = [
  { title: w.needsYou, tone: "text-blocked", has: needsYou },
  { title: w.done, tone: "text-done", has: (t) => t.status === "done" },
  { title: w.working, tone: "text-warn", has: (t) => t.status === "working" },
  { title: w.idle, has: (t) => !needsYou(t) && t.status !== "done" && t.status !== "working" },
];

export function useAgents() {
  const terminals = useStore((s) => s.terminals);
  const agents = terminals?.filter((t) => t.provider) ?? [];
  return agents.sort((a, b) => (b.statusMs ?? 0) - (a.statusMs ?? 0));
}

export function AgentList({ onSettings, onCollapse }: { onSettings: () => void; onCollapse: () => void }) {
  const terminals = useStore((s) => s.terminals);
  const selected = useStore((s) => s.selected);
  const coreError = useStore((s) => s.coreError);
  const online = useStore((s) => s.connection === "online");
  const agents = useAgents();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const shells = terminals?.filter((t) => !t.provider) ?? [];
  const row = (t: Terminal) => <Row key={t.address} terminal={t} selected={t.address === selected} />;
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-4 touch:h-auto touch:pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h1 className="text-[13px] font-semibold touch:text-lg">Herdr</h1>
        <IconButton label={w.hideList} className="ml-auto hidden md:grid" onClick={onCollapse}><PanelLeft size={15} /></IconButton>
      </header>
      <nav aria-label={w.agents} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {coreError && <p className="mx-2 my-2 text-sm text-bad">{w.coreError(coreError)}</p>}
        {terminals === null && !coreError && <p className="px-2 py-2 text-sm text-faint">{w.connecting}</p>}
        {terminals?.length === 0 && !coreError && <p className="px-2 py-2 text-sm text-muted">{w.noTerminals}</p>}
        {SECTIONS.map(({ title, tone, has }) => {
          const list = agents.filter(has);
          return list.length > 0 && <Group key={title} title={title} tone={tone} count={list.length}>{list.map(row)}</Group>;
        })}
        {shells.length > 0 && <Group title={w.plainTerminals(shells.length)} startOpen={false}>{shells.map(row)}</Group>}
      </nav>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line py-1 pr-2 pl-4 text-[12px] text-muted touch:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
        <span className={`size-1.5 rounded-full ${online ? "bg-good" : "bg-faint"}`} />
        <span className="min-w-0 flex-1 truncate">{online ? w.phases.online : w.connecting}</span>
        <IconButton label={w.settings} onClick={onSettings}><Settings2 size={15} /></IconButton>
      </footer>
    </div>
  );
}

/** The list folded to its icons. */
export function AgentRail({ onSettings, onExpand }: { onSettings: () => void; onExpand: () => void }) {
  const selected = useStore((s) => s.selected);
  const agents = useAgents();
  return (
    <div className="flex h-full flex-col items-center gap-1 py-1.5">
      <IconButton label={w.showList} onClick={onExpand}><PanelLeft size={15} /></IconButton>
      <nav aria-label={w.agents} className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto">
        {agents.map((t) => (
          <button
            key={t.address}
            type="button"
            aria-label={t.title}
            title={`${projectOf(t)} · ${t.title}`}
            aria-current={t.address === selected || undefined}
            {...dragTerminal(t.address)}
            onClick={(e) => (e.ctrlKey || e.metaKey ? openBeside(t.address) : openTerminal(t.address))}
            onAuxClick={(e) => e.button === 1 && openInNewTab(t.address)}
            className={`relative grid size-8 shrink-0 place-items-center rounded-lg hover:bg-fill touch:size-11 ${t.address === selected ? "bg-fill-strong" : ""}`}
          >
            <ProviderIcon provider={t.provider} />
            {t.status !== "idle" && <span className="absolute right-0 bottom-0"><StatusMark terminal={t} /></span>}
          </button>
        ))}
      </nav>
      <IconButton label={w.settings} onClick={onSettings}><Settings2 size={15} /></IconButton>
    </div>
  );
}
