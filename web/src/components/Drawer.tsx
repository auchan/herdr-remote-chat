import { type ReactNode, useEffect, useRef, useState } from "react";
import { w } from "../lib/i18n";

/** Which way a finger went, in px, before it counts as a swipe, and px/ms from which a short one is enough. */
const LEAST = 8;
const FAST = 0.3;

/** Whether what is under the finger takes the swipe for itself: a menu, a field being typed in, or something to scroll that way. */
function taken(target: EventTarget | null, right: boolean, box: HTMLElement) {
  if (!(target instanceof Element) || target.closest("dialog, [popover], textarea:focus, input:focus")) return true;
  if (!getSelection()?.isCollapsed) return true;
  for (let el: Element | null = target; el && el !== box; el = el.parentElement) {
    const hidden = el.scrollWidth - el.clientWidth;
    if (hidden < 2 || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
    if (right ? el.scrollLeft > 0 : el.scrollLeft < hidden - 1) return true;
  }
  return false;
}

/** On a phone: the list comes in over what is open with a swipe to the right or a button in there, and leaves with one to the left. */
export function Drawer({ list, current, children }: { list: ReactNode; current: string; children: (show: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const isOpen = useRef(open);
  isOpen.current = open;
  // Another one was opened from it.
  useEffect(() => setOpen(false), [current]);

  useEffect(() => {
    const el = box.current!;
    let from: { id: number; x: number; y: number } | null = null;
    let swiping = false;
    let last = { x: 0, at: 0, speed: 0 };

    const settle = () => {
      from = null;
      swiping = false;
      delete el.dataset.swiping;
      el.style.removeProperty("--at");
    };
    const start = (e: TouchEvent) => {
      const touch = e.touches[0]!;
      if (e.touches.length > 1) return settle();
      from = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    };
    const move = (e: TouchEvent) => {
      const touch = [...e.touches].find((t) => t.identifier === from?.id);
      if (!from || !touch) return;
      const [dx, dy] = [touch.clientX - from.x, touch.clientY - from.y];
      if (!swiping) {
        if (Math.hypot(dx, dy) < LEAST) return;
        const right = dx > 0;
        if (Math.abs(dx) < Math.abs(dy) * 1.5 || right === isOpen.current || taken(e.target, right, el)) {
          from = null;
          return;
        }
        swiping = true;
        el.dataset.swiping = "";
        // Go on from here, without a jump.
        from.x = touch.clientX;
        last = { x: touch.clientX, at: e.timeStamp, speed: 0 };
      }
      // Right after scrolling it can't be.
      if (e.cancelable) e.preventDefault();
      const passed = e.timeStamp - last.at;
      if (passed > 0) last = { x: touch.clientX, at: e.timeStamp, speed: (touch.clientX - last.x) / passed };
      const at = (isOpen.current ? 1 : 0) + (touch.clientX - from.x) / panel.current!.offsetWidth;
      el.style.setProperty("--at", String(Math.min(1, Math.max(0, at))));
    };
    const end = (e: TouchEvent) => {
      if (swiping && e.type === "touchend") {
        const at = Number(el.style.getPropertyValue("--at"));
        // A finger that rested before it left is not fast.
        const speed = e.timeStamp - last.at < 100 ? last.speed : 0;
        setOpen(Math.abs(speed) > FAST ? speed > 0 : at > 0.5);
      }
      settle();
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, []);

  const at = `var(--at, ${open ? 1 : 0})`;
  const moves = "duration-200 ease-out group-data-swiping/drawer:transition-none motion-reduce:transition-none";
  return (
    <div ref={box} className="group/drawer relative min-h-0 flex-1 overflow-hidden" onKeyDown={(e) => e.key === "Escape" && open && setOpen(false)}>
      <main className="h-full bg-bg" inert={open}>{children(() => setOpen(true))}</main>
      <div
        aria-hidden
        onClick={() => setOpen(false)}
        style={{ opacity: at }}
        className={`absolute inset-0 z-30 bg-black/50 transition-opacity ${moves} ${open ? "" : "pointer-events-none"}`}
      />
      <aside
        ref={panel}
        aria-label={w.agents}
        inert={!open}
        style={{ transform: `translateX(calc((${at} - 1) * 100%))` }}
        className={`absolute inset-y-0 left-0 z-30 w-[min(85%,22rem)] bg-side transition-transform ${moves}`}
        onClick={(e) => (e.target as Element).closest("[data-agent][aria-current]") && setOpen(false)}
      >
        {list}
      </aside>
    </div>
  );
}
