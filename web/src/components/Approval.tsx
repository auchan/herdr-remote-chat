import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { findPrompt } from "../lib/prompt";
import type { Terminal } from "../lib/types";
import { Button } from "./ui";

const TITLES: Record<string, string> = { permission: "请求你的许可", question: "想问你一个问题", auth: "需要你登录" };

/** Takes the composer's place while an agent waits for an answer. */
export function Approval({ terminal, screen, onOpenTerminal }: { terminal: Terminal; screen: string | null; onOpenTerminal: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const excerpt = prompt?.question ?? screen?.split("\n").slice(-16).join("\n");
  return (
    <section
      aria-label="等待确认"
      className="mx-auto w-full max-w-3xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5"
    >
      <div className="rounded-2xl border border-line bg-raised p-4 shadow-[0_2px_16px_rgb(0_0_0/0.07)]">
        <div className="flex items-center gap-2 font-medium">
          <span className="size-2 rounded-full bg-warn" />
          {TITLES[terminal.statusKind ?? ""] ?? "正在等你确认"}
        </div>
        {screen === null ?
          <p className="mt-2 text-sm text-muted">正在读取内容</p>
        : <pre className="mt-3 max-h-[32dvh] overflow-auto rounded-xl bg-side px-3.5 py-3 font-mono text-[12.5px] leading-[1.55] whitespace-pre-wrap">{excerpt}</pre>}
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
          在终端里处理
        </button>
      </div>
    </section>
  );
}

const KEYS: [string, string][] = [
  ["enter", "回车"], ["esc", "Esc"], ["up", "↑"], ["down", "↓"], ["left", "←"], ["right", "→"], ["tab", "Tab"], ["ctrl+c", "Ctrl C"],
];

export function KeyRow({ disabled, onPress }: { disabled?: boolean; onPress: (key: string) => void }) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pt-3 pb-1" role="group" aria-label="按键">
      {KEYS.map(([key, label]) => (
        <Button key={key} disabled={disabled} className="min-w-10 shrink-0 px-2.5" onClick={() => onPress(key)}>{label}</Button>
      ))}
    </div>
  );
}
