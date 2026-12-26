import { type ReactNode, useRef, useState } from "react";
import { w } from "../lib/i18n";

const WIDTH = "list-width";
/** Herdr's 268 px, and its limits, in rem. */
const USUAL = 16.75;
const LEAST = 10;
const MOST = 30;

const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The lists, as wide as one likes. Dragged very narrow they fold into the rail, and out of it again. */
export function Sidebar({ collapsed, collapse, foldable, children }: {
  collapsed: boolean;
  collapse: (to: boolean) => void;
  foldable: boolean;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH));
    return saved >= LEAST && saved <= MOST ? saved : USUAL;
  });
  const box = useRef<HTMLElement>(null);
  const move = (to: number) => {
    const fold = foldable && to < LEAST;
    if (fold !== collapsed) collapse(fold);
    if (fold) return;
    const next = Math.min(MOST, Math.max(LEAST, to));
    localStorage.setItem(WIDTH, String(next));
    setWidth(next);
  };
  return (
    <>
      {/* However wide it was made, a small window keeps half for the panes. */}
      <aside ref={box} style={collapsed ? undefined : { width: `min(${width}rem, 50vw)` }} className={`shrink-0 ${collapsed ? "w-12 touch:w-14" : ""}`}>
        {children}
      </aside>
      <div
        role="separator"
        tabIndex={0}
        aria-label={w.resizeSidebar}
        aria-orientation="vertical"
        aria-valuenow={Math.round(width)}
        aria-valuemin={LEAST}
        aria-valuemax={MOST}
        className="relative z-20 w-0 shrink-0 cursor-col-resize touch-none before:absolute before:inset-y-0 before:-left-px before:w-px before:transition-colors after:absolute after:inset-y-0 after:-left-1 after:w-2 hover:before:bg-accent active:before:bg-accent touch:after:-left-2 touch:after:w-4"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move((e.clientX - box.current!.getBoundingClientRect().left) / rem());
        }}
        onDoubleClick={() => move(USUAL)}
        onKeyDown={(e) => {
          const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!by) return;
          e.preventDefault();
          move(collapsed ? LEAST : width + by);
        }}
      />
    </>
  );
}
