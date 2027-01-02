import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseAnsi } from "../lib/ansi";
import { api } from "../lib/api";
import { w } from "../lib/i18n";
import { asText, linesAbove, messagesAbove } from "../lib/scrollback";
import { type Chat, loadEarlier } from "../lib/store";
import type { Message } from "../lib/types";

/** Lines that each page of history adds. */
const PAGE = 800;

const look = "px-4 font-mono text-[length:var(--screen-size)] leading-(--screen-line) font-(--screen-weight) text-(--screen) @xl:px-6";

const Lines = memo(function Lines({ text }: { text: string }) {
  return useMemo(() => parseAnsi(text), [text]).map((s, i) => <span key={i} style={s.style}>{s.text}</span>);
});

const Said = memo(function Said({ message, picture }: { message: Message; picture: string }) {
  const text = asText(message, picture);
  return text && <p className={message.text ? "py-2" : "overflow-hidden text-ellipsis whitespace-pre"}><Lines text={text} /></p>;
});

/**
 * A terminal as text. Above its screen comes the history it keeps, or, where a program has the whole
 * screen and the terminal keeps none, what was said in the chat.
 */
export function TextTerminal({ address, chat }: { address: string; chat: Chat }) {
  /** History fetched so far, oldest first, and the end that goes with it: it stands still while someone reads further up. */
  const [read, setRead] = useState<{ pages: string[]; end: string; more: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const busy = useRef(false);

  const { screen } = chat;
  const fromChat = !!screen?.full && chat.match !== null && chat.match !== "directory";
  const history = fromChat ? null : read;
  const end = history?.end ?? screen?.text ?? null;
  const said = useMemo(() => (fromChat ? messagesAbove(chat.messages, screen!.text) : []), [fromChat, chat.messages, screen]);
  const more = fromChat ? chat.more : (history ?? screen)?.more ?? false;

  const box = useRef<HTMLDivElement>(null);
  const above = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const was = useRef({ height: 0, first: undefined as unknown });
  const first = fromChat ? chat.messages[0]?.id : history?.pages.length;
  // What is being read stays where it is, whatever comes above it.
  useLayoutEffect(() => {
    const { height } = was.current;
    const now = above.current?.offsetHeight ?? 0;
    const view = box.current!;
    if (pinned.current) view.scrollTop = view.scrollHeight;
    else if (first !== was.current.first || view.scrollTop >= height) view.scrollTop += now - height;
    was.current = { height: now, first };
  }, [first, said, end, more, failed]);

  const earlier = async () => {
    if (busy.current || end === null) return;
    busy.current = true;
    setFailed(null);
    try {
      if (fromChat) return await loadEarlier(address, () => {});
      const have = [...(history?.pages ?? []), end].join("\n");
      const lines = have.split("\n").length + PAGE;
      const { text, more } = await api.terminalHistory(address, lines);
      // Back at the end meanwhile, where the screen goes on.
      if (pinned.current) return;
      const page = linesAbove(text, have);
      if (page === null) setRead({ pages: [], end: text, more }); // drawn anew, as in another width
      else setRead({ pages: page ? [page, ...(history?.pages ?? [])] : (history?.pages ?? []), end, more: more && !!page });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
    }
  };

  return (
    <div
      ref={box}
      data-text-terminal
      className="min-h-0 flex-1 overflow-auto overscroll-contain [overflow-anchor:none]"
      onScroll={(e) => {
        const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
        pinned.current = scrollHeight - scrollTop - clientHeight < 60;
        if (pinned.current) setRead(null);
        // Well before the top, for it to be there in time. After a failure only the button tries again.
        else if (more && !failed && scrollTop < 3 * clientHeight) void earlier();
      }}
    >
      {end === null ?
        <p className="p-6 text-sm text-faint">{w.readingTerminal}</p>
      : <>
          <div ref={above} className="pt-4">
            {more && (
              <p className="h-8 px-4 text-sm text-faint @xl:px-6">
                {failed ? <button type="button" className="underline underline-offset-2" onClick={() => void earlier()}>{failed} · {w.retry}</button> : w.loading}
              </p>
            )}
            {said.length > 0 && (
              <div className={`${look} break-words whitespace-pre-wrap`}>
                {said.map((m) => <Said key={m.id} message={m} picture={w.image("")} />)}
                <p className="flex items-center gap-3 py-4 font-sans text-xs text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">{w.screenBelow}</p>
              </div>
            )}
            {history?.pages.map((page, i) => (
              <pre key={history.pages.length - i} className={`${look} w-max min-w-full`}><Lines text={page} /></pre>
            ))}
          </div>
          <pre className={`${look} w-max min-w-full pb-4`}>{end ? <Lines text={end} /> : w.blank}</pre>
        </>}
    </div>
  );
}
