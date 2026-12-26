import { ChevronLeft, History, MessageSquareText, SquareTerminal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { projectOf, providerName } from "../lib/format";
import { w } from "../lib/i18n";
import { closeTerminal, setTerminalView, useChat, useStore } from "../lib/store";
import type { Terminal } from "../lib/types";
import { Approval, KeyRow } from "./Approval";
import { Composer } from "./Composer";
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
      : <pre className="w-max min-w-full px-4 py-4 font-mono text-xs leading-[1.45] sm:px-6">{text || w.blank}</pre>}
    </div>
  );
}

export function ChatView({ terminal }: { terminal: Terminal }) {
  const { address } = terminal;
  const chat = useChat(address);
  const terminalView = useStore((s) => s.terminalView);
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

  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="flex items-center gap-1 border-b border-line pt-[max(0.375rem,env(safe-area-inset-top))] pr-2 pb-1.5 pl-2 md:pl-5">
        <IconButton label={w.back} className="md:hidden" onClick={closeTerminal}><ChevronLeft size={22} /></IconButton>
        <div className="min-w-0 flex-1 leading-tight">
          <h1 className="truncate text-[15px] font-semibold">{terminal.title}</h1>
          <p className="truncate text-[12.5px] text-muted">{providerName(terminal.provider)} · {projectOf(terminal)}</p>
        </div>
        {terminal.provider && !terminal.remote && (
          <IconButton label={w.chooseSession} onClick={() => setPicking(true)}><History size={18} /></IconButton>
        )}
        {hasSession && (
          <IconButton label={terminalView ? w.showChat : w.showTerminal} onClick={() => setTerminalView(!terminalView)}>
            {terminalView ? <MessageSquareText size={18} /> : <SquareTerminal size={18} />}
          </IconButton>
        )}
      </header>

      {chat.match === "directory" && !terminalView && (
        <button type="button" onClick={() => setPicking(true)} className="border-b border-line bg-warn-fill px-4 py-2 text-left text-[13px] text-warn sm:px-6">
          {w.guessedSession}
        </button>
      )}
      {!loading && !hasSession && terminal.provider && (
        <p className="border-b border-line bg-side px-4 py-2 text-[13px] text-muted sm:px-6">
          {terminal.remote ? w.remoteScreen : w.noSession}
        </p>
      )}

      {showScreen ? <ScreenView key={address} text={chat.screen?.text ?? null} />
      : loading ? <p className="flex-1 p-6 text-center text-sm text-faint">{w.loadingChat}</p>
      : <Transcript key={address} terminal={terminal} chat={chat} />}

      {blocked && !terminalView ?
        <Approval terminal={terminal} screen={chat.screen?.text ?? null} onOpenTerminal={() => setTerminalView(true)} />
      : <>
          {showScreen && (
            <div className="mx-auto w-full max-w-3xl border-t border-line px-3 pb-2 sm:px-6">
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
