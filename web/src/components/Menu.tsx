import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { IconButton } from "./ui";

/** A button with a menu in the browser's top layer, so that no list cuts it off. */
export function Menu({ label, icon, face, end, className, onOpen, children }: {
  label: string;
  icon?: ReactNode;
  /** A wider button with this in it, instead of the icon. */
  face?: ReactNode;
  /** Lines up with the right edge of the button. */
  end?: boolean;
  className?: string;
  onOpen?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const place = () => {
    const el = menu.current!;
    const at = button.current!.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(end ? at.right - el.offsetWidth : at.left, innerWidth - el.offsetWidth - 8))}px`;
    const below = at.bottom + 4;
    el.style.top = `${below + el.offsetHeight <= innerHeight - 8 ? below : Math.max(8, at.top - el.offsetHeight - 4)}px`;
  };
  useEffect(() => {
    if (!open) return;
    // Its content may change while it is open.
    const watch = new ResizeObserver(place);
    watch.observe(menu.current!);
    return () => watch.disconnect();
  });
  return (
    <>
      <span ref={button} className={`shrink-0 ${open ? "opacity-100!" : ""} ${className ?? ""}`}>
        {face ? (
          <button
            type="button"
            popoverTarget={id}
            aria-expanded={open}
            aria-label={label}
            title={label}
            className={`flex h-8 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[0.8125rem] text-muted hover:bg-fill hover:text-fg touch:h-11 touch:px-1.5 touch:text-sm ${open ? "bg-fill text-fg" : ""}`}
          >
            {face}
          </button>
        ) : (
          <IconButton label={label} popoverTarget={id} aria-expanded={open} className="size-7! touch:size-10!">{icon}</IconButton>
        )}
      </span>
      <div
        ref={menu}
        id={id}
        popover="auto"
        onToggle={(e) => {
          const opened = e.newState === "open";
          setOpen(opened);
          if (!opened) return;
          onOpen?.();
          // Placed once its content is in.
          requestAnimationFrame(place);
        }}
        className={`fixed inset-auto m-0 max-h-[70dvh] w-60 overflow-y-auto ${face ? "rounded-2xl p-1.5" : "rounded-[0.625rem] p-1"} border border-line bg-raised text-fg shadow-xl`}
      >
        {open && children(() => menu.current?.hidePopover())}
      </div>
    </>
  );
}

/** What a right click opens, at the pointer. */
export function PointMenu({ at: [x, y], onClose, children }: { at: [number, number]; onClose: () => void; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = menu.current!;
    el.showPopover();
    el.style.left = `${Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8))}px`;
  }, [x, y]);
  return (
    <div
      ref={menu}
      popover="auto"
      onToggle={(e) => e.newState === "closed" && onClose()}
      className="fixed inset-auto m-0 w-60 rounded-[0.625rem] border border-line bg-raised p-1 text-fg shadow-xl"
    >
      {children}
    </div>
  );
}

export function MenuItem({ icon, note, children, ...props }: React.ComponentProps<"button"> & { icon: ReactNode; note?: ReactNode }) {
  return (
    <button
      type="button"
      className="flex min-h-[1.875rem] w-full items-center gap-2.5 rounded-md px-2 text-left text-[0.8125rem] enabled:hover:bg-fill disabled:opacity-45 touch:min-h-11 touch:text-[0.9375rem]"
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {note && <span className="shrink-0 text-[0.71875rem] text-faint">{note}</span>}
    </button>
  );
}
