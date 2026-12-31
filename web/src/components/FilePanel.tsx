import { Code, Download, Eye, RotateCw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, downloadUrl, type LinkedFile, namedPictureUrl } from "../lib/api";
import { splitMarkup } from "../lib/diff";
import { w } from "../lib/i18n";
import { useLanguage } from "../lib/look";
import { fileUrl } from "../lib/links";
import { closeFile, type OpenFile, useStore } from "../lib/store";
import { Folder, Markdown } from "./Markdown";
import { PictureViewer, useOpenPicture } from "./Pictures";
import { IconButton } from "./ui";

const WIDTH = "file-width";
/** In rem. */
const LEAST = 20;
const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
const DOCUMENT = /\.(md|markdown|mdx)$/i;

const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The file that was opened from a chat: beside the panes where there is room, otherwise over everything. */
export function FilePanel() {
  const file = useStore((s) => s.file);
  return file && <Panel key={`${file.address} ${file.path}`} file={file} />;
}

function Panel({ file }: { file: OpenFile }) {
  useLanguage();
  const { address, path, line } = file;
  const picture = PICTURE.test(path);
  const [loaded, setLoaded] = useState<LinkedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const [source, setSource] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH)) || 0);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (picture) return;
    let current = true;
    setError(null);
    api.openFile(address, path).then(
      (next) => current && setLoaded(next),
      (e: unknown) => {
        if (!current) return;
        setLoaded(null);
        const words: Record<string, string> = { file_gone: w.fileGone, file_secret: w.fileSecret };
        setError(e instanceof ApiError ? (words[e.code] ?? e.message) : String(e));
      },
    );
    return () => {
      current = false;
    };
  }, [address, path, picture, turn]);

  const resize = (to: number) => {
    const next = Math.max(LEAST, Math.min(to, innerWidth / rem() - LEAST));
    localStorage.setItem(WIDTH, String(next));
    setWidth(next);
  };
  const name = loaded?.name ?? path.split(/[\\/]/).at(-1)!;
  const drawn = loaded && (loaded.page !== null || DOCUMENT.test(loaded.name));
  return (
    <>
      <div
        role="separator"
        tabIndex={0}
        aria-label={w.resizeFile}
        aria-orientation="vertical"
        className="relative z-20 hidden w-0 shrink-0 cursor-col-resize touch-none before:absolute before:inset-y-0 before:-left-1 before:w-px before:transition-colors after:absolute after:inset-y-0 after:-left-2 after:w-2 hover:before:bg-accent active:before:bg-accent min-[1100px]:block touch:after:-left-3 touch:after:w-4"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && resize((box.current!.getBoundingClientRect().right - e.clientX) / rem())}
        onLostPointerCapture={() => setDragging(false)}
        onKeyDown={(e) => {
          const by = { ArrowLeft: 2, ArrowRight: -2 }[e.key];
          if (by) resize(box.current!.offsetWidth / rem() + by);
        }}
      />
      <aside
        ref={box}
        aria-label={w.file}
        // However wide it was made, the panes keep some room.
        style={{ "--file-width": width ? `min(${width}rem, 70vw)` : "45vw" } as React.CSSProperties}
        className="fixed inset-0 z-40 flex flex-col bg-side min-[1100px]:static min-[1100px]:z-auto min-[1100px]:w-(--file-width) min-[1100px]:shrink-0 min-[1100px]:pr-2 min-[1100px]:pb-2"
        onKeyDown={(e) => e.key === "Escape" && !(e.target as Element).closest("dialog") && closeFile()}
      >
        <header className="flex h-10 shrink-0 items-center gap-0.5 pr-1 pl-3 touch:h-auto touch:py-1 max-[1100px]:mt-[env(safe-area-inset-top)]">
          <h2 className="mr-auto min-w-0 truncate text-[0.8125rem] font-medium" title={loaded?.path ?? path}>{name}</h2>
          {drawn && loaded.text !== null && (
            <Tool label={source ? w.showPage : w.showCode} onClick={() => setSource(!source)}>{source ? <Eye size="0.9375rem" /> : <Code size="0.9375rem" />}</Tool>
          )}
          <Tool label={w.reload} onClick={() => setTurn(turn + 1)}><RotateCw size="0.9375rem" /></Tool>
          <a
            href={downloadUrl(address, path)}
            download={name}
            aria-label={w.download}
            title={w.download}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-fill hover:text-fg touch:size-11"
          >
            <Download size="0.9375rem" />
          </a>
          <Tool label={w.close} onClick={closeFile}><X size="1rem" /></Tool>
        </header>
        <div className="relative min-h-0 flex-1 overflow-hidden bg-bg min-[1100px]:rounded-[0.6875rem]">
          <PictureViewer address={address}>
            {picture ? <Picture key={turn} address={address} path={path} turn={turn} />
            : error ? <p role="alert" className="grid h-full place-content-center p-6 text-center text-sm text-muted">{error}</p>
            : !loaded ? <p className="grid h-full place-content-center p-6 text-sm text-faint">{w.loading}</p>
            : loaded.page !== null && !source ?
              // Its own origin comes from the service's headers too, should this ever be opened by itself.
              <iframe
                key={loaded.page}
                title={name}
                sandbox="allow-scripts allow-pointer-lock"
                referrerPolicy="no-referrer"
                src={fileUrl(loaded.page, loaded.name)}
                className={`size-full border-0 bg-white ${dragging ? "pointer-events-none" : ""}`}
              />
            : loaded.text === null ?
              <div className="grid h-full place-content-center justify-items-center gap-3 p-6 text-center text-sm text-muted">
                <p>{w.fileNoText}</p>
                <a href={downloadUrl(address, path)} download={name} className="font-medium text-accent">{w.download}</a>
              </div>
            : drawn && !source ?
              <div className="h-full overflow-y-auto overscroll-contain px-4 pt-4 pb-8 sm:px-6">
                <Folder value={loaded.folder}><Markdown text={loaded.text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")} /></Folder>
              </div>
            : <Source text={loaded.text} name={loaded.name} line={line} cut={loaded.cut} />}
          </PictureViewer>
        </div>
      </aside>
    </>
  );
}

const Tool = (props: React.ComponentProps<typeof IconButton>) => <IconButton {...props} className="size-7! rounded-md! touch:size-11!" />;

function Picture({ address, path, turn }: { address: string; path: string; turn: number }) {
  const open = useOpenPicture();
  const [gone, setGone] = useState(false);
  const url = `${namedPictureUrl(address, path)}${turn ? `&turn=${turn}` : ""}`;
  if (gone) return <p role="alert" className="grid h-full place-content-center p-6 text-sm text-muted">{w.pictureGone}</p>;
  return (
    <button type="button" aria-label={w.openPicture("")} className="grid size-full cursor-zoom-in place-items-center p-3" onClick={() => open([{ id: url, url }], 0)}>
      <img src={url} alt="" onError={() => setGone(true)} className="max-h-full min-h-0 max-w-full object-contain" />
    </button>
  );
}

function Source({ text, name, line, cut }: { text: string; name: string; line?: number; cut: boolean }) {
  const lines = useMemo(() => text.replace(/\n$/, "").split(/\r?\n/), [text]);
  const [marked, setMarked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const language = /\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
  useEffect(() => {
    let current = true;
    setMarked(null);
    if (text.length > 200_000) return;
    void import("highlight.js/lib/common").then(({ default: hljs }) => {
      // Its output is escaped; only its own <span>s are markup.
      if (current && hljs.getLanguage(language)) setMarked(splitMarkup(hljs.highlight(lines.join("\n"), { language }).value).join("\n"));
    });
    return () => {
      current = false;
    };
  }, [text, lines, language]);
  const here = line && line <= lines.length ? line : null;
  useLayoutEffect(() => {
    if (here) box.current!.querySelector("[data-here]")?.scrollIntoView({ block: "center" });
  }, [here]);
  return (
    <div ref={box} className="h-full overflow-auto overscroll-contain font-mono text-[0.8125rem] leading-[1.6]">
      <div className="relative flex w-max min-w-full py-3">
        {here && <div data-here className="absolute inset-x-0 h-[1.6em] bg-accent/15" style={{ top: `calc(0.75rem + ${(here - 1) * 1.6}em)` }} />}
        <pre aria-hidden className="sticky left-0 bg-bg pr-4 pl-3 text-right text-faint select-none">{lines.map((_, i) => i + 1).join("\n")}</pre>
        <pre className="relative pr-6">{marked === null ? <code>{lines.join("\n")}</code> : <code dangerouslySetInnerHTML={{ __html: marked }} />}</pre>
      </div>
      {cut && <p className="px-3 pb-4 font-sans text-sm text-muted">{w.fileCut}</p>}
    </div>
  );
}
