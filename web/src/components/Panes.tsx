import { type CSSProperties, useEffect, useRef, useState } from "react";
import { carriesTerminal, draggedAddress, terminalOf } from "../lib/drag";
import { projectOf } from "../lib/format";
import { w } from "../lib/i18n";
import { arrange, openAddresses, type Rect, type Side, type Split, type Tab } from "../lib/panes";
import { dropTerminal, focusPane, openTerminal, removePane, resizePanes, useStore } from "../lib/store";
import { StatusMark, useAgents } from "./AgentList";
import { ChatView, PaneButtons } from "./ChatView";
import { ProviderIcon } from "./ProviderIcon";
import { Button } from "./ui";

const percent = (n: number) => `${n * 100}%`;
const place = ({ x, y, w: width, h }: Rect): CSSProperties => ({
  left: percent(x), top: percent(y), width: percent(width), height: percent(h),
});

function Divider({ split, rect, box }: { split: Split; rect: Rect; box: React.RefObject<HTMLDivElement | null> }) {
  const row = split.dir === "row";
  const line: Rect = row ? { ...rect, x: rect.x + rect.w * split.ratio, w: 0 } : { ...rect, y: rect.y + rect.h * split.ratio, h: 0 };
  const step = (key: string) => (key === (row ? "ArrowLeft" : "ArrowUp") ? -0.05 : key === (row ? "ArrowRight" : "ArrowDown") ? 0.05 : 0);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={w.resizePanes}
      aria-orientation={row ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(split.ratio * 100)}
      aria-valuemin={15}
      aria-valuemax={85}
      style={place(line)}
      className={`absolute z-10 touch-none before:absolute before:rounded-full before:transition-colors hover:before:bg-accent active:before:bg-accent ${
        row ? "cursor-col-resize before:inset-y-3 before:-left-px before:w-0.5" : "cursor-row-resize before:inset-x-3 before:-top-px before:h-0.5"
      } after:absolute ${row ? "after:inset-y-0 after:-left-1 after:w-2 touch:after:-left-2 touch:after:w-4" : "after:inset-x-0 after:-top-1 after:h-2 touch:after:-top-2 touch:after:h-4"}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const all = box.current!.getBoundingClientRect();
        const at = row ? (e.clientX - all.left) / all.width : (e.clientY - all.top) / all.height;
        resizePanes(split.id, row ? (at - rect.x) / rect.w : (at - rect.y) / rect.h);
      }}
      onDoubleClick={() => resizePanes(split.id, 0.5)}
      onKeyDown={(e) => {
        if (!step(e.key)) return;
        e.preventDefault();
        resizePanes(split.id, split.ratio + step(e.key));
      }}
    />
  );
}

/** A pane without a terminal: pick one that isn't open yet. */
function EmptyPane({ id }: { id: number }) {
  const open = useStore((s) => s.space).tabs.flatMap(openAddresses);
  const agents = useAgents().filter((t) => !open.includes(t.address));
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-9 shrink-0 items-center justify-end border-b border-line px-1.5 touch:h-12"><PaneButtons id={id} /></header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto mt-[12%] max-w-sm">
          <p className="px-2.5 pb-2 text-[13px] text-faint">{agents.length ? w.chooseAgent : w.allOpen}</p>
          {agents.map((t) => (
            <button
              key={t.address}
              type="button"
              onClick={() => {
                focusPane(id);
                openTerminal(t.address);
              }}
              className="flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] hover:bg-fill touch:min-h-12"
            >
              <ProviderIcon provider={t.provider} />
              <span className="min-w-0 flex-1 truncate">{projectOf(t)} <span className="text-faint">· {t.title}</span></span>
              <StatusMark terminal={t} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const HALVES: Record<Side, string> = {
  center: "inset-0",
  left: "inset-y-0 left-0 w-1/2",
  right: "inset-y-0 right-0 w-1/2",
  top: "inset-x-0 top-0 h-1/2",
  bottom: "inset-x-0 bottom-0 h-1/2",
};

/** Near an edge: beside the pane there. */
function sideAt(e: React.DragEvent): Side {
  const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - left) / width;
  const y = (e.clientY - top) / height;
  const [distance, side] = ([[x, "left"], [1 - x, "right"], [y, "top"], [1 - y, "bottom"]] as [number, Side][]).sort((a, b) => a[0] - b[0])[0]!;
  return distance < 0.25 ? side : "center";
}

function TabPanes({ tab, front }: { tab: Tab; front: boolean }) {
  const terminals = useStore((s) => s.terminals);
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<{ pane: number; side: Side } | null>(null);
  useEffect(() => {
    const end = () => setOver(null);
    window.addEventListener("dragend", end);
    return () => window.removeEventListener("dragend", end);
  }, []);
  const { panes, splits } = arrange(tab.layout);
  // Panes are siblings whatever the splits, in a steady order, so that splitting never rebuilds a chat.
  const sorted = panes.toSorted(([a], [b]) => a.id - b.id);
  return (
    // Tabs behind stay in the page and keep their scroll positions.
    <div ref={box} className={`absolute inset-0 ${front ? "" : "invisible"}`}>
      {sorted.map(([pane, rect]) => {
        const terminal = terminals?.find((t) => t.address === pane.address);
        const active = pane.id === tab.focused;
        const covered = tab.zoomed && !active;
        return (
          <section
            key={pane.id}
            aria-label={terminal?.title ?? w.chooseAgent}
            style={place(tab.zoomed && active ? { x: 0, y: 0, w: 1, h: 1 } : rect)}
            data-active={active || undefined}
            className={`group/pane absolute p-[3px] ${covered ? "invisible" : ""}`}
            onPointerDownCapture={() => focusPane(pane.id)}
            onFocusCapture={() => focusPane(pane.id)}
            onDragOver={(e) => {
              if (!carriesTerminal(e) || (pane.address !== null && draggedAddress() === pane.address)) return;
              e.preventDefault();
              const side = pane.address === null ? "center" : sideAt(e);
              if (over?.pane !== pane.id || over.side !== side) setOver({ pane: pane.id, side });
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const address = terminalOf(e);
              if (!address) return;
              e.preventDefault();
              dropTerminal(address, pane.id, sideAt(e));
            }}
          >
            <div className={`@container relative h-full overflow-hidden rounded-[10px] border bg-bg ${active && panes.length > 1 ? "border-accent" : "border-line"}`}>
              {terminal ? <ChatView key={terminal.address} terminal={terminal} pane={pane.id} />
              : pane.address === null ? <EmptyPane id={pane.id} />
              : terminals === null ? <p className="grid h-full place-content-center text-sm text-faint">{w.connecting}</p>
              : <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
                  <p>{w.terminalGone}</p>
                  <Button onClick={() => removePane(pane.id)}>{w.closePane}</Button>
                </div>}
              {over?.pane === pane.id && (
                <div className={`pointer-events-none absolute z-20 rounded-[9px] border-2 border-accent bg-accent/15 ${HALVES[over.side]}`} />
              )}
            </div>
          </section>
        );
      })}
      {front && !tab.zoomed && splits.map(([split, rect]) => <Divider key={split.id} split={split} rect={rect} box={box} />)}
    </div>
  );
}

export function Panes() {
  const { tabs, active } = useStore((s) => s.space);
  return (
    <div className="relative min-h-0 flex-1">
      {tabs.map((tab) => <TabPanes key={tab.id} tab={tab} front={tab.id === active} />)}
    </div>
  );
}
