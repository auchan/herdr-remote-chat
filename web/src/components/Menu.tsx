import { type ReactNode, useId, useRef, useState } from "react";
import { IconButton } from "./ui";

/** A button with a menu in the browser's top layer, so that no list cuts it off. */
export function Menu({ label, icon, className, onOpen, children }: {
  label: string;
  icon: ReactNode;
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
    el.style.left = `${Math.max(8, Math.min(at.left, innerWidth - el.offsetWidth - 8))}px`;
    const below = at.bottom + 4;
    el.style.top = `${below + el.offsetHeight <= innerHeight - 8 ? below : Math.max(8, at.top - el.offsetHeight - 4)}px`;
  };
  return (
    <>
      <span ref={button} className={`shrink-0 ${open ? "opacity-100!" : ""} ${className ?? ""}`}>
        <IconButton label={label} popoverTarget={id} aria-expanded={open} className="size-7! touch:size-10!">{icon}</IconButton>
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
        className="fixed inset-auto m-0 w-60 rounded-[0.625rem] border border-line bg-raised p-1 text-fg shadow-xl"
      >
        {open && children(() => menu.current?.hidePopover())}
      </div>
    </>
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
