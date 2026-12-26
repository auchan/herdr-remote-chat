import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { carriesTerminal, terminalOf } from "../lib/drag";
import { w } from "../lib/i18n";
import { openAddresses, type Tab } from "../lib/panes";
import { openInNewTab, openTab, removeTab, reorderTab, selectTab, useStore } from "../lib/store";
import type { Status } from "../lib/types";
import { StatusMark } from "./AgentList";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton } from "./ui";

const URGENT: Status[] = ["blocked", "error", "done", "working"];
/** Long enough not to switch tabs while passing over them. */
const HOVER_MS = 500;

function TabItem({ tab, front, index, dragging, setDragging }: {
  tab: Tab;
  front: boolean;
  index: number;
  dragging: number | null;
  setDragging: (id: number | null) => void;
}) {
  const terminals = useStore((s) => s.terminals);
  const only = useStore((s) => s.space.tabs.length === 1);
  const item = useRef<HTMLLIElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [target, setTarget] = useState(false);
  useEffect(() => {
    if (front) item.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [front]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const open = openAddresses(tab).flatMap((a) => terminals?.find((t) => t.address === a) ?? []);
  const lead = open.find((t) => t.provider) ?? open[0];
  const urgent = URGENT.flatMap((status) => open.find((t) => t.status === status) ?? [])[0];
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setTarget(false);
  };
  return (
    <li
      ref={item}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", lead?.title ?? "");
        setDragging(tab.id);
      }}
      onDragEnd={() => setDragging(null)}
      onDragOver={(e) => {
        const terminal = carriesTerminal(e);
        if (!terminal && (dragging === null || dragging === tab.id)) return;
        e.preventDefault();
        e.stopPropagation();
        setTarget(true);
        // Holding an agent over a tab opens it, to drop on one of its panes.
        if (terminal) timer.current ??= setTimeout(() => selectTab(tab.id), HOVER_MS);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && leave()}
      onDrop={(e) => {
        leave();
        if (dragging === null) return;
        e.preventDefault();
        e.stopPropagation();
        reorderTab(dragging, index);
      }}
      onAuxClick={(e) => e.button === 1 && removeTab(tab.id)}
      className={`group flex h-[29px] shrink-0 items-center rounded-[7px] border pr-1 text-[12.8px] touch:h-10 ${
        front ? "border-line bg-raised" : "border-transparent text-muted hover:bg-fill"} ${target ? "border-accent!" : ""}`}
    >
      <button
        type="button"
        aria-current={front || undefined}
        title={open.map((t) => t.title).join("\n") || w.newTab}
        onClick={() => selectTab(tab.id)}
        className="flex h-full items-center gap-2 pr-1.5 pl-2.5"
      >
        {lead && <ProviderIcon provider={lead.provider} className="size-3.5" />}
        <span className="max-w-44 truncate">{lead?.title ?? w.newTab}</span>
        {urgent && <StatusMark terminal={urgent} />}
      </button>
      {!(only && !lead) && (
        <button
          type="button"
          aria-label={w.closeTab}
          title={w.closeTab}
          onClick={() => removeTab(tab.id)}
          className={`grid size-5 place-items-center rounded text-faint hover:bg-fill hover:text-fg touch:size-8 ${front ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 touch:hidden"}`}
        >
          <X size={12} />
        </button>
      )}
    </li>
  );
}

export function TabBar() {
  const { tabs, active } = useStore((s) => s.space);
  const [dragging, setDragging] = useState<number | null>(null);
  const [target, setTarget] = useState(false);
  return (
    <nav
      aria-label={w.tabs}
      className="flex h-10 shrink-0 items-center gap-1 px-1 touch:h-13"
      onDragOver={(e) => {
        if (!carriesTerminal(e)) return;
        e.preventDefault();
        setTarget(true);
      }}
      onDragLeave={() => setTarget(false)}
      onDrop={(e) => {
        setTarget(false);
        const address = terminalOf(e);
        if (!address) return;
        e.preventDefault();
        openInNewTab(address);
      }}
    >
      <ul className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab, i) => (
          <TabItem key={tab.id} tab={tab} front={tab.id === active} index={i} dragging={dragging} setDragging={setDragging} />
        ))}
      </ul>
      <IconButton label={w.newTab} className={`size-7! touch:size-10! ${target ? "bg-accent/15 text-accent!" : ""}`} onClick={openTab}><Plus size={15} /></IconButton>
    </nav>
  );
}
