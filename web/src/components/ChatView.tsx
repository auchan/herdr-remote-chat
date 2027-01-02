import { CircleX, Columns2, Ellipsis, History, Maximize2, MessageSquareText, Minimize2, PanelLeft, Rows2, SquareTerminal, X } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseAnsi } from "../lib/ansi";
import { ApiError, api } from "../lib/api";
import { dragTerminal } from "../lib/drag";
import { projectOf, providerName, tidyPath } from "../lib/format";
import { w } from "../lib/i18n";
import { touch, useLook } from "../lib/look";
import { activeTab, MAX_PANES, panesOf } from "../lib/panes";
import { closeTerminal, end, inTerminal, isNew, removePane, setTerminalView, showAsText, splitFrom, toggleZoom, useChat, useShown, useStore } from "../lib/store";
import type { Terminal } from "../lib/types";
import { Approval, KeyRow } from "./Approval";
import { StatusMark } from "./AgentList";
import { Composer } from "./Composer";
import type { LiveHandle } from "./LiveTerminal";
import { Menu, MenuItem } from "./Menu";
import { ProviderIcon } from "./ProviderIcon";
import { SessionPicker } from "./SessionPicker";
import { Transcript } from "./Transcript";
import { IconButton, Spinner } from "./ui";

// The emulator is large, and many visits never need it.
const LiveTerminal = lazy(() => import("./LiveTerminal"));

function ScreenView({ text }: { text: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const spans = useMemo(() => parseAnsi(text ?? ""), [text]);
  useLayoutEffect(() => {
    if (pinned.current) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [text]);
  return (
    <div
      ref={box}
      className="min-h-0 flex-1 overflow-auto overscroll-contain"
      onScroll={(e) => {
        const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
        pinned.current = scrollHeight - scrollTop - clientHeight < 60;
      }}
    >
      {text === null ?
        <p className="p-6 text-sm text-faint">{w.readingTerminal}</p>
      : <pre className="w-max min-w-full px-4 py-4 font-mono text-[length:var(--screen-size)] leading-(--screen-line) font-(--screen-weight) text-(--screen) @xl:px-6">{spans.length ? spans.map((s, i) => <span key={i} style={s.style}>{s.text}</span>) : w.blank}</pre>}
    </div>
  );
}

/** Split, zoom and close. */
export function PaneButtons({ id }: { id: number }) {
  const { layout, zoomed } = useStore((s) => activeTab(s.space));
  const count = panesOf(layout).length;
  const empty = useStore((s) => s.space.tabs.filter((t) => t.space === activeTab(s.space).space).length === 1) && "address" in layout && layout.address === null;
  const full = count >= MAX_PANES;
  const filled = panesOf(layout).some((p) => p.id === id && p.address !== null);
  return (
    <>
      <PaneButton label={w.splitRight} className="hidden @sm:grid" disabled={full} onClick={() => splitFrom(id, "row")}><Columns2 size="0.875rem" /></PaneButton>
      <PaneButton label={w.splitDown} className="hidden @sm:grid" disabled={full} onClick={() => splitFrom(id, "column")}><Rows2 size="0.875rem" /></PaneButton>
      {count > 1 && (
        <PaneButton label={zoomed ? w.unzoom : w.zoom} onClick={() => toggleZoom(id)}>{zoomed ? <Minimize2 size="0.875rem" /> : <Maximize2 size="0.875rem" />}</PaneButton>
      )}
      {!empty && <PaneButton label={filled ? w.closePaneAbout : w.closePane} onClick={() => removePane(id)}><X size="0.9375rem" /></PaneButton>}
    </>
  );
}

const PaneButton = ({ className = "", ...props }: React.ComponentProps<typeof IconButton>) => (
  <IconButton
    {...props}
    className={`size-6! rounded-md! touch:size-10! ${className}`}
  />
);

/** Shows that a pane can be dragged by its head, where there is somewhere to go. */
function Grip() {
  const useful = useStore(({ space }) => {
    const tab = activeTab(space);
    return !tab.zoomed && ("children" in tab.layout || space.tabs.some((t) => t !== tab && t.space === tab.space));
  });
  return useful && (
    <span
      title={w.movePane}
      className="absolute top-1/2 left-1/2 z-10 grid h-[1.125rem] w-7 -translate-1/2 cursor-grab place-items-center rounded bg-bg/85 text-faint opacity-0 group-hover/head:opacity-100 hover:bg-fill hover:text-fg active:cursor-grabbing touch:hidden"
    >
      <svg viewBox="0 0 12 7" className="h-[0.4375rem] w-3" fill="currentColor" aria-hidden>
        {[1, 6, 11].flatMap((x) => [1, 6].map((y) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1" />))}
      </svg>
    </span>
  );
}

function ZoomChip() {
  const { layout, zoomed } = useStore((s) => activeTab(s.space));
  return zoomed && <span className="shrink-0 rounded bg-accent/15 px-1.5 text-[0.65625rem] font-medium text-accent">{w.zoomed(panesOf(layout).length)}</span>;
}

/** An agent nobody has said anything to yet. Its session begins with the first message. */
function NewChat({ agent, terminal, starting }: { agent: string; terminal: Terminal; starting: boolean }) {
  return (
    <div className="grid min-h-0 flex-1 place-content-center justify-items-center gap-3 overflow-y-auto p-6 text-center">
      <ProviderIcon provider={agent} className="size-9" />
      <h2 className="text-lg font-medium">{w.newChat}</h2>
      <p className="max-w-full truncate text-[0.8125rem] text-faint">{tidyPath(terminal.cwd)}{terminal.branch && ` · ${terminal.branch}`}</p>
      <p role="status" className="flex h-5 items-center gap-2 text-[0.8125rem] text-muted">{starting && <><Spinner />{w.startingAgent(providerName(agent))}</>}</p>
    </div>
  );
}

/** One terminal, in a pane or, without one, filling a phone's screen. */
export function ChatView({ terminal, pane, onShowList }: { terminal: Terminal; pane?: number; onShowList?: () => void }) {
  const { address } = terminal;
  const chat = useChat(address);
  const terminalView = useStore((s) => inTerminal(s, address));
  // From the click on it is the agent's, though Herdr sees it only once it runs.
  const starting = useStore((s) => (terminal.provider ? undefined : s.starting[address]));
  const agent = terminal.provider ?? starting ?? null;
  const [picking, setPicking] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  useEffect(() => setKeyError(null), [address, terminalView]);

  const loading = !chat.epoch;
  const hasSession = chat.match !== null;
  // Without a session log, the screen is all there is to show.
  const fresh = starting !== undefined || isNew(chat);
  const showScreen = terminalView || !agent || (!loading && !hasSession && !fresh);
  const nothing = !chat.messages.length && !chat.outgoing.length && terminal.status !== "working";
  const blocked = terminal.status === "blocked";
  const failed = useStore((s) => s.asText.includes(address));
  const live = useLook().terminal === "live" && !failed;
  const shown = useShown(address);
  const typing = useRef<LiveHandle>(null);

  const pressKey = async (key: string) => {
    if (live && typing.current) return typing.current.press(key);
    setKeyError(null);
    try {
      await api.keys(address, [key]);
    } catch (e) {
      setKeyError(e instanceof ApiError ? e.message : w.keyNotSent);
    }
  };

  const ToolButton = pane === undefined ? IconButton : PaneButton;
  const size = pane === undefined ? "1.125rem" : "0.875rem";
  const tools = (
    <>
      {terminal.provider && (
        <ToolButton label={w.chooseSession} onClick={() => setPicking(true)}><History size={size} /></ToolButton>
      )}
      {(hasSession || fresh) && (
        <ToolButton label={terminalView ? w.showChat : w.showTerminal} onClick={() => setTerminalView(address, !terminalView)}>
          {terminalView ? <MessageSquareText size={size} /> : <SquareTerminal size={size} />}
        </ToolButton>
      )}
    </>
  );

  return (
    <div className="@container flex h-full min-w-0 flex-col">
      {pane === undefined ?
        <header className="flex items-center gap-1 border-b border-line px-2 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5">
          <IconButton label={w.showList} onClick={onShowList}><PanelLeft size="1.125rem" /></IconButton>
          <div className="min-w-0 flex-1 leading-tight">
            <h1 className="truncate text-[0.9375rem] font-semibold">{terminal.title}</h1>
            <p className="flex items-center gap-1.5 text-[0.78125rem] text-muted">
              <ProviderIcon provider={agent} className="size-3.5" />
              <span className="truncate">{projectOf(terminal)}</span>
            </p>
          </div>
          {tools}
          <Menu label={w.moreActions} icon={<Ellipsis size="1.125rem" />} end>
            {(close) => (
              <MenuItem icon={<CircleX size="1rem" className="text-bad" />} onClick={() => (close(), end([address], closeTerminal))}>
                {w.endOne(providerName(agent))}
              </MenuItem>
            )}
          </Menu>
        </header>
      : <header {...dragTerminal(address)} title={terminal.title} className="group/head relative flex h-8 shrink-0 items-center gap-2 px-3.5 text-[0.78125rem] touch:h-12">
          <Grip />
          <ProviderIcon provider={agent} className="size-3.5 opacity-60 group-data-active/pane:opacity-100" />
          <h1 className="shrink-0 font-medium text-muted group-data-active/pane:text-fg">{providerName(agent)}</h1>
          <span className="min-w-0 truncate text-faint" title={terminal.cwd}>
            {tidyPath(terminal.cwd) || projectOf(terminal)}{terminal.branch && ` · ${terminal.branch}`}
          </span>
          <ZoomChip />
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {blocked ?
              <span className="flex h-[1.125rem] items-center rounded-full bg-blocked/10 px-2 text-[0.65625rem] font-semibold text-blocked">{w.needsYou}</span>
            : terminal.status !== "idle" && <StatusMark terminal={terminal} />}
            {/* As in Herdr, while the pointer is on this row. */}
            <span className="flex opacity-0 not-group-hover/head:not-has-focus-visible:w-0 group-hover/head:opacity-100 has-focus-visible:opacity-100 touch:w-auto! touch:opacity-100">
              {tools}
              <PaneButtons id={pane} />
            </span>
          </span>
        </header>}

      {chat.match === "directory" && !terminalView && (
        <button type="button" onClick={() => setPicking(true)} className="border-b border-line bg-warn-fill px-4 py-2 text-left text-[0.8125rem] text-warn @xl:px-6">
          {w.guessedSession}
        </button>
      )}
      {!loading && !hasSession && !fresh && !terminalView && terminal.provider && (
        <p className="border-b border-line bg-fill px-4 py-2 text-[0.8125rem] text-muted @xl:px-6">
          {w.noSession}
        </p>
      )}

      {showScreen && live ?
        <Suspense fallback={<p className="flex-1 p-6 text-sm text-faint">{w.connecting}</p>}>
          <LiveTerminal key={address} address={address} rowsOfStep={agent === "claude-code" ? 3 : 1} shown={shown} handle={typing} onFail={() => showAsText(address)} />
        </Suspense>
      : showScreen ? <ScreenView key={address} text={chat.screen?.text ?? null} />
      : starting || (fresh && nothing) ? <NewChat agent={agent!} terminal={terminal} starting={starting !== undefined} />
      : loading ? <p className="flex-1 p-6 text-center text-sm text-faint">{w.loadingChat}</p>
      : <Transcript key={address} terminal={terminal} chat={chat} />}

      {/* With a keyboard, one types right into it. */}
      {showScreen && live && !touch.matches && !(blocked && !terminalView) ? null
      : blocked && !terminalView ?
        <Approval terminal={terminal} screen={chat.screen?.text ?? null} onOpenTerminal={() => setTerminalView(address, true)} />
      : <>
          {showScreen && (
            <div className="mx-auto w-full max-w-3xl border-t border-line px-3 pb-2 @xl:px-6">
              <KeyRow onPress={(key) => void pressKey(key)} />
              {keyError && <p role="alert" className="pt-1.5 text-sm text-bad">{keyError}</p>}
            </div>
          )}
          {!blocked && <Composer key={address} terminal={starting && !showScreen ? { ...terminal, provider: starting, status: "idle" } : terminal} starting={starting !== undefined && !showScreen} />}
        </>}
      {picking && <SessionPicker terminal={terminal} match={chat.match} onClose={() => setPicking(false)} />}
    </div>
  );
}
