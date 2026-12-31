import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { namedPictureUrl, pictureUrl } from "../lib/api";
import { w } from "../lib/i18n";
import { useSteady } from "../lib/steady";
import { IconButton } from "./ui";

export interface Picture {
  id: string;
  /** The file it was read from, if that is known. */
  name?: string;
  /** Where it is while no log has it. */
  url?: string;
}

const Address = createContext("");
const Open = createContext<(pictures: Picture[], index: number) => void>(() => {});

export const useAddress = () => useContext(Address);
export const useOpenPicture = () => useContext(Open);

/** Pictures inside belong to this terminal's chat, and open on top of the page. */
export function PictureViewer({ address, children }: { address: string; children: ReactNode }) {
  const [shown, setShown] = useState<{ pictures: Picture[]; index: number } | null>(null);
  const [open] = useState(() => (pictures: Picture[], index: number) => setShown({ pictures, index }));
  return (
    <Address value={address}>
      <Open value={open}>
        {children}
        {shown && <Viewer {...shown} onMove={(index) => setShown({ ...shown, index })} onClose={() => setShown(null)} />}
      </Open>
    </Address>
  );
}

function Gone({ className = "" }: { className?: string }) {
  return (
    <span role="img" aria-label={w.pictureGone} title={w.pictureGone} className={`grid h-full min-w-10 place-items-center text-faint ${className}`}>
      <ImageOff size="1rem" />
    </span>
  );
}

/** One of `pictures`; a click opens it, with the others beside it. `full` loads it in its own size. */
export function Thumbnail({ pictures, index, className, fit, full }: {
  pictures: Picture[];
  index: number;
  className: string;
  fit: string;
  full?: boolean;
}) {
  const address = useContext(Address);
  const open = useContext(Open);
  const [gone, setGone] = useState(false);
  const { id, name, url } = pictures[index]!;
  return (
    <button
      type="button"
      aria-label={w.openPicture(name ?? "")}
      title={name}
      disabled={gone}
      onClick={() => open(pictures, index)}
      className={`overflow-hidden border border-line bg-fill enabled:cursor-zoom-in enabled:hover:border-faint ${className}`}
    >
      {gone ? <Gone /> : (
        <img src={url ?? pictureUrl(address, id, !full)} alt="" loading="lazy" decoding="async" onError={() => setGone(true)} className={fit} />
      )}
    </button>
  );
}

/** A picture that an answer names by its file. If it can't be shown, its description is. */
export function NamedPicture({ src, alt }: { src: string; alt: string }) {
  const address = useContext(Address);
  const open = useContext(Open);
  const box = useRef<HTMLSpanElement>(null);
  const [gone, setGone] = useState(false);
  useSteady(box);
  let path = src;
  try {
    path = decodeURIComponent(src);
  } catch {
    // It has a % of its own.
  }
  const shows = !gone && address && !/^(https?|data|blob):/i.test(path) && /\.(png|jpe?g|gif|webp)$/i.test(path);
  const url = namedPictureUrl(address, path);
  return (
    <span ref={box} className="block" title={path}>
      {shows ? (
        <button
          type="button"
          aria-label={w.openPicture(alt)}
          onClick={() => open([{ id: url, url, name: alt || path }], 0)}
          className="block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-line bg-fill hover:border-faint"
        >
          <img src={url} alt={alt} loading="lazy" decoding="async" onError={() => setGone(true)} className="max-h-[32rem] min-h-10 max-w-full object-contain" />
        </button>
      ) : <span className="text-faint">{w.image(alt)}</span>}
    </span>
  );
}

function Viewer({ pictures, index, onMove, onClose }: { pictures: Picture[]; index: number; onMove: (index: number) => void; onClose: () => void }) {
  const address = useContext(Address);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Not the first button, which would look chosen.
    dialog.focus();
    return () => dialog.close();
  }, []);
  const { id, name, url } = pictures[index]!;
  // Which picture was enlarged, or failed, so that the next one starts afresh.
  const [enlarged, setEnlarged] = useState("");
  const [gone, setGone] = useState("");
  const many = pictures.length > 1;
  const move = (by: number) => {
    const next = index + by;
    if (next >= 0 && next < pictures.length) onMove(next);
  };
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={name ?? w.picture}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") move(-1);
        if (e.key === "ArrowRight") move(1);
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-bg/95 text-fg outline-none"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-1 py-1.5 pr-2 pl-4 pt-[max(0.375rem,env(safe-area-inset-top))]">
          <span className="min-w-0 flex-1 truncate text-sm text-muted">{name}</span>
          {many && (
            <>
              <IconButton label={w.previousPicture} disabled={index === 0} onClick={() => move(-1)}><ChevronLeft size="1.125rem" /></IconButton>
              <span className="text-sm text-muted tabular-nums">{index + 1} / {pictures.length}</span>
              <IconButton label={w.nextPicture} disabled={index === pictures.length - 1} onClick={() => move(1)}><ChevronRight size="1.125rem" /></IconButton>
            </>
          )}
          <IconButton label={w.close} onClick={onClose}><X size="1.125rem" /></IconButton>
        </header>
        <div
          className="flex min-h-0 flex-1 overflow-auto overscroll-contain p-3 pt-0"
          onClick={(e) => e.target === e.currentTarget && onClose()}
        >
          {gone === id ? <Gone className="m-auto" /> : (
            <img
              key={id}
              src={url ?? pictureUrl(address, id)}
              alt={name ?? w.picture}
              onError={() => setGone(id)}
              onClick={() => setEnlarged(enlarged === id ? "" : id)}
              className={`m-auto rounded-md ${enlarged === id ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}`}
            />
          )}
        </div>
      </div>
    </dialog>
  );
}
