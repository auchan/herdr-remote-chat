import { useEffect, useRef, useState } from "react";
import { plainText } from "../lib/ansi";
import { api } from "../lib/api";
import { w } from "../lib/i18n";
import { findPrompt } from "../lib/prompt";
import type { Terminal } from "../lib/types";
import { Button } from "./ui";

/** Takes the composer's place while an agent waits for an answer. */
export function Approval({ terminal, screen: styled, onOpenTerminal }: { terminal: Terminal; screen: string | null; onOpenTerminal: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const screen = styled && plainText(styled);
  const prompt = screen === null ? null : findPrompt(screen);
  useEffect(() => {
    setBusy(false);
    setError(null);
  }, [screen]);

  const press = async (keys: string[], expect: string[] = []) => {
    setBusy(true);
    setError(null);
    try {
      await api.keys(terminal.address, keys, expect);
      // Usually the screen changes and re-enables the buttons first.
      setTimeout(() => setBusy(false), 2500);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  // Without buttons for its options, all there is to see, from the end.
  const excerpt = prompt?.question ?? screen?.trim();
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!prompt) box.current?.scrollTo(0, box.current.scrollHeight);
  }, [screen]);
  return (
    <section
      aria-label={w.waiting}
      className="mx-auto min-h-0 w-full max-w-3xl overflow-y-auto px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] @xl:px-6 @xl:pb-4"
    >
      <div className="rounded-xl border border-line bg-fill p-3.5">
        <div className="flex items-center gap-2 font-medium">
          <span className="size-2 rounded-full bg-blocked" />
          {w.asks[terminal.statusKind ?? ""] ?? w.asksOther}
        </div>
        {screen === null ?
          <p className="mt-2 text-sm text-muted">{w.reading}</p>
        : <pre ref={box} className="mt-3 max-h-[32dvh] overflow-auto rounded-xl bg-side px-3.5 py-3 font-mono text-[0.78125rem] leading-[1.55] whitespace-pre-wrap">{excerpt}</pre>}
        {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
        {prompt ?
          <div className="mt-3 flex flex-col gap-2">
            {prompt.options.map((option, i) => (
              <Button
                key={option.label}
                variant={i === 0 ? "primary" : "secondary"}
                disabled={busy}
                className="justify-start py-2 text-left"
                onClick={() => void press(option.keys, prompt.expect)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        : screen !== null && <KeyRow disabled={busy} onPress={(key) => void press([key])} />}
        <button type="button" className="mt-2 min-h-9 text-sm text-muted hover:text-fg" onClick={onOpenTerminal}>
          {w.useTerminal}
        </button>
      </div>
    </section>
  );
}

const keys = (): [string, string][] => [
  ["enter", w.enter], ["esc", "Esc"], ["up", "↑"], ["down", "↓"], ["left", "←"], ["right", "→"], ["tab", "Tab"], ["ctrl+c", "Ctrl C"],
];

export function KeyRow({ disabled, onPress }: { disabled?: boolean; onPress: (key: string) => void }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pt-3 pb-1" role="group" aria-label={w.keys}>
      {keys().map(([key, label]) => (
        <Button key={key} disabled={disabled} className="min-w-10 shrink-0 px-2.5" onClick={() => onPress(key)}>{label}</Button>
      ))}
    </div>
  );
}
