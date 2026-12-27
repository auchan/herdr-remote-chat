import { type CSSProperties, useEffect, useRef, useState } from "react";
import { draggedAddress, draggedTab, endDrag, isOurs, terminalOf } from "../lib/drag";
import { projectOf } from "../lib/format";
import { w } from "../lib/i18n";
import { useLook } from "../lib/look";
import { arrange, MAX_PANES, openAddresses, type Rect, type Side, type Split, type Tab } from "../lib/panes";
import { dropTerminal, focusPane, mergeTab, removePane, resizePanes, useStore } from "../lib/store";
import { StatusMark, useAgents } from "./AgentList";
import { ChatView, PaneButtons } from "./ChatView";
import { MenuItem } from "./Menu";
import { Choices } from "./NewSession";
import { ProviderIcon } from "./ProviderIcon";
import { Button } from "./ui";

const percent = (n: number) => `${n * 100}%`;
const place = ({ x, y, w: width, h }: Rect): CSSProperties => ({
  left: percent(x), top: percent(y), width: percent(width), height: percent(h),
});

const RADIUS = "0.6875rem";
/** Without gaps only the corners of the whole sheet are round, which would cut off a pane's square edge there. */
function cornersOf({ x, y, w: width, h }: Rect): string {
  const [left, top, right, bottom] = [x < 0.001, y < 0.001, x + width > 0.999, y + h > 0.999];
  return [top && left, top && right, bottom && right, bottom && left].map((round) => (round ? RADIUS : "0")).join(" ");
}

function Divider({ split, rect, box, line: drawn }: { line: boolean; split: Split; rect: Rect; box: React.RefObject<HTMLDivElement | null> }) {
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
      className={`absolute z-10 touch-none before:absolute before:transition-colors hover:before:bg-accent active:before:bg-accent ${drawn ? "before:bg-line" : ""} ${
        row ? "cursor-col-resize before:inset-y-0 before:left-0 before:w-px" : "cursor-row-resize before:inset-x-0 before:top-0 before:h-px"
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

/** A pane without a terminal: start something in it, or show an agent that isn't open yet. */
function EmptyPane({ tab, id }: { tab: Tab; id: number }) {
  const space = useStore((s) => s.spaces).find((s) => s.id === tab.space);
  const open = useStore((s) => s.space).tabs.flatMap(openAddresses);
  const agents = useAgents().filter((t) => !open.includes(t.address));
  return (
    <div className="flex h-full flex-col">
      <header className="group/head flex h-8 shrink-0 items-center justify-end px-1.5 touch:h-12">
        <span className="flex opacity-0 group-hover/head:opacity-100 has-focus-visible:opacity-100 touch:opacity-100"><PaneButtons id={id} /></span>
      </header>
      <div className="flex min-h-0 flex-1 overflow-y-auto p-4 pb-12">
        <div className="m-auto min-w-40 max-w-[min(100%,24rem)]">
          {space && <Choices space={space} into={{ tab: tab.id, pane: id }} />}
          {agents.length > 0 && <p className="px-2 pt-2 pb-1 text-[0.71875rem] font-medium text-faint">{w.showRunning}</p>}
          {agents.map((t) => (
            <MenuItem
              key={t.address}
              icon={<ProviderIcon provider={t.provider} className="size-3.5" />}
              note={<StatusMark terminal={t} />}
              onClick={() => dropTerminal(t.address, id, "center")}
            >
              {projectOf(t)} <span className="text-faint">· {t.title}</span>
            </MenuItem>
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

/** Near an edge: beside the pane there. A tab always goes beside, it can't trade places with a pane. */
function sideAt(e: React.DragEvent): Side {
  const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - left) / width;
  const y = (e.clientY - top) / height;
  const [distance, side] = ([[x, "left"], [1 - x, "right"], [y, "top"], [1 - y, "bottom"]] as [number, Side][]).sort((a, b) => a[0] - b[0])[0]!;
  return distance < 0.25 || draggedTab() ? side : "center";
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
  const { gaps } = useLook();
  const { panes, splits } = arrange(tab.layout);
  // Panes are siblings whatever the splits, in a steady order, so that splitting never rebuilds a chat.
  const sorted = panes.toSorted(([a], [b]) => a.id - b.id);
  return (
    // Tabs behind stay in the page and keep their scroll positions.
    <div ref={box} className={`absolute ${front ? "" : "invisible"}`} style={{ inset: -gaps / 2 }}>
      {sorted.map(([pane, rect]) => {
        const terminal = terminals?.find((t) => t.address === pane.address);
        const active = pane.id === tab.focused;
        const covered = tab.zoomed && !active;
        return (
          <section
            key={pane.id}
            aria-label={terminal?.title ?? w.chooseAgent}
            style={{ ...place(tab.zoomed && active ? { x: 0, y: 0, w: 1, h: 1 } : rect), padding: gaps / 2 }}
            data-active={active || undefined}
            className={`group/pane absolute ${covered ? "invisible" : ""}`}
            onPointerDownCapture={() => focusPane(pane.id)}
            onFocusCapture={() => focusPane(pane.id)}
            onDragOver={(e) => {
              if (!isOurs(e) || (pane.address !== null && draggedAddress() === pane.address)) return;
              const moved = draggedTab();
              const room = MAX_PANES - panes.length + (pane.address === null ? 1 : 0);
              if (moved && (moved.id === tab.id || moved.panes > room)) return;
              e.preventDefault();
              const side = pane.address === null ? "center" : sideAt(e);
              if (over?.pane !== pane.id || over.side !== side) setOver({ pane: pane.id, side });
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(null)}
            onDrop={(e) => {
              setOver(null);
              const moved = draggedTab();
              const address = terminalOf(e);
              if (!moved && !address) return;
              e.preventDefault();
              const side = sideAt(e);
              endDrag();
              if (moved) mergeTab(moved.id, pane.id, side);
              else dropTerminal(address!, pane.id, side);
            }}
          >
            <div className={`@container relative h-full overflow-hidden bg-bg ${gaps ? "rounded-[0.6875rem]" : ""}`}>
              {terminal ? <ChatView key={terminal.address} terminal={terminal} pane={pane.id} />
              : pane.address === null ? <EmptyPane tab={tab} id={pane.id} />
              : terminals === null ? <p className="grid h-full place-content-center text-sm text-faint">{w.connecting}</p>
              : <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
                  <p>{w.terminalGone}</p>
                  <Button onClick={() => removePane(pane.id)}>{w.closePane}</Button>
                </div>}
              {/* The pane in use has an edge, the others a veil. */}
              {gaps > 0 && <span className="pointer-events-none absolute inset-0 z-10 rounded-[0.6875rem] border border-line" />}
              {panes.length > 1 && !tab.zoomed && (
                <span style={{ borderRadius: gaps ? RADIUS : cornersOf(rect) }} className={`pointer-events-none absolute inset-0 z-10 ${active ? "border border-accent" : "bg-side/15"}`} />
              )}
              {over?.pane === pane.id && (
                <div className={`pointer-events-none absolute z-20 rounded-[0.5625rem] border-2 border-accent bg-accent/15 ${HALVES[over.side]}`} />
              )}
            </div>
          </section>
        );
      })}
      {front && !tab.zoomed && splits.map(([split, rect]) => <Divider key={split.id} line={!gaps} split={split} rect={rect} box={box} />)}
    </div>
  );
}

export function Panes() {
  const { tabs, active } = useStore((s) => s.space);
  const { gaps } = useLook();
  // A tab is built when it first comes to the front: there may be many.
  const [visited, setVisited] = useState(() => new Set([active]));
  if (!visited.has(active)) setVisited(new Set([...visited, active]));
  return (
    <div className={`relative min-h-0 flex-1 ${gaps ? "" : "overflow-hidden rounded-[0.6875rem] bg-bg"}`}>
      {tabs.filter((t) => t.id === active || visited.has(t.id)).map((tab) => <TabPanes key={tab.id} tab={tab} front={tab.id === active} />)}
    </div>
  );
}
