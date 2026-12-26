import { ChevronLeft, Columns2, History, Maximize2, MessageSquareText, Minimize2, Rows2, SquareTerminal, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { dragTerminal } from "../lib/drag";
import { projectOf } from "../lib/format";
import { w } from "../lib/i18n";
import { activeTab, MAX_PANES, panesOf } from "../lib/panes";
import { closeTerminal, removePane, setTerminalView, splitFrom, toggleZoom, useChat, useStore } from "../lib/store";
import type { Terminal } from "../lib/types";
import { Approval, KeyRow } from "./Approval";
import { StatusMark } from "./AgentList";
import { Composer } from "./Composer";
import { ProviderIcon } from "./ProviderIcon";
import { SessionPicker } from "./SessionPicker";
import { Transcript } from "./Transcript";
import { IconButton } from "./ui";

function ScreenView({ text }: { text: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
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
      : <pre className="w-max min-w-full px-4 py-4 font-mono text-xs leading-[1.45] @xl:px-6">{text || w.blank}</pre>}
    </div>
  );
}

/** Split, zoom and close. */
export function PaneButtons({ id }: { id: number }) {
  const { layout, zoomed } = useStore((s) => activeTab(s.space));
  const count = panesOf(layout).length;
  const empty = useStore((s) => s.space.tabs.length === 1) && "address" in layout && layout.address === null;
  const full = count >= MAX_PANES;
  return (
    <>
      <PaneButton label={w.splitRight} className="hidden @sm:grid" disabled={full} onClick={() => splitFrom(id, "row")}><Columns2 size={14} /></PaneButton>
      <PaneButton label={w.splitDown} className="hidden @sm:grid" disabled={full} onClick={() => splitFrom(id, "column")}><Rows2 size={14} /></PaneButton>
      {count > 1 && (
        <PaneButton label={zoomed ? w.unzoom : w.zoom} onClick={() => toggleZoom(id)}>{zoomed ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</PaneButton>
      )}
      {!empty && <PaneButton label={w.closePane} onClick={() => removePane(id)}><X size={15} /></PaneButton>}
    </>
  );
}

const PaneButton = ({ className = "", ...props }: React.ComponentProps<typeof IconButton>) => (
  <IconButton
    {...props}
    className={`size-7! touch:size-10! ${className}`}
  />
);

/** One terminal, in a pane or, without one, filling a phone's screen. */
export function ChatView({ terminal, pane }: { terminal: Terminal; pane?: number }) {
  const { address } = terminal;
  const chat = useChat(address);
  const terminalView = useStore((s) => s.asTerminal.includes(address));
  const [picking, setPicking] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  useEffect(() => setKeyError(null), [address, terminalView]);

  const loading = !chat.epoch;
  const hasSession = chat.match !== null;
  // Without a session log, the screen is all there is to show.
  const showScreen = terminalView || !terminal.provider || (!loading && !hasSession);
  const blocked = terminal.status === "blocked";

  const pressKey = async (key: string) => {
    setKeyError(null);
    try {
      await api.keys(address, [key]);
    } catch (e) {
      setKeyError(e instanceof ApiError ? e.message : w.keyNotSent);
    }
  };

  const ToolButton = pane === undefined ? IconButton : PaneButton;
  const size = pane === undefined ? 18 : 14;
  const tools = (
    <>
      {terminal.provider && !terminal.remote && (
        <ToolButton label={w.chooseSession} onClick={() => setPicking(true)}><History size={size} /></ToolButton>
      )}
      {hasSession && (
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
          <IconButton label={w.back} onClick={closeTerminal}><ChevronLeft size={22} /></IconButton>
          <div className="min-w-0 flex-1 leading-tight">
            <h1 className="truncate text-[15px] font-semibold">{terminal.title}</h1>
            <p className="flex items-center gap-1.5 text-[12.5px] text-muted">
              <ProviderIcon provider={terminal.provider} className="size-3.5" />
              <span className="truncate">{projectOf(terminal)}</span>
            </p>
          </div>
          {tools}
        </header>
      : <header {...dragTerminal(address)} className="flex h-9 shrink-0 items-center gap-2 border-b border-line pr-1.5 pl-2.5 text-[12.5px] touch:h-12">
          <ProviderIcon provider={terminal.provider} className="size-3.5" />
          <h1 className="min-w-0 truncate font-medium">{terminal.title}</h1>
          <span className="hidden min-w-0 flex-1 truncate text-faint @md:block" title={terminal.cwd}>{terminal.cwd || projectOf(terminal)}</span>
          <span className="ml-auto flex shrink-0 items-center">
            <span className="mr-1"><StatusMark terminal={terminal} /></span>
            {/* As in Herdr, on the pane in use and the one under the pointer. */}
            <span className="hidden group-hover/pane:flex group-data-active/pane:flex touch:flex">
              {tools}
              <PaneButtons id={pane} />
            </span>
          </span>
        </header>}

      {chat.match === "directory" && !terminalView && (
        <button type="button" onClick={() => setPicking(true)} className="border-b border-line bg-warn-fill px-4 py-2 text-left text-[13px] text-warn @xl:px-6">
          {w.guessedSession}
        </button>
      )}
      {!loading && !hasSession && terminal.provider && (
        <p className="border-b border-line bg-fill px-4 py-2 text-[13px] text-muted @xl:px-6">
          {terminal.remote ? w.remoteScreen : w.noSession}
        </p>
      )}

      {showScreen ? <ScreenView key={address} text={chat.screen?.text ?? null} />
      : loading ? <p className="flex-1 p-6 text-center text-sm text-faint">{w.loadingChat}</p>
      : <Transcript key={address} terminal={terminal} chat={chat} />}

      {blocked && !terminalView ?
        <Approval terminal={terminal} screen={chat.screen?.text ?? null} onOpenTerminal={() => setTerminalView(address, true)} />
      : <>
          {showScreen && (
            <div className="mx-auto w-full max-w-3xl border-t border-line px-3 pb-2 @xl:px-6">
              <KeyRow onPress={(key) => void pressKey(key)} />
              {keyError && <p role="alert" className="pt-1.5 text-sm text-bad">{keyError}</p>}
            </div>
          )}
          {!blocked && <Composer key={address} terminal={terminal} />}
        </>}
      {picking && <SessionPicker terminal={terminal} match={chat.match} onClose={() => setPicking(false)} />}
    </div>
  );
}
