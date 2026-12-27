import { ArrowUp, Folder, FolderPlus, Plus } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../lib/api";
import { providerName } from "../lib/format";
import { w } from "../lib/i18n";
import { openWhenListed, useStore } from "../lib/store";
import type { Place } from "../lib/panes";
import type { Provider, Space } from "../lib/types";
import { Menu, MenuItem } from "./Menu";
import { ProviderIcon } from "./ProviderIcon";
import { Button, Sheet, Spinner } from "./ui";

const AGENTS: Provider[] = ["claude-code", "codex", "antigravity", "pi"];

/** By machine, from the last time a menu was open; "" is the computer itself. */
const known = new Map<string, Provider[]>();

/** The agents a machine has, or null while asking. */
function useInstalled(machine: string | null, ask: boolean) {
  const key = machine ?? "";
  const [, changed] = useState(0);
  useEffect(() => {
    if (!ask) return;
    let current = true;
    api.agents(machine).then(
      (a) => known.set(key, a.installed),
      // If it can't be told, let them try.
      () => known.has(key) || known.set(key, AGENTS),
    ).finally(() => current && changed((n) => n + 1));
    return () => {
      current = false;
    };
  }, [ask, key, machine]);
  return known.get(key) ?? null;
}

/** Starts one thing at a time and then shows it. */
function useStart(done: () => void, into?: Place) {
  const [starting, setStarting] = useState<Provider | "terminal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (where: Parameters<typeof api.startTerminal>[0], agent: Provider | null) => {
    setStarting(agent ?? "terminal");
    setError(null);
    try {
      openWhenListed((await api.startTerminal(where, agent)).address, agent, into);
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStarting(null);
    }
  };
  return { starting, error, start };
}

/** What can be started in a space, for an empty pane or a tab of its own. */
export function Choices({ space, into, close = () => {} }: { space: Space; into?: Place; close?: () => void }) {
  const installed = useInstalled(space.machine, true);
  const { starting, error, start } = useStart(close, into);
  const item = (agent: Provider | null) => {
    const missing = agent !== null && installed !== null && !installed.includes(agent);
    return (
      <MenuItem
        key={agent}
        icon={<ProviderIcon provider={agent} className="size-3.5" />}
        note={starting === (agent ?? "terminal") ? <Spinner /> : missing && w.notInstalled}
        disabled={starting !== null || missing}
        onClick={() => void start({ space: space.id }, agent)}
      >
        {providerName(agent)}
      </MenuItem>
    );
  };
  return (
    <>
      {item(null)}
      <p className="px-2 pt-2 pb-1 text-[0.71875rem] font-medium text-faint">{w.startAgent}</p>
      {AGENTS.map(item)}
      {error && <p role="alert" className="px-2 py-1.5 text-[0.78125rem] leading-snug text-bad">{error}</p>}
    </>
  );
}

export function NewMenu({ space, onNewSpace, className }: { space: Space | undefined; onNewSpace?: () => void; className?: string }) {
  return (
    <Menu label={space ? w.newIn(space.name) : w.newSpace} icon={<Plus size="0.9375rem" />} className={className}>
      {(close) => (
        <>
          {space && <Choices space={space} close={close} />}
          {space && onNewSpace && <hr className="mx-1 my-1 border-line" />}
          {onNewSpace && (
            <MenuItem icon={<FolderPlus size="0.875rem" className="text-faint" />} onClick={() => (close(), onNewSpace())}>{w.newSpace}</MenuItem>
          )}
        </>
      )}
    </Menu>
  );
}

const isRoot = (path: string) => /^([a-z]:)?[\\/]?$/i.test(path);
const inside = (path: string, name: string) => {
  const slash = path.includes("\\") ? "\\" : "/";
  return path.endsWith(slash) ? path + name : path + slash + name;
};

/** A space in a folder of the computer or another machine, with its first terminal. */
export function NewSpace({ machine, onClose }: { machine: string | null; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [listed, setListed] = useState<{ path: string; parent: string | null; folders: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [agent, setAgent] = useState<Provider | null>(null);
  const installed = useInstalled(machine, true);
  const recent = useStore((s) => s.spaces).filter((s) => s.machine === machine && s.folder);
  const { starting, error, start } = useStart(onClose);

  const visit = (path: string) =>
    api.folders(path, machine).then(
      (list) => (setListed(list), setTyped(list.path), setProblem(null)),
      (e: Error) => setProblem(e.message),
    );
  useEffect(() => void visit(""), []);

  const entry = (key: string, icon: ReactNode, name: string, path: string) => (
    <li key={key}>
      <button
        type="button"
        onClick={() => void visit(path)}
        className="flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[0.8125rem] hover:bg-fill touch:min-h-11 touch:text-[0.9375rem]"
      >
        {icon}
        <span className="truncate">{name}</span>
      </button>
    </li>
  );
  const folders = [...new Set(recent.map((s) => s.folder))].slice(0, 6);
  return (
    <Sheet title={machine ? w.newSpaceOn(machine) : w.newSpace} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void start({ folder: typed, machine }, agent);
        }}
      >
        <label className="block">
          <span className="mb-1.5 block text-[0.8125rem] font-semibold">{w.folder}</span>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => typed.trim() && typed !== listed?.path && void visit(typed)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-base outline-none focus:border-accent sm:text-[0.8125rem]"
          />
        </label>
        {folders.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {folders.map((folder) => (
              <button
                key={folder}
                type="button"
                title={folder}
                onClick={() => void visit(folder)}
                className="max-w-full truncate rounded-md bg-fill px-2 py-1 text-[0.75rem] text-muted hover:text-fg touch:min-h-10 touch:px-3"
              >
                {folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder}
              </button>
            ))}
          </div>
        )}
        <ul aria-label={w.folder} className="h-52 overflow-y-auto rounded-xl border border-line bg-bg p-1">
          {listed?.parent && !isRoot(listed.path) && entry("..", <ArrowUp size="0.875rem" className="text-faint" />, "..", listed.parent)}
          {listed?.folders.map((name) => entry(name, <Folder size="0.875rem" className="shrink-0 text-faint" />, name, inside(listed.path, name)))}
        </ul>
        <div>
          <span className="mb-1.5 block text-[0.8125rem] font-semibold">{w.startWith}</span>
          <div role="group" aria-label={w.startWith} className="grid grid-cols-2 gap-1.5">
            {[null, ...AGENTS].map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={agent === a}
                disabled={a !== null && installed !== null && !installed.includes(a)}
                onClick={() => setAgent(a)}
                className={`flex min-h-9 items-center gap-2 rounded-lg border px-3 text-[0.8125rem] disabled:opacity-45 touch:min-h-11 ${agent === a ? "border-accent bg-accent/10" : "border-line hover:bg-fill"}`}
              >
                <ProviderIcon provider={a} className="size-3.5" />
                {providerName(a)}
              </button>
            ))}
          </div>
        </div>
        {(error ?? problem) && <p role="alert" className="text-[0.8125rem] text-bad">{error ?? problem}</p>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={starting !== null || !typed.trim()}>{starting ? w.wait : w.createSpace}</Button>
        </div>
      </form>
    </Sheet>
  );
}
