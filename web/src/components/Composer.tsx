import { ArrowUp, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { providerName } from "../lib/format";
import { w } from "../lib/i18n";
import { sendText } from "../lib/store";
import type { Terminal } from "../lib/types";

/** Unsent text survives switching between agents. */
const drafts = new Map<string, string>();
const touch = matchMedia("(pointer: coarse)");

export function Composer({ terminal }: { terminal: Terminal }) {
  const { address } = terminal;
  const [text, setText] = useState(() => drafts.get(address) ?? "");
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const working = terminal.status === "working";

  const change = (value: string) => {
    drafts.set(address, value);
    setText(value);
  };
  useLayoutEffect(() => {
    const el = area.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const submit = () => {
    const value = text.trim();
    if (!value) return;
    change("");
    void sendText(address, value);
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

  return (
    <div className="mx-auto w-full max-w-3xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] @xl:px-6 @xl:pb-4">
      {error && <p className="px-2 pb-1.5 text-sm text-bad">{w.stopFailed(error)}</p>}
      <div className="flex items-end gap-1.5 rounded-xl border border-line bg-fill p-1.5 pl-3.5 touch:rounded-3xl touch:pl-4 focus-within:border-faint">
        <textarea
          ref={area}
          rows={1}
          value={text}
          enterKeyHint={touch.matches ? "enter" : "send"}
          aria-label={w.message}
          placeholder={terminal.provider ? (working ? w.queue : w.messageTo(providerName(terminal.provider))) : w.typeCommand}
          className="max-h-50 min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:overflow-hidden placeholder:whitespace-nowrap placeholder:text-faint touch:min-h-11 touch:text-base touch:py-2.5"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            // On a phone Enter is the only way to get a new line.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || touch.matches) return;
            e.preventDefault();
            submit();
          }}
        />
        {working && (
          <button
            type="button"
            aria-label={w.stop}
            title={w.stop}
            disabled={stopping}
            onClick={() => void stop()}
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-fill hover:bg-fill-strong disabled:opacity-40 touch:size-11 touch:rounded-full"
          >
            <Square size="0.8125rem" fill="currentColor" />
          </button>
        )}
        {(!working || text.trim()) && (
          <button
            type="button"
            aria-label={w.send}
            title={w.send}
            disabled={!text.trim()}
            onClick={submit}
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-fg text-bg disabled:bg-fill-strong disabled:text-faint touch:size-11 touch:rounded-full"
          >
            <ArrowUp size="1.0625rem" />
          </button>
        )}
      </div>
    </div>
  );
}
