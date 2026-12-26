import { ChevronDown, ChevronRight, Columns2, LoaderCircle, PanelLeft, Plus, Search, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";
import { dragTerminal } from "../lib/drag";
import { markOf, projectOf, providerName, timeAgo } from "../lib/format";
import { w } from "../lib/i18n";
import { useLook } from "../lib/look";
import { activeTab } from "../lib/panes";
import { frontSpace, openBeside, openInNewTab, openTerminal, useStore } from "../lib/store";
import type { Space, Terminal } from "../lib/types";
import { NewMenu } from "./NewSession";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton } from "./ui";

export const needsYou = (t: Terminal) => t.status === "blocked" || t.status === "error";

export function StatusMark({ terminal }: { terminal: Terminal }) {
  const dot = "mx-0.5 block size-[0.4375rem] shrink-0 rounded-full";
  switch (terminal.status) {
    case "working":
      return <LoaderCircle size="0.75rem" className="shrink-0 animate-spin text-warn" aria-label={w.working} />;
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
        className={`flex h-[1.875rem] w-full items-center gap-[0.4375rem] rounded-[0.4375rem] px-2 text-left hover:bg-fill touch:h-auto touch:min-h-14 touch:gap-3 touch:py-2 ${selected ? "bg-fill-strong" : ""}`}
      >
        <ProviderIcon provider={terminal.provider} className="size-4 touch:size-5" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 gap-1.5 text-[0.8125rem] leading-5 touch:text-[0.9375rem]">
            <span className={`max-w-[45%] shrink-0 truncate ${status === "idle" && !selected ? "text-muted" : ""}`}>{projectOf(terminal)}</span>
            {title !== projectOf(terminal) && <span className="min-w-0 truncate text-faint">· {title}</span>}
          </span>
          <span className={`hidden truncate text-[0.8125rem] leading-5 touch:block ${needsYou(terminal) ? "text-blocked" : "text-faint"}`}>{message}</span>
        </span>
        {terminal.statusMs !== undefined && terminal.statusMs > 0 && (
          <span className="shrink-0 text-[0.71875rem] text-faint md:group-hover:invisible md:touch:group-hover:visible">{timeAgo(terminal.statusMs)}</span>
        )}
        <StatusMark terminal={terminal} />
      </button>
      <button
        type="button"
        aria-label={w.openBeside}
        title={w.openBeside}
        onClick={() => openBeside(address)}
        className="absolute top-1 right-7 hidden size-[1.375rem] place-items-center rounded-md text-faint opacity-0 group-hover:opacity-100 hover:bg-fill hover:text-fg focus-visible:opacity-100 md:grid touch:hidden"
      >
        <Columns2 size="0.8125rem" />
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
    <section className="mt-1">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex h-[1.625rem] w-full items-center gap-1.5 rounded-lg px-2 text-[0.71875rem] font-medium text-faint hover:text-fg touch:min-h-11 touch:text-[0.8125rem]"
        >
          <span className={`truncate ${tone}`}>{title}</span>
          {count}
          <Chevron size="0.75rem" className="ml-auto shrink-0" />
        </button>
      </h3>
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

const Heading = ({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) => (
  <h2 className="flex h-[1.875rem] items-center gap-1.5 px-2 text-[0.71875rem] font-medium text-faint touch:h-11 touch:text-[0.8125rem]">
    {children}
    <span className="-mr-1 ml-auto">{action}</span>
  </h2>
);

export function SpaceMark({ space, index }: { space: Space; index: number }) {
  const color = markOf(space.color, index);
  return useLook().marks === "letter" ?
      <span className="grid size-4 shrink-0 place-items-center rounded text-[0.625rem] leading-none font-semibold" style={{ color, background: `color-mix(in srgb, ${color} 18%, transparent)` }}>
        {([...space.name][0] ?? "?").toUpperCase()}
      </span>
    : <span className="size-[0.5625rem] shrink-0 rounded-[3px]" style={{ background: color }} />;
}

const USUAL = ["main", "master"];

function SpaceRow({ space, index, selected, onClick }: { space: Space; index: number; selected: boolean; onClick: () => void }) {
  const terminals = useStore((s) => s.terminals)?.filter((t) => t.space === space.id) ?? [];
  const branch = terminals.find((t) => t.branch)?.branch;
  const waiting = terminals.find(needsYou);
  return (
    <li className="group relative">
      <button
        type="button"
        aria-current={selected || undefined}
        title={space.folder}
        onClick={onClick}
        className={`flex h-[1.875rem] w-full items-center gap-[0.5625rem] rounded-[0.4375rem] px-2 text-left text-[0.8125rem] hover:bg-fill touch:h-11 touch:pr-12 touch:text-[0.9375rem] ${selected ? "bg-fill-strong" : ""}`}
      >
        <SpaceMark space={space} index={index} />
        <span className="min-w-0 truncate">{space.name}</span>
        <span className="ml-auto flex min-w-0 shrink-[2] items-center gap-1.5 text-[0.71875rem] text-faint group-hover:invisible touch:visible!">
          {branch && !USUAL.includes(branch) && <span className="truncate">{branch}</span>}
          {waiting && <StatusMark terminal={waiting} />}
        </span>
      </button>
      <NewMenu space={space} className="absolute top-px right-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 touch:opacity-100" />
    </li>
  );
}

function SpaceList({ spaces, current, onPick, onNew }: { spaces: Space[]; current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const machines = [...new Set(spaces.map((s) => s.machine))];
  return (
    <section className="pb-2">
      <Heading action={<IconButton label={w.newSpace} className="size-6! rounded-md! touch:size-10!" onClick={onNew}><Plus size="0.875rem" /></IconButton>}>{w.spaces}</Heading>
      {machines.map((machine) => (
        <div key={machine}>
          {machines.length > 1 && <h3 className="flex h-[1.625rem] items-center px-2 text-[0.6875rem] text-faint touch:text-[0.8125rem]">{machine ?? w.thisComputer}</h3>}
          <ul>
            {spaces.map((s, i) => s.machine === machine && <SpaceRow key={s.id} space={s} index={i} selected={s.id === current} onClick={() => onPick(s.id)} />)}
          </ul>
        </div>
      ))}
    </section>
  );
}

export function AgentList({ onSettings, onCollapse, onNewSpace }: { onSettings: () => void; onCollapse: () => void; onNewSpace: () => void }) {
  const terminals = useStore((s) => s.terminals);
  const spaces = useStore((s) => s.spaces);
  const wide = useStore((s) => s.wide);
  const front = useStore((s) => activeTab(s.space).space);
  const selected = useStore((s) => s.selected);
  const coreError = useStore((s) => s.coreError);
  const online = useStore((s) => s.connection === "online");
  const [search, setSearch] = useState("");
  // Without tabs, a space narrows the list down.
  const [only, setOnly] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (...texts: string[]) => words.every((word) => texts.some((text) => text.toLowerCase().includes(word)));
  const nameOf = (id: string | null) => spaces.find((s) => s.id === id)?.name ?? "";
  const filter = !wide && spaces.some((s) => s.id === only) ? only : null;
  const listed = (t: Terminal) => (!filter || t.space === filter) && matches(t.title, t.cwd, providerName(t.provider), nameOf(t.space));
  const agents = useAgents().filter(listed);
  const shells = terminals?.filter((t) => !t.provider && listed(t)) ?? [];
  const foundSpaces = spaces.filter((s) => matches(s.name, s.folder) || agents.some((t) => t.space === s.id));
  const row = (t: Terminal) => <Row key={t.address} terminal={t} selected={t.address === selected} />;
  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-1.5 pt-[0.6875rem] pr-2 pb-[0.4375rem] pl-2.5 touch:pt-[max(0.5rem,env(safe-area-inset-top))]">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[0.4375rem] bg-fill px-2 text-faint focus-within:ring-1 focus-within:ring-accent touch:h-10 touch:px-3">
          <Search size="0.8125rem" className="shrink-0" />
          <input
            type="search"
            aria-label={w.search}
            placeholder={w.search}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setSearch("")}
            className="min-w-0 flex-1 bg-transparent text-[0.78125rem] text-fg outline-none placeholder:text-faint touch:text-base"
          />
        </label>
        <IconButton label={w.hideList} className="hidden size-[1.625rem]! md:grid touch:size-10!" onClick={onCollapse}><PanelLeft size="0.9375rem" /></IconButton>
      </header>
      <nav aria-label={w.agents} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {coreError && <p className="mx-2 my-2 text-sm text-bad">{w.coreError(coreError)}</p>}
        {terminals === null && !coreError && <p className="px-2 py-2 text-sm text-faint">{w.connecting}</p>}
        {terminals && !coreError && (
          <SpaceList
            spaces={foundSpaces}
            current={wide ? front : filter}
            onPick={(id) => (wide ? frontSpace(id) : setOnly(id === filter ? null : id))}
            onNew={onNewSpace}
          />
        )}
        {terminals?.length === 0 && !coreError && <p className="px-2 py-2 text-sm text-muted">{w.noTerminals}</p>}
        {agents.length > 0 && <Heading>{w.agents}<span className="font-normal">{agents.length}</span></Heading>}
        {SECTIONS.map(({ title, tone, has }) => {
          const list = agents.filter(has);
          return list.length > 0 && <Group key={title} title={title} tone={tone} count={list.length}>{list.map(row)}</Group>;
        })}
        {shells.length > 0 && <Group title={w.plainTerminals(shells.length)} startOpen={false}>{shells.map(row)}</Group>}
        {words.length > 0 && !agents.length && !shells.length && !foundSpaces.length && <p className="px-2 py-2 text-sm text-faint">{w.nothingFound}</p>}
      </nav>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line py-1 pr-2 pl-4 text-[0.75rem] text-muted touch:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
        <span className={`size-1.5 rounded-full ${online ? "bg-good" : "bg-faint"}`} />
        <span className="min-w-0 flex-1 truncate">{online ? w.phases.online : w.connecting}</span>
        <IconButton label={w.settings} onClick={onSettings}><Settings2 size="0.9375rem" /></IconButton>
      </footer>
    </div>
  );
}

/** The list folded to its icons. */
export function AgentRail({ onSettings, onExpand }: { onSettings: () => void; onExpand: () => void }) {
  const selected = useStore((s) => s.selected);
  const spaces = useStore((s) => s.spaces);
  const front = useStore((s) => activeTab(s.space).space);
  const agents = useAgents();
  const cell = (on: boolean) => `relative grid size-8 shrink-0 place-items-center rounded-lg hover:bg-fill touch:size-11 ${on ? "bg-fill-strong" : ""}`;
  return (
    <div className="flex h-full flex-col items-center gap-1 py-1.5">
      <IconButton label={w.showList} onClick={onExpand}><PanelLeft size="0.9375rem" /></IconButton>
      <nav aria-label={w.agents} className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto">
        {spaces.map((s, i) => (
          <button key={s.id} type="button" aria-label={s.name} title={s.name} aria-current={s.id === front || undefined} onClick={() => frontSpace(s.id)} className={cell(s.id === front)}>
            <SpaceMark space={s} index={i} />
          </button>
        ))}
        {spaces.length > 0 && <hr className="my-1 w-5 shrink-0 border-line" />}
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
            className={cell(t.address === selected)}
          >
            <ProviderIcon provider={t.provider} />
            {t.status !== "idle" && <span className="absolute right-0 bottom-0"><StatusMark terminal={t} /></span>}
          </button>
        ))}
      </nav>
      <IconButton label={w.settings} onClick={onSettings}><Settings2 size="0.9375rem" /></IconButton>
    </div>
  );
}
