import { ArrowUp, CircleAlert, FileText, Plus, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { isAnswering, providerName } from "../lib/format";
import { w } from "../lib/i18n";
import { type SentPicture, sendText } from "../lib/store";
import type { Terminal } from "../lib/types";
import { isPicture, pastedFiles, upload, uploadFile } from "../lib/upload";
import { ContextMenu, ModelMenu, ModeMenu, useControls } from "./Controls";
import { PictureViewer, Thumbnail } from "./Pictures";
import { Spinner } from "./ui";

/** Without a path it is on its way, or failed. */
interface Attached {
  url: string;
  /** Of a file that is not a picture. */
  name?: string;
  path?: string;
  error?: string;
}

/** What is unsent survives switching between agents. */
const drafts = new Map<string, string>();
const attachments = new Map<string, Attached[]>();
const touch = matchMedia("(pointer: coarse)");

/** The reply Claude Code proposes; it thinks of it some seconds after it is done. */
function useSuggestion({ address, provider, turn, status }: Terminal) {
  const [found, setFound] = useState<string | null>(null);
  useEffect(() => {
    setFound(null);
    if (provider !== "claude-code" || status === "working") return;
    let gone = false;
    const read = () => {
      if (!document.hidden) api.suggestion(address).then(({ text }) => !gone && setFound(text), () => {});
    };
    const timers = [0, 2500, 5000, 10_000, 20_000].map((wait) => setTimeout(read, wait));
    document.addEventListener("visibilitychange", read);
    return () => {
      gone = true;
      timers.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", read);
    };
  }, [address, provider, turn, status]);
  return found;
}

/** While the agent is starting one can already write, but not send. */
export function Composer({ terminal, starting = false }: { terminal: Terminal; starting?: boolean }) {
  const { address } = terminal;
  const [text, setText] = useState(() => drafts.get(address) ?? "");
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pictures, setPictures] = useState(() => attachments.get(address) ?? []);
  const picker = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const working = isAnswering(terminal);
  const [now, learn] = useControls(terminal, starting);
  const proposed = useSuggestion(terminal);
  const suggestion = text === "" && pictures.length === 0 && !working ? proposed : null;

  const change = (value: string) => {
    drafts.set(address, value);
    setText(value);
  };
  const changePictures = (to: (now: Attached[]) => Attached[]) => {
    const next = to(attachments.get(address) ?? []);
    attachments.set(address, next);
    setPictures(next);
  };
  const attach = (files: File[]) => {
    for (const file of files) {
      const url = URL.createObjectURL(file);
      const now = (patch: Partial<Attached>) => changePictures((all) => all.map((p) => (p.url === url ? { ...p, ...patch } : p)));
      const name = isPicture(file) ? undefined : file.name;
      changePictures((all) => [...all, { url, name }]);
      (name === undefined ? upload : uploadFile)(address, file).then((path) => now({ path }), (e: Error) => now({ error: e.message }));
    }
  };
  const detach = (url: string) => {
    URL.revokeObjectURL(url);
    changePictures((all) => all.filter((p) => p.url !== url));
  };
  const ready = pictures.filter((p): p is SentPicture & Attached => p.path !== undefined);
  const shown = pictures.filter((p) => p.name === undefined);
  const sendable = !starting && ready.length === pictures.length && (text.trim() !== "" || ready.length > 0);

  useLayoutEffect(() => {
    const el = area.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const submit = () => {
    if (!sendable) return;
    // Agents open other files by their path.
    const files = ready.filter((p) => p.name !== undefined);
    const value = [text.trim(), files.map((f) => f.path).join("\n")].filter(Boolean).join("\n\n");
    files.forEach((f) => URL.revokeObjectURL(f.url));
    change("");
    changePictures(() => []);
    void sendText(address, value, ready.filter((p) => p.name === undefined));
  };
  const useIt = () => {
    change(suggestion!);
    area.current!.focus();
  };
  const stop = async () => {
    setStopping(true);
    setError(null);
    try {
      await api.interrupt(address);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStopping(false);
    }
  };

  const input = (
      <textarea
        ref={area}
        rows={1}
        value={text}
        enterKeyHint={touch.matches ? "enter" : "send"}
        aria-label={w.message}
        placeholder={suggestion ?? (terminal.provider ? (working ? w.queue : w.messageTo(providerName(terminal.provider))) : w.typeCommand)}
        className="max-h-50 min-h-8 w-full min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:overflow-hidden placeholder:whitespace-nowrap placeholder:text-faint touch:min-h-11 touch:px-2.5 touch:text-base touch:py-2.5"
        onChange={(e) => change(e.target.value)}
        onPaste={(e) => {
          const pasted = terminal.provider ? pastedFiles(e.clipboardData) : [];
          if (!pasted.length) return;
          e.preventDefault();
          attach(pasted);
        }}
        onKeyDown={(e) => {
          if (suggestion && !e.nativeEvent.isComposing && ((e.key === "Tab" && !e.shiftKey) || e.key === "ArrowRight")) {
            e.preventDefault();
            useIt();
            return;
          }
          // On a phone Enter is the only way to get a new line.
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || touch.matches) return;
          e.preventDefault();
          submit();
        }}
      />
  );
  const buttons = (
    <>
      {working && (
        <button
          type="button"
          aria-label={w.stop}
          title={w.stop}
          disabled={stopping}
          onClick={() => void stop()}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-fill hover:bg-fill-strong disabled:opacity-40 touch:size-11"
        >
          <Square size="0.8125rem" fill="currentColor" />
        </button>
      )}
      {(!working || text.trim() || pictures.length > 0) && (
        <button
          type="button"
          aria-label={w.send}
          title={w.send}
          disabled={!sendable}
          onClick={submit}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-fg text-bg disabled:bg-fill-strong disabled:text-faint touch:size-11"
        >
          <ArrowUp size="1.0625rem" />
        </button>
      )}
    </>
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] @xl:px-6 @xl:pb-4">
      {error && <p className="px-2 pb-1.5 text-sm text-bad">{w.stopFailed(error)}</p>}
      <div className="rounded-3xl border border-line bg-fill p-2 focus-within:border-faint">
        {shown.length > 0 && (
          <PictureViewer address={address}>
            <ul className="flex flex-wrap gap-2 p-1.5 touch:px-2.5">
              {shown.map(({ url, path, error }, i) => (
                <li key={url} title={error} className="relative size-14 touch:size-16">
                  <Thumbnail
                    pictures={shown.map((p) => ({ id: p.url, url: p.url }))}
                    index={i}
                    className={`size-full rounded-lg ${error ? "border-bad!" : ""}`}
                    fit={`size-full object-cover ${path ? "" : "opacity-40"}`}
                  />
                  {!path && (
                    <span className="pointer-events-none absolute inset-0 grid place-items-center">
                      {error ? <CircleAlert size="1rem" className="text-bad" /> : <Spinner size="1rem" label={w.sending} />}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={w.removePicture}
                    title={w.removePicture}
                    onClick={() => detach(url)}
                    className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border border-line bg-raised text-muted after:absolute hover:text-fg touch:size-6 touch:after:-inset-2"
                  >
                    <X size="0.75rem" />
                  </button>
                </li>
              ))}
            </ul>
          </PictureViewer>
        )}
        {pictures.some((p) => p.name !== undefined) && (
          <ul className="flex flex-wrap gap-2 p-1.5 touch:px-2.5">
            {pictures.map(({ url, name, path, error }) => name !== undefined && (
              <li key={url} title={error ?? name} className={`flex h-9 max-w-60 items-center gap-2 rounded-lg border bg-raised pl-2.5 text-[0.8125rem] ${error ? "border-bad" : "border-line"}`}>
                {error ? <CircleAlert size="0.9375rem" className="shrink-0 text-bad" />
                : path ? <FileText size="0.9375rem" className="shrink-0 text-muted" />
                : <Spinner size="0.9375rem" label={w.sending} />}
                <span className="truncate">{name}</span>
                <button type="button" aria-label={w.removeFile(name)} title={w.removeFile(name)} onClick={() => detach(url)} className="grid h-full w-8 shrink-0 place-items-center text-muted hover:text-fg">
                  <X size="0.75rem" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {pictures.some((p) => p.error) && <p role="alert" className="px-2 pb-1 text-[0.8125rem] text-bad">{pictures.find((p) => p.error)!.error}</p>}
        {terminal.provider ? (
          <>
            <div className="flex items-center">
              {input}
              {suggestion && (
                <button
                  type="button"
                  aria-label={w.useSuggestion}
                  title={`${w.useSuggestion}: ${suggestion}`}
                  onClick={useIt}
                  className="grid shrink-0 place-items-center text-xs text-muted hover:text-fg touch:h-11 touch:px-1.5"
                >
                  <span className="rounded-md border border-line px-1.5 py-0.5">{touch.matches ? w.fill : "Tab"}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 touch:gap-0">
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  attach([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                aria-label={w.addFiles}
                title={w.addFiles}
                onClick={() => picker.current!.click()}
                className="grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-fill hover:text-fg touch:size-11"
              >
                <Plus size="1.125rem" />
              </button>
              {now && <ModeMenu terminal={terminal} now={now} learn={learn} />}
              <span className="flex-1" />
              {now && <ModelMenu terminal={terminal} now={now} learn={learn} />}
              {now && <ContextMenu terminal={terminal} now={now} learn={learn} />}
              {buttons}
            </div>
          </>
        ) : (
          <div className="flex items-end gap-1.5">
            {input}
            {buttons}
          </div>
        )}
      </div>
    </div>
  );
}
