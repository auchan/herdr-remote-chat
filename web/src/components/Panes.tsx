import { type CSSProperties, useRef } from "react";
import { projectOf } from "../lib/format";
import { w } from "../lib/i18n";
import { arrange, type Rect, type Split } from "../lib/panes";
import { focusPane, openTerminal, removePane, resizePanes, useStore } from "../lib/store";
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
function EmptyPane({ id, open }: { id: number; open: string[] }) {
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

export function Panes() {
  const layout = useStore((s) => s.layout);
  const focused = useStore((s) => s.focused);
  const zoomed = useStore((s) => s.zoomed);
  const terminals = useStore((s) => s.terminals);
  const box = useRef<HTMLDivElement>(null);
  const { panes, splits } = arrange(layout);
  const open = panes.flatMap(([p]) => p.address ?? []);
  // Side by side in the page whatever the splits, so that splitting never rebuilds a chat. Sorted: the order must not change either.
  const sorted = panes.toSorted(([a], [b]) => a.id - b.id);
  return (
    <div ref={box} className="relative h-full">
      {sorted.map(([pane, rect]) => {
        const terminal = terminals?.find((t) => t.address === pane.address);
        const active = pane.id === focused;
        if (zoomed && !active) return null;
        return (
          <section
            key={pane.id}
            aria-label={terminal?.title ?? w.chooseAgent}
            style={place(zoomed ? { x: 0, y: 0, w: 1, h: 1 } : rect)}
            data-active={active || undefined}
            className="group/pane absolute p-[3px]"
            onPointerDownCapture={() => focusPane(pane.id)}
            onFocusCapture={() => focusPane(pane.id)}
          >
            <div className={`@container h-full overflow-hidden rounded-[10px] border bg-bg ${active && panes.length > 1 ? "border-accent" : "border-line"}`}>
              {terminal ? <ChatView key={terminal.address} terminal={terminal} pane={pane.id} />
              : pane.address === null ? <EmptyPane id={pane.id} open={open} />
              : terminals === null ? <p className="grid h-full place-content-center text-sm text-faint">{w.connecting}</p>
              : <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted">
                  <p>{w.terminalGone}</p>
                  <Button onClick={() => removePane(pane.id)}>{w.closePane}</Button>
                </div>}
            </div>
          </section>
        );
      })}
      {!zoomed && splits.map(([split, rect]) => <Divider key={split.id} split={split} rect={rect} box={box} />)}
    </div>
  );
}
