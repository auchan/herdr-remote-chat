import { ChevronRight, LoaderCircle, Settings2, Terminal as TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { projectOf, providerName, timeAgo } from "../lib/format";
import { w } from "../lib/i18n";
import { openTerminal, useStore } from "../lib/store";
import type { Terminal } from "../lib/types";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton } from "./ui";

function StatusMark({ terminal }: { terminal: Terminal }) {
  switch (terminal.status) {
    case "working":
      return <LoaderCircle size={14} className="animate-spin text-faint" aria-label={w.working} />;
    case "blocked":
      return <span className="size-2 rounded-full bg-warn" role="img" aria-label={w.waiting} />;
    case "error":
      return <span className="size-2 rounded-full bg-bad" role="img" aria-label={w.failed} />;
    default:
      return terminal.statusMs ? <span className="text-xs text-faint">{timeAgo(terminal.statusMs)}</span> : null;
  }
}

function Row({ terminal, selected, showProject }: { terminal: Terminal; selected: boolean; showProject?: boolean }) {
  const waiting = terminal.status === "blocked" || terminal.status === "error";
  const detail = [showProject && projectOf(terminal), terminal.statusMsg?.replace(/[*`#]+/g, "")].filter(Boolean).join(" · ");
  return (
    <li>
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => openTerminal(terminal.address)}
        className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-fill touch:py-3 ${selected ? "bg-fill" : ""}`}
      >
        <ProviderIcon provider={terminal.provider} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`min-w-0 flex-1 truncate text-[14.5px] leading-snug ${waiting ? "font-semibold" : "font-medium"}`}>{terminal.title}</span>
            <StatusMark terminal={terminal} />
          </span>
          <span className={`block truncate text-[13px] leading-snug ${waiting ? "text-warn" : "text-muted"}`}>
            {detail || providerName(terminal.provider)}
          </span>
        </span>
      </button>
    </li>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-5 first:mt-1">
      <h2 className="truncate px-2.5 pb-1 text-[13px] text-faint">{title}</h2>
      <ul>{children}</ul>
    </section>
  );
}

export function AgentList({ selected, onSettings }: { selected: string | null; onSettings: () => void }) {
  const terminals = useStore((s) => s.terminals);
  const coreError = useStore((s) => s.coreError);
  const [showShells, setShowShells] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const agents = terminals?.filter((t) => t.provider) ?? [];
  const shells = terminals?.filter((t) => !t.provider) ?? [];
  const waiting = agents.filter((t) => t.status === "blocked" || t.status === "error");
  const projects = Map.groupBy(agents.filter((t) => !waiting.includes(t)), projectOf);
  const row = (t: Terminal, showProject = false) => (
    <Row key={t.address} terminal={t} selected={t.address === selected} showProject={showProject} />
  );
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between pt-[max(0.625rem,env(safe-area-inset-top))] pr-2.5 pb-1 pl-5">
        <h1 className="text-lg font-semibold">{w.agents}</h1>
        <IconButton label={w.settings} onClick={onSettings}><Settings2 size={18} /></IconButton>
      </header>
      <nav aria-label={w.agents} className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {coreError && <p className="mx-2.5 my-2 text-sm text-bad">{w.coreError(coreError)}</p>}
        {terminals === null && !coreError && <p className="px-2.5 py-2 text-sm text-faint">{w.connecting}</p>}
        {terminals?.length === 0 && !coreError && (
          <p className="px-2.5 py-2 text-sm text-muted">{w.noTerminals}</p>
        )}
        {waiting.length > 0 && <Group title={w.needsYou}>{waiting.map((t) => row(t, true))}</Group>}
        {[...projects].map(([project, list]) => <Group key={project} title={project}>{list.map((t) => row(t))}</Group>)}
        {shells.length > 0 && (
          <section className="mt-5">
            <button
              type="button"
              aria-expanded={showShells}
              onClick={() => setShowShells(!showShells)}
              className="flex min-h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-faint hover:text-fg touch:min-h-11"
            >
              <TerminalIcon size={14} />
              {w.plainTerminals(shells.length)}
              <ChevronRight size={14} className={`transition-transform ${showShells ? "rotate-90" : ""}`} />
            </button>
            {showShells && <ul>{shells.map((t) => row(t, true))}</ul>}
          </section>
        )}
      </nav>
    </div>
  );
}
