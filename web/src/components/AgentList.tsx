import { ChevronDown, ChevronRight, Columns2, Monitor, PanelLeft, Plus, Search, Server, Settings } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { dragTerminal } from "../lib/drag";
import { markOf, projectOf, providerName, timeAgo } from "../lib/format";
import { w } from "../lib/i18n";
import { useLook } from "../lib/look";
import { activeTab } from "../lib/panes";
import { frontSpace, openBeside, openInNewTab, openTerminal, useStore } from "../lib/store";
import type { Space, Terminal } from "../lib/types";
import { NewMenu } from "./NewSession";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton, Spinner } from "./ui";

export const needsYou = (t: Terminal) => t.status === "blocked" || t.status === "error";

export function StatusMark({ terminal }: { terminal: Terminal }) {
  const dot = "mx-0.5 block size-[0.4375rem] shrink-0 rounded-full";
  switch (terminal.status) {
    case "working":
      return <Spinner className="text-warn" label={w.working} />;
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
        data-agent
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
        {address.includes("/") && <span className="max-w-16 shrink-0 truncate text-[0.625rem] text-faint">{address.split("/")[0]}</span>}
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

const SECTIONS: { title: () => string; tone?: string; has: (t: Terminal) => boolean }[] = [
  { title: () => w.needsYou, tone: "text-blocked", has: needsYou },
  { title: () => w.done, tone: "text-done", has: (t) => t.status === "done" },
  { title: () => w.working, tone: "text-warn", has: (t) => t.status === "working" },
  { title: () => w.idle, has: (t) => !needsYou(t) && t.status !== "done" && t.status !== "working" },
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

/** Theme colours can be too pale under a letter, so there Herdr has one strong colour per hue. */
const STRONG: Record<string, string> = {
  "var(--ansi6)": "#1b8a7e", "var(--ansi3)": "#c8653a", "var(--ansi4)": "#3f74d9",
  "var(--ansi5)": "#7461e0", "var(--ansi2)": "#2f8f55", "var(--ansi1)": "#c24f84",
};

export function SpaceMark({ space, index }: { space: Space; index: number }) {
  const color = markOf(space.color, index);
  return useLook().marks === "letter" ?
      <span className="grid size-[1.125rem] shrink-0 place-items-center rounded-[0.3125rem] text-[0.65625rem] leading-none font-bold text-white" style={{ background: STRONG[color] ?? color }}>
        {([...space.name][0] ?? "?").toUpperCase()}
      </span>
    : <span className="grid w-[0.9375rem] shrink-0 place-items-center">
        <span className="size-[0.5625rem] rounded-[0.1875rem]" style={{ background: color }} />
      </span>;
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
        <span className={`min-w-0 truncate ${selected ? "" : "text-muted"}`}>{space.name}</span>
        <span className="ml-auto flex min-w-0 shrink-[2] items-center gap-1.5 text-[0.71875rem] text-faint group-hover:invisible touch:visible!">
          {branch && !USUAL.includes(branch) && <span className="truncate">{branch}</span>}
          {waiting && <StatusMark terminal={waiting} />}
        </span>
      </button>
      <NewMenu space={space} className="absolute top-px right-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 touch:opacity-100" />
    </li>
  );
}

/** A computer's spaces under its name. It stays when it has none, so that one can be started there. */
function MachineSpaces({ name, searching, onNewSpace, children }: { name: string | null; searching: boolean; onNewSpace: () => void; children: ReactNode }) {
  const state = useStore((s) => (name ? s.machines.find((m) => m.name === name)?.state : "connected"));
  const key = `folded:${name ?? ""}`;
  const [saved, setFolded] = useState(() => localStorage.getItem(key) !== null);
  const folded = saved && !searching;
  const fold = () => {
    if (saved) localStorage.removeItem(key);
    else localStorage.setItem(key, "1");
    setFolded(!saved);
  };
  const Icon = name ? Server : Monitor;
  const Chevron = folded ? ChevronRight : ChevronDown;
  const connected = state === "connected";
  return (
    <div>
      <h3 className="relative">
        <button
          type="button"
          aria-expanded={!folded}
          title={name && state === "needs_login" ? w.machineLogin(name) : undefined}
          onClick={fold}
          className="flex h-[1.625rem] w-full items-center gap-[0.4375rem] rounded-[0.4375rem] px-2 text-[0.6875rem] text-faint hover:bg-fill touch:min-h-11 touch:text-[0.8125rem]"
        >
          <Icon size="0.8125rem" strokeWidth={1.5} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{name ?? w.thisComputer}</span>
          {state && !connected && <span className="shrink-0">{w.machineStates[state] ?? state}</span>}
          {connected && <span className="w-5 shrink-0 touch:w-10" />}
          {state && <span className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-good" : "bg-faint"}`} />}
          <Chevron size="0.75rem" className="shrink-0" />
        </button>
        {connected && (
          <IconButton
            label={name ? w.newSpaceOn(name) : w.newSpace}
            className="absolute! top-1/2 right-[2.125rem] size-5! -translate-y-1/2 rounded-md! text-faint! hover:text-fg! touch:size-10!"
            onClick={onNewSpace}
          >
            <Plus size="0.75rem" />
          </IconButton>
        )}
      </h3>
      {!folded && children}
    </div>
  );
}

type SpaceListProps = { spaces: Space[]; searching: boolean; current: string | null; onPick: (id: string) => void; onNewSpace: (machine: string | null) => void };

function SpaceList({ spaces, searching, current, onPick, onNewSpace }: SpaceListProps) {
  const machines = useStore((s) => s.machines);
  const others = [...new Set([...machines.map((m) => m.name), ...spaces.flatMap((s) => s.machine ?? [])])].sort();
  return [null, ...others].map((machine) => {
    const mine = spaces.some((s) => s.machine === machine);
    if (!mine && searching) return null;
    const list = mine && (
      <ul key={machine}>
        {spaces.map((s, i) => s.machine === machine && <SpaceRow key={s.id} space={s} index={i} selected={s.id === current} onClick={() => onPick(s.id)} />)}
      </ul>
    );
    if (!others.length) return list;
    const up = !machine || machines.some((m) => m.name === machine && m.state === "connected");
    return (
      <MachineSpaces key={machine} name={machine} searching={searching} onNewSpace={() => onNewSpace(machine)}>
        {list || (up && (
          <button
            type="button"
            onClick={() => onNewSpace(machine)}
            className="flex h-7 w-full items-center gap-[0.4375rem] rounded-[0.4375rem] px-2 text-[0.75rem] text-faint hover:bg-fill hover:text-fg touch:h-11 touch:text-[0.875rem]"
          >
            <Plus size="0.75rem" className="shrink-0" />
            <span className="truncate">{w.newSpaceThere}</span>
          </button>
        ))}
      </MachineSpaces>
    );
  });
}

const SHARE = "spaces-share";
/** The least either list gets, in rem: Herdr's 90 px. */
const LEAST = 5.625;

/** The spaces above the agents, half each unless moved, like in Herdr. Too little room for two on a phone, where they scroll as one. */
function Lists({ split, spaces, agents }: { split: boolean; spaces: [ReactNode, ReactNode]; agents: [ReactNode, ReactNode] }) {
  const [share, setShare] = useState(() => {
    const saved = Number(localStorage.getItem(SHARE));
    return saved > 0 && saved < 1 ? saved : 0.5;
  });
  const box = useRef<HTMLDivElement>(null);
  const move = (to: number) => {
    const least = Math.min(0.5, (LEAST * parseFloat(getComputedStyle(document.documentElement).fontSize)) / box.current!.clientHeight);
    const next = Math.min(1 - least, Math.max(least, to));
    localStorage.setItem(SHARE, String(next));
    setShare(next);
  };
  if (!split)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <section className="pb-2">{spaces}</section>
        <section className="-mx-2 border-t border-line px-2 pt-1.5">{agents}</section>
      </div>
    );
  const part = ([heading, list]: [ReactNode, ReactNode], grow: number, className = "") => (
    <section style={{ flexGrow: grow, minHeight: `min(${LEAST}rem, 50%)` }} className="flex basis-0 flex-col">
      <div className={`shrink-0 px-2 ${className}`}>{heading}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">{list}</div>
    </section>
  );
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      {part(spaces, share)}
      <div
        role="separator"
        tabIndex={0}
        aria-label={w.resizeLists}
        aria-orientation="horizontal"
        aria-valuenow={Math.round(share * 100)}
        className="relative z-10 h-px shrink-0 cursor-row-resize touch-none bg-line transition-colors after:absolute after:inset-x-0 after:-top-1 after:h-2 hover:bg-accent active:bg-accent touch:after:-top-2.5 touch:after:h-5"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const all = box.current!.getBoundingClientRect();
          move((e.clientY - all.top) / all.height);
        }}
        onDoubleClick={() => move(0.5)}
        onKeyDown={(e) => {
          const by = { ArrowUp: -0.05, ArrowDown: 0.05 }[e.key];
          if (!by) return;
          e.preventDefault();
          move(share + by);
        }}
      />
      {part(agents, 1 - share, "pt-1.5")}
    </div>
  );
}

export function AgentList({ onSettings, onCollapse, onNewSpace }: { onSettings: () => void; onCollapse: () => void; onNewSpace: (machine: string | null) => void }) {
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
      <nav aria-label={w.agents} className="flex min-h-0 flex-1 flex-col">
        {coreError ? <p className="mx-4 my-2 text-sm text-bad">{w.coreError(coreError)}</p>
        : terminals === null ? <p className="px-4 py-2 text-sm text-faint">{w.connecting}</p>
        : <Lists
            split={wide}
            spaces={[
              <Heading key="heading" action={<IconButton label={w.newSpace} className="size-6! rounded-md! touch:size-10!" onClick={() => onNewSpace(null)}><Plus size="0.875rem" /></IconButton>}>{w.spaces}</Heading>,
              <SpaceList
                key="list"
                spaces={foundSpaces}
                searching={words.length > 0}
                current={wide ? front : filter}
                onNewSpace={onNewSpace}
                onPick={(id) => (wide ? frontSpace(id) : setOnly(id === filter ? null : id))}
              />,
            ]}
            agents={[
              <Heading key="heading">{w.agents}{agents.length > 0 && <span className="font-normal">{agents.length}</span>}</Heading>,
              <div key="list">
                {terminals.length === 0 && <p className="px-2 py-2 text-sm text-muted">{w.noTerminals}</p>}
                {SECTIONS.map(({ title, tone, has }, i) => {
                  const list = agents.filter(has);
                  return list.length > 0 && <Group key={i} title={title()} tone={tone} count={list.length}>{list.map(row)}</Group>;
                })}
                {shells.length > 0 && <Group title={w.plainTerminals(shells.length)} startOpen={false}>{shells.map(row)}</Group>}
                {words.length > 0 && !agents.length && !shells.length && !foundSpaces.length && <p className="px-2 py-2 text-sm text-faint">{w.nothingFound}</p>}
              </div>,
            ]}
          />}
      </nav>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line py-1 pr-2 pl-4 text-[0.75rem] text-muted touch:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
        <span className={`size-1.5 rounded-full ${online ? "bg-good" : "bg-faint"}`} />
        <span className="min-w-0 flex-1 truncate">{online ? w.phases.online : w.connecting}</span>
        <IconButton label={w.settings} onClick={onSettings}><Settings size="0.9375rem" /></IconButton>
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
      <IconButton label={w.settings} onClick={onSettings}><Settings size="0.9375rem" /></IconButton>
    </div>
  );
}
