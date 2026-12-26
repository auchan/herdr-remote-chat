import { X } from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useRef } from "react";
import { w } from "../lib/i18n";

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

/** A dialog on wide screens and a bottom sheet on phones. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
      className="mt-auto max-h-[88dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-raised text-fg shadow-2xl sm:m-auto sm:max-w-lg sm:rounded-2xl"
    >
      <div className="flex max-h-[88dvh] flex-col">
        <header className="flex items-center justify-between border-b border-line py-2 pr-2 pl-5">
          <h2 className="font-semibold">{title}</h2>
          <IconButton label={w.close} onClick={onClose}><X size={18} /></IconButton>
        </header>
        <div className="overflow-y-auto px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </dialog>
  );
}
