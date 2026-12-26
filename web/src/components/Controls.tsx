import { Check, ChevronDown, ChevronLeft, ChevronRight, Shield, ShieldAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { compact } from "../lib/format";
import { w } from "../lib/i18n";
import type { Choice, Controls, Terminal } from "../lib/types";
import { Menu, MenuItem } from "./Menu";
import { Button, Spinner } from "./ui";

type Setting = "model" | "effort" | "mode";

/** What each agent lets one choose while it runs. */
const MODES: Record<string, string[]> = {
  "claude-code": ["ask", "edits", "auto"],
  codex: ["read", "ask", "auto", "full"],
  antigravity: ["ask", "edits", "plan"],
};

const known = new Map<string, Controls>();

export function useControls({ address, status, turn, provider }: Terminal) {
  const [now, setNow] = useState(() => known.get(address) ?? null);
  const learn = (next: Controls) => {
    known.set(address, next);
    setNow(next);
  };
  useEffect(() => {
    if (!provider) return;
    let gone = false;
    const read = () => {
      if (document.hidden) return;
      api.controls(address).then((c) => !gone && learn(c), () => {});
    };
    read();
    // The log is written a little after the screen; while it works the context fills up.
    const soon = setTimeout(read, 1500);
    const timer = setInterval(read, status === "working" ? 10_000 : 60_000);
    return () => {
      gone = true;
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [address, status, turn, provider]);
  return [now, learn] as const;
}

interface Props {
  terminal: Terminal;
  now: Controls;
  learn: (next: Controls) => void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const effortName = (effort: string) => w.efforts[effort] ?? effort;
const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function useChange({ terminal, learn }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsure, setUnsure] = useState<{ set: Setting; to: string } | null>(null);
  const change = async (set: Setting, to: string, close: () => void, sure = false) => {
    setBusy(true);
    setError(null);
    setUnsure(null);
    try {
      learn(await api.control(terminal.address, set, to, sure));
      close();
    } catch (e) {
      if (e instanceof ApiError && e.code === "unsure") setUnsure({ set, to });
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setError(null);
    setUnsure(null);
  };
  return { busy, error, unsure, setUnsure, change, reset };
}

function Note({ children, bad }: { children: ReactNode; bad?: boolean }) {
  return <p role={bad ? "alert" : undefined} className={`px-2 py-1.5 text-xs leading-snug ${bad ? "text-bad" : "text-muted"}`}>{children}</p>;
}

function Sure({ title, text, yes, onYes, onNo }: { title?: string; text: string; yes: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="p-2">
      {title && <p className="pb-1.5 text-[0.8125rem] font-semibold">{title}</p>}
      <p className="pb-3 text-[0.8125rem] leading-snug">{text}</p>
      <div className="flex justify-end gap-2">
        <Button variant="quiet" className="min-h-8!" onClick={onNo}>{w.cancel}</Button>
        <Button variant="primary" className="min-h-8!" onClick={onYes}>{yes}</Button>
      </div>
    </div>
  );
}

function Option({ name, about, on, ...props }: React.ComponentProps<"button"> & { name: string; about?: string; on: boolean }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={on}
      className="flex min-h-8 w-full items-center gap-2 rounded-[0.625rem] px-2 py-1.5 text-left enabled:hover:bg-fill disabled:opacity-45 touch:min-h-11"
      {...props}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] touch:text-[0.9375rem]">{name}</span>
        {about && <span className="block text-xs leading-snug text-muted">{about}</span>}
      </span>
      <Check size="0.875rem" className={on ? "" : "invisible"} />
    </button>
  );
}

export function ModeMenu(props: Props) {
  const { terminal, now } = props;
  const { busy, error, unsure, setUnsure, change, reset } = useChange(props);
  const working = terminal.status === "working";
  if (!now.mode) return null;
  const full = now.mode === "full";
  const words = w.agentModes[terminal.provider!] ?? {};
  const Icon = full ? ShieldAlert : Shield;
  return (
    <Menu
      label={w.permissions}
      className="shrink-0"
      onOpen={reset}
      face={
        <>
          {busy ? <Spinner size="0.9375rem" /> : <Icon size="0.9375rem" className={`hidden shrink-0 @md:block ${full ? "text-warn" : ""}`} />}
          <span className={`truncate ${full ? "text-warn" : ""}`}>{words[now.mode]?.[0] ?? now.mode}</span>
          <ChevronDown size="0.75rem" className="hidden shrink-0 text-faint @md:block" />
        </>
      }
    >
      {(close) =>
        unsure ? (
          <Sure title={w.fullAccessTitle} text={w.fullAccessSure} yes={w.allow} onNo={reset} onYes={() => void change("mode", unsure.to, close, true)} />
        ) : (
          <>
            {working && <Note>{w.whenDone}</Note>}
            {(MODES[terminal.provider!] ?? []).map((mode) => (
              <Option
                key={mode}
                name={words[mode]![0]}
                about={words[mode]![1]}
                on={mode === now.mode}
                disabled={busy || working}
                onClick={() => {
                  if (mode === now.mode) close();
                  else if (mode === "full") setUnsure({ set: "mode", to: mode });
                  else void change("mode", mode, close);
                }}
              />
            ))}
            {error && <Note bad>{error}</Note>}
          </>
        )
      }
    </Menu>
  );
}

function Choices({ of, props, back, close }: { of: "model" | "effort"; props: Props; back: () => void; close: () => void }) {
  const { terminal, now } = props;
  const { busy, error, unsure, change, reset } = useChange(props);
  const [list, setList] = useState<Choice[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { address } = terminal;
  useEffect(() => {
    let gone = false;
    api.choices(address, of).then((l) => !gone && setList(l), (e) => !gone && setFailed(errorText(e)));
    return () => {
      gone = true;
    };
  }, [address, of]);
  if (unsure) return <Sure text={w.switchSure} yes={w.switchAnyway} onNo={reset} onYes={() => void change(of, unsure.to, close, true)} />;
  return (
    <>
      <button type="button" onClick={back} className="flex min-h-8 w-full items-center gap-1.5 rounded-md px-1.5 text-xs text-muted hover:bg-fill hover:text-fg touch:min-h-11">
        <ChevronLeft size="0.875rem" aria-label={w.back} />
        {w[of]}
        {busy && <Spinner className="ml-auto" />}
      </button>
      {!list && !failed && <p className="flex items-center gap-2 px-2 py-2 text-xs text-muted"><Spinner />{w.readingChoices}</p>}
      {list?.map(({ name, about }) => {
        const on = plain(name) === plain(now[of] ?? "");
        return (
          <Option
            key={name}
            name={of === "effort" ? effortName(name) : name}
            about={about}
            on={on}
            disabled={busy || terminal.status === "working"}
            onClick={() => (on ? close() : void change(of, name, close))}
          />
        );
      })}
      {(failed ?? error) && <Note bad>{failed ?? error}</Note>}
    </>
  );
}

function ModelPanel({ props, close }: { props: Props; close: () => void }) {
  const [of, setOf] = useState<"model" | "effort" | null>(null);
  const { now, terminal } = props;
  const working = terminal.status === "working";
  if (of) return <Choices key={of} of={of} props={props} back={() => setOf(null)} close={close} />;
  const row = (what: "model" | "effort", value: string | null) => (
    <MenuItem
      icon={null}
      disabled={working}
      onClick={() => setOf(what)}
      note={<span className="flex items-center gap-1 text-[0.8125rem] text-muted">{value}<ChevronRight size="0.875rem" /></span>}
    >
      {w[what]}
    </MenuItem>
  );
  return (
    <>
      {row("model", now.model)}
      {row("effort", now.effort && effortName(now.effort))}
      {working && <Note>{w.whenDone}</Note>}
    </>
  );
}

export function ModelMenu(props: Props) {
  const { model, effort } = props.now;
  return (
    <Menu
      label={`${w.model}, ${w.effort}`}
      end
      className="min-w-0 shrink!"
      face={
        <>
          <span className="truncate">{model ?? w.model}</span>
          {effort && <span className="shrink-0 text-faint">{effortName(effort)}</span>}
          <ChevronDown size="0.75rem" className="hidden shrink-0 text-faint @md:block" />
        </>
      }
    >
      {(close) => <ModelPanel props={props} close={close} />}
    </Menu>
  );
}

function Ring({ percent }: { percent: number | null }) {
  const round = 2 * Math.PI * 9;
  const tone = percent === null ? "" : percent >= 90 ? "text-bad" : percent >= 75 ? "text-warn" : "";
  return (
    <svg viewBox="0 0 24 24" className={`size-4 shrink-0 -rotate-90 ${tone}`} fill="none" stroke="currentColor" strokeWidth="3" aria-hidden>
      <circle cx="12" cy="12" r="9" strokeOpacity="0.24" />
      {!!percent && <circle cx="12" cy="12" r="9" strokeLinecap="round" strokeDasharray={`${(round * percent) / 100} ${round}`} />}
    </svg>
  );
}

export function ContextMenu({ terminal, now, learn }: Props) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { used, window, percent } = now;
  if (used === null && percent === null) return null;
  const ask = async () => {
    setAsking(true);
    setError(null);
    try {
      learn(await api.contextWindow(terminal.address));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setAsking(false);
    }
  };
  return (
    <Menu
      label={percent === null ? w.context : `${w.context}: ${w.contextUsed(percent)}`}
      end
      onOpen={() => setError(null)}
      face={
        <>
          <Ring percent={percent} />
          {percent !== null && <span className="hidden tabular-nums @md:inline">{percent}%</span>}
        </>
      }
    >
      {() => (
        <div className="space-y-2 p-2 text-[0.8125rem]">
          <p className="flex justify-between gap-2">
            <span>{w.context}</span>
            {percent !== null && <span className="text-muted">{w.contextUsed(percent)}</span>}
          </p>
          {percent !== null && (
            <div className="h-1.5 overflow-hidden rounded-full bg-fill-strong">
              <div className={`h-full rounded-full ${percent >= 90 ? "bg-bad" : percent >= 75 ? "bg-warn" : "bg-fg"}`} style={{ width: `${percent}%` }} />
            </div>
          )}
          {used !== null && <p className="text-xs text-muted tabular-nums">{w.tokens(compact(used), window ? compact(window) : null)}</p>}
          {percent === null && (
            <Button className="min-h-8! w-full" disabled={asking || terminal.status === "working"} onClick={() => void ask()}>
              {asking && <Spinner />}
              {w.askWindow}
            </Button>
          )}
          {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        </div>
      )}
    </Menu>
  );
}
