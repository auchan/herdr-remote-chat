import { X } from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useRef } from "react";
import { w } from "../lib/i18n";

/** Herdr's: a faint ring with a bright quarter, once around in 0.9 s. */
export function Spinner({ size = "0.75rem", className = "", label }: { size?: string; className?: string; label?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="3.2"
      strokeLinecap="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={!label || undefined}
      className={`shrink-0 animate-[spin_900ms_linear_infinite] ${className}`}
      // All of them turn together, whenever each one appeared.
      onAnimationStart={(e) => e.currentTarget.getAnimations().forEach((turn) => (turn.startTime = 0))}
    >
      <circle cx="12" cy="12" r="9.4" strokeOpacity="0.24" />
      <path d="M12 2.6a9.4 9.4 0 0 1 9.4 9.4" />
    </svg>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function IconButton({ label, className = "", ...props }: ButtonProps & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-fill hover:text-fg disabled:opacity-40 touch:size-11 ${className}`}
      {...props}
    />
  );
}

const VARIANTS = {
  primary: "bg-fg text-bg hover:opacity-85",
  secondary: "border border-line bg-raised hover:bg-fill",
  quiet: "text-muted hover:bg-fill hover:text-fg",
};

export function Button({ variant = "secondary", className = "", ...props }: ButtonProps & { variant?: keyof typeof VARIANTS }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium disabled:opacity-40 touch:min-h-11 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

/** A dialog on wide screens and a bottom sheet on phones. With `nav`, a wide one lists its sections on the left;
 * `wide` is as wide as Herdr's command palette. */
export function Sheet({ title, nav, wide, onClose, children }: { title: string; nav?: ReactNode; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className={`mt-auto max-h-[88dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-raised text-fg shadow-2xl sm:m-auto sm:rounded-2xl ${nav ? "sm:max-w-lg md:max-w-[min(94vw,52rem)]" : wide ? "sm:max-w-[min(94vw,38.75rem)]" : "sm:max-w-lg"}`}
    >
      <div className={`flex max-h-[88dvh] ${nav ? "md:h-[min(88dvh,38rem)]" : ""}`}>
        {nav && (
          <nav aria-label={title} className="hidden w-45 shrink-0 space-y-0.5 border-r border-line p-2.5 md:block">
            <h2 className="px-2.5 pt-1.5 pb-3 font-semibold">{title}</h2>
            {nav}
          </nav>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className={`flex items-center justify-between border-b border-line py-2 pr-2 pl-5 ${nav ? "md:absolute md:right-0 md:border-0" : ""}`}>
            <h2 className={`font-semibold ${nav ? "md:hidden" : ""}`}>{title}</h2>
            <IconButton label={w.close} onClick={onClose}><X size="1.125rem" /></IconButton>
          </header>
          <div className={`min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] ${nav ? "md:px-7 md:pt-5" : ""}`}>{children}</div>
        </div>
      </div>
    </dialog>
  );
}

// Settings are laid out like Herdr's own, as is the desktop panel (mods/remote-chat).

export function Group({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="px-0.5 pb-2 text-[0.8125rem] font-semibold">{title}</h3>
      <div className="divide-y divide-line rounded-xl border border-line bg-bg">{children}</div>
      {about && <p className="px-0.5 pt-2 text-[0.78125rem] leading-snug text-muted">{about}</p>}
    </section>
  );
}

export function SettingText({ title, about, bad }: { title: string; about?: string | null; bad?: boolean }) {
  return (
    <span className="block min-w-0 flex-1 basis-32">
      <span className="block text-sm leading-snug">{title}</span>
      {about && <span className={`mt-0.5 block text-[0.78125rem] leading-snug break-words ${bad ? "text-bad" : "text-muted"}`}>{about}</span>}
    </span>
  );
}

export const settingRow = "flex min-h-13 w-full items-center gap-x-3 gap-y-2 px-4 py-3";
