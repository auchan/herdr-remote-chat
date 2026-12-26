import { EyeOff, PanelLeft, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { dragTab, draggedTab, endDrag, isOurs, terminalOf } from "../lib/drag";
import { w } from "../lib/i18n";
import { activeTab, openAddresses, panesOf, type Tab } from "../lib/panes";
import { closeWholeTab, frontTab, hideTab, openInNewTab, placeTab, useStore } from "../lib/store";
import type { Status } from "../lib/types";
import { StatusMark } from "./AgentList";
import { MenuItem, PointMenu } from "./Menu";
import { NewMenu } from "./NewSession";
import { ProviderIcon } from "./ProviderIcon";
import { IconButton } from "./ui";

const URGENT: Status[] = ["blocked", "error", "done", "working"];
/** Long enough not to switch tabs while passing over them. */
const HOVER_MS = 500;

/** Where the front tab's foot curves into the panel below. */
const Foot = ({ side }: { side: "left" | "right" }) => (
  <svg viewBox="0 0 9 9" aria-hidden className={`absolute bottom-0 size-[0.5625rem] fill-bg ${side === "left" ? "-left-[0.5625rem]" : "-right-[0.5625rem]"}`}>
    <path d={side === "left" ? "M0 9A9 9 0 0 0 9 0V9Z" : "M0 0A9 9 0 0 0 9 9H0Z"} />
  </svg>
);

function TabItem({ tab, front, only, mark }: {
  tab: Tab;
  front: boolean;
  only: boolean;
  /** The side on which something would be dropped. */
  mark: "left" | "right" | null;
}) {
  const terminals = useStore((s) => s.terminals);
  const item = useRef<HTMLLIElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [menu, setMenu] = useState<[number, number] | null>(null);
  useEffect(() => {
    if (front) item.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [front]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const addresses = openAddresses(tab);
  const open = addresses.flatMap((a) => terminals?.find((t) => t.address === a) ?? []);
  const lead = open.find((t) => t.provider) ?? open[0];
  const urgent = URGENT.flatMap((status) => open.find((t) => t.status === status) ?? [])[0];
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  return (
    <li
      ref={item}
      data-tab={tab.id}
      {...dragTab({ id: tab.id, front, panes: panesOf(tab.layout).length }, addresses)}
      onDragOver={(e) => {
        // Holding something over a tab opens it, to drop on one of its panes.
        if (isOurs(e) && !front && draggedTab()?.id !== tab.id) timer.current ??= setTimeout(() => frontTab(tab.id), HOVER_MS);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && leave()}
      onDrop={leave}
      onAuxClick={(e) => e.button === 1 && closeWholeTab(tab.id)}
      onContextMenu={(e) => {
        if (!open.length) return;
        e.preventDefault();
        setMenu([e.clientX, e.clientY]);
      }}
      className={`group relative flex h-[2.1875rem] shrink-0 items-center gap-[0.4375rem] rounded-t-[0.5625rem] px-[0.8125rem] text-[0.78125rem] touch:h-11 ${
        front ? "bg-bg font-medium" : "text-muted hover:bg-fill"}`}
    >
      {mark && <span className={`pointer-events-none absolute inset-y-1.5 z-10 w-0.5 rounded-full bg-accent ${mark === "left" ? "-left-px" : "-right-px"}`} />}
      {front && <><Foot side="left" /><Foot side="right" /></>}
      <button
        type="button"
        aria-current={front || undefined}
        title={open.map((t) => t.title).join("\n") || w.newTab}
        onClick={() => frontTab(tab.id)}
        className="flex h-full items-center gap-[0.4375rem]"
      >
        {lead && <ProviderIcon provider={lead.provider} className={`size-3.5 ${front ? "" : "opacity-60"}`} />}
        <span className="max-w-[10.625rem] truncate">{lead?.title ?? w.newTab}</span>
        {urgent && <StatusMark terminal={urgent} />}
      </button>
      {front && !(only && !lead) && (
        <button
          type="button"
          aria-label={w.closeTab}
          title={lead ? w.closeTabAbout : w.closeTab}
          onClick={() => closeWholeTab(tab.id)}
          className="-mr-1 grid size-[1.125rem] place-items-center rounded text-faint hover:bg-fill hover:text-fg touch:size-8"
        >
          <X size="0.75rem" />
        </button>
      )}
      {menu && (
        <PointMenu at={menu} onClose={() => setMenu(null)}>
          <MenuItem icon={<X size="0.875rem" className="text-faint" />} title={w.closeTabAbout} onClick={() => (setMenu(null), closeWholeTab(tab.id))}>{w.closeTab}</MenuItem>
          <MenuItem icon={<EyeOff size="0.875rem" className="text-faint" />} title={w.hideTabAbout} onClick={() => (setMenu(null), hideTab(tab.id))}>{w.hideTab}</MenuItem>
        </PointMenu>
      )}
    </li>
  );
}

export function TabBar({ onNewSpace, onShowList }: { onNewSpace: () => void; onShowList?: () => void }) {
  const space = useStore((s) => s.space);
  const spaces = useStore((s) => s.spaces);
  const here = activeTab(space).space;
  const tabs = space.tabs.filter((t) => t.space === here);
  /** Where a drop would go: before this tab, or last. */
  const [before, setBefore] = useState<number | null | undefined>(undefined);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const end = () => setBefore(undefined);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, []);
  const placeAt = (x: number): number | null => {
    const next = [...list.current!.children].find((li) => {
      const { left, width } = li.getBoundingClientRect();
      return x < left + width / 2;
    });
    return next ? Number((next as HTMLElement).dataset.tab) : null;
  };
  return (
    <nav
      aria-label={w.tabs}
      className="flex h-[2.875rem] shrink-0 items-end pr-3 touch:h-14"
      onDragOver={(e) => {
        if (!isOurs(e)) return;
        e.preventDefault();
        setBefore(placeAt(e.clientX));
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setBefore(undefined)}
      onDrop={(e) => {
        setBefore(undefined);
        const moved = draggedTab();
        const address = terminalOf(e);
        if (!moved && !address) return;
        e.preventDefault();
        endDrag();
        const at = placeAt(e.clientX);
        if (moved) placeTab(moved.id, at, moved.front);
        else openInNewTab(address!, at);
      }}
    >
      {onShowList && <IconButton label={w.showList} className="mb-1 size-7! touch:size-10!" onClick={onShowList}><PanelLeft size="0.9375rem" /></IconButton>}
      {/* The padding holds the outer tabs' feet, which would be cut off otherwise. */}
      <ul ref={list} className="flex min-w-0 items-end overflow-x-auto px-[0.6875rem] [scrollbar-width:none]">
        {tabs.map((tab, i) => (
          <TabItem
            key={tab.id}
            tab={tab}
            front={tab.id === space.active}
            only={tabs.length === 1}
            mark={before === tab.id ? "left" : before === null && i === tabs.length - 1 ? "right" : null}
          />
        ))}
      </ul>
      <NewMenu space={spaces.find((s) => s.id === here)} onNewSpace={onNewSpace} className="mb-1 rounded-lg" />
    </nav>
  );
}
