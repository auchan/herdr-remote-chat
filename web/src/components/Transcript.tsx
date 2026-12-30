import { ArrowDown, CircleAlert } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clock, isAnswering } from "../lib/format";
import { w } from "../lib/i18n";
import { useLanguage } from "../lib/look";
import { type Chat, dismiss, loadEarlier, type Outgoing, sendText, setTerminalView } from "../lib/store";
import { toTurns, type Turn } from "../lib/turns";
import type { Terminal } from "../lib/types";
import { Markdown } from "./Markdown";
import { PictureViewer, Thumbnail } from "./Pictures";
import { Steps } from "./Steps";
import { Button, Spinner } from "./ui";

const bubble = "max-w-[85%] rounded-xl bg-fill px-3.5 py-2 touch:rounded-2xl touch:px-4 touch:py-2.5 break-words whitespace-pre-wrap";

const TurnView = memo(function TurnView({ turn, live }: { turn: Turn; live: boolean }) {
  useLanguage();
  if (turn.role === "user") {
    return (
      <article className="flex flex-col items-end gap-1" title={clock(turn.timestamp)}>
        {turn.images.length > 0 && (
          <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
            {turn.images.map((id, i) => (
              <Thumbnail
                key={id}
                pictures={turn.images.map((image) => ({ id: image }))}
                index={i}
                className="h-28 max-w-full min-w-12 rounded-xl"
                fit="h-full max-w-full object-cover"
              />
            ))}
          </div>
        )}
        {turn.blocks.length > 0 && (
          <div className={bubble}>{turn.blocks.map((b) => b.type === "text" && <span key={b.key}>{b.text}</span>)}</div>
        )}
      </article>
    );
  }
  return (
    <article className="space-y-3" title={clock(turn.timestamp)}>
      {turn.blocks.map((block, i) =>
        block.type === "text" ? <Markdown key={block.key} text={block.text} />
        : <Steps key={block.key} steps={block.steps} live={live && i === turn.blocks.length - 1} />)}
    </article>
  );
});

function OutgoingView({ address, message }: { address: string; message: Outgoing }) {
  return (
    <article className="flex flex-col items-end gap-1.5">
      {message.pictures.length > 0 && (
        <div className={`flex max-w-[85%] flex-wrap justify-end gap-2 ${message.state === "sending" ? "opacity-60" : ""}`}>
          {message.pictures.map(({ path }, i) => (
            <Thumbnail
              key={path}
              pictures={message.pictures.map((p) => ({ id: p.path, url: p.url }))}
              index={i}
              className="h-28 max-w-full min-w-12 rounded-xl"
              fit="h-full max-w-full object-cover"
            />
          ))}
        </div>
      )}
      {message.text && <div className={`${bubble} ${message.state === "sending" ? "opacity-60" : ""}`}>{message.text}</div>}
      {message.state === "failed" ?
        <div className="flex flex-wrap items-center justify-end gap-x-3 text-sm text-bad">
          <span className="flex items-center gap-1.5"><CircleAlert size="0.875rem" />{w.notSent(message.error ?? "")}</span>
          <button
            type="button"
            className="min-h-9 font-medium underline underline-offset-2"
            onClick={() => {
              dismiss(address, message.key);
              if (message.unsent) setTerminalView(address, true);
              else void sendText(address, message.text, message.pictures);
            }}
          >
            {message.unsent ? w.showTerminal : w.retry}
          </button>
          <button type="button" className="min-h-9 text-muted" onClick={() => dismiss(address, message.key)}>{w.remove}</button>
        </div>
      : <div className="text-xs text-faint">{message.state === "sending" ? w.sending : w.sent}</div>}
    </article>
  );
}

/**
 * Under a text it waits before it shows, as that is often the last one. It is as tall as the line
 * of steps that takes its place, and as far from the text, so that nothing moves then.
 */
function Working({ text, underText }: { text: string; underText: boolean }) {
  const [shown, setShown] = useState(!underText);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 1000);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className={`flex min-h-8 items-center gap-2 text-sm touch:min-h-10 ${underText ? "-mt-3" : ""}`}>
      <Spinner size="0.875rem" className="text-warn" />
      <span className="shimmer truncate">{text}</span>
    </div>
  );
}

export function Transcript({ terminal, chat }: { terminal: Terminal; chat: Chat }) {
  const turnsRef = useRef<Turn[]>([]);
  const turns = toTurns(chat.messages, turnsRef.current);
  useEffect(() => {
    turnsRef.current = turns;
  });

  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const [loading, setLoading] = useState(false);
  const toEnd = () => box.current?.scrollTo({ top: box.current.scrollHeight });

  // Follow the end while the reader is there, whatever makes the content or the box resize.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => pinned.current && toEnd());
    observer.observe(box.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);
  // Sending means wanting to see what happens next.
  useEffect(() => {
    pinned.current = true;
    toEnd();
  }, [chat.outgoing.length]);

  const busy = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const earlier = async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setFailed(null);
    try {
      await loadEarlier(terminal.address, () => (heightBefore.current = box.current?.scrollHeight ?? null));
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };
  // What is being read stays where it is when more comes above it.
  const heightBefore = useRef<number | null>(null);
  const firstId = chat.messages[0]?.id;
  useLayoutEffect(() => {
    if (heightBefore.current !== null) box.current!.scrollTop += box.current!.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [firstId]);

  const working = terminal.status === "working";
  const last = turns.at(-1);
  const end = last?.role === "assistant" ? last.blocks.at(-1) : undefined;
  // The line of steps at the end moves then, and one is enough.
  const stepsMove = isAnswering(terminal) && end?.type === "steps";
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={box}
        data-transcript
        className="h-full overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
          const distance = scrollHeight - scrollTop - clientHeight;
          pinned.current = distance < 80;
          setAway(distance > 400);
          // After a failure only the button tries again.
          if (chat.more && !failed && scrollTop < clientHeight) void earlier();
        }}
      >
        <div ref={content} className="mx-auto max-w-3xl space-y-6 px-4 pt-5 pb-7 @xl:px-6">
          {chat.more && (
            <div className="text-center">
              {failed && <p role="alert" className="pb-1 text-sm text-bad">{failed}</p>}
              <Button variant="quiet" disabled={loading} onClick={() => void earlier()}>
                {loading ? w.loading : w.earlier}
              </Button>
            </div>
          )}
          <PictureViewer address={terminal.address}>
            {turns.map((turn) => <TurnView key={turn.key} turn={turn} live={isAnswering(terminal) && turn === last} />)}
            {chat.outgoing.map((message) => <OutgoingView key={message.key} address={terminal.address} message={message} />)}
          </PictureViewer>
          {working && !stepsMove && (
            <Working key={end?.key} text={terminal.statusMsg || w.working} underText={!!end && !chat.outgoing.length} />
          )}
        </div>
      </div>
      {away && (
        <button
          type="button"
          aria-label={w.toLatest}
          onClick={toEnd}
          className="absolute bottom-3 left-1/2 grid size-10 -translate-x-1/2 place-items-center rounded-full border border-line bg-raised shadow-md"
        >
          <ArrowDown size="1.125rem" />
        </button>
      )}
    </div>
  );
}
