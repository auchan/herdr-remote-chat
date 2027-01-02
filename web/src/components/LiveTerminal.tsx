import "@xterm/xterm/css/xterm.css";
import { ImageAddon } from "@xterm/addon-image";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ITheme, Terminal as Emulator } from "@xterm/xterm";
import { Scaling } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { api } from "../lib/api";
import { w } from "../lib/i18n";
import { isTyping, LiveConnection, sequenceOf } from "../lib/live";
import { PlacedPictures } from "../lib/placed";
import { pastedPictures, upload } from "../lib/upload";
import { type Look, themeOf, touch, useLook } from "../lib/look";
import { Spinner } from "./ui";

// The terminal as in Herdr: drawn here from the program's own output, colours, images and all.

export interface LiveHandle {
  press: (key: string) => void;
}

/** Smaller than this, it scrolls instead. */
const MIN_FONT = 7;
const PAD = 10;

function colorsOf(look: Look): ITheme {
  const { colors: c } = themeOf(look);
  return {
    background: c.bg, foreground: c.screen, cursor: c.screen, cursorAccent: c.bg, selectionBackground: c.selection,
    black: c.ansi0, red: c.ansi1, green: c.ansi2, yellow: c.ansi3, blue: c.ansi4, magenta: c.ansi5, cyan: c.ansi6, white: c.ansi7,
    brightBlack: c.ansi8, brightRed: c.ansi9, brightGreen: c.ansi10, brightYellow: c.ansi11, brightBlue: c.ansi12,
    brightMagenta: c.ansi13, brightCyan: c.ansi14, brightWhite: c.ansi15,
  };
}

const fontOf = (look: Look) => ({
  fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--code-font-resolved") || "monospace",
  fontWeight: look.monoWeight as 400,
  fontWeightBold: Math.min(900, look.monoWeight + 300) as 700,
  lineHeight: look.lineHeight / 100,
});

/** herdr-core answers what programs ask their terminal. Our answers would reach them as typing. */
function answerNothing(term: Emulator) {
  const swallow = () => true;
  const { parser } = term;
  for (const id of [{ final: "c" }, { prefix: ">", final: "c" }, { prefix: "=", final: "c" }, { final: "n" }, { prefix: "?", final: "n" },
    { prefix: ">", final: "q" }, { intermediates: "$", final: "p" }, { prefix: "?", intermediates: "$", final: "p" }, { prefix: "?", final: "u" }])
    parser.registerCsiHandler(id, swallow);
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, swallow);
  parser.registerDcsHandler({ intermediates: "+", final: "q" }, swallow);
  for (const id of [4, 10, 11, 12]) parser.registerOscHandler(id, (data) => data.includes("?"));
}

/** The emulator takes a tap for itself, and the browser then makes no click of it. Programs and links wait for one. */
const TAP = "-xterm-gesturetap";

function clickOn(term: Emulator, screen: Element, { pageX, pageY }: MouseEvent) {
  const at = { bubbles: true, cancelable: true, view: window, detail: 1, clientX: pageX - scrollX, clientY: pageY - scrollY };
  const input = term.textarea!;
  // A phone's keyboard would come up with every tap. There, one types in the field below.
  const quiet = touch.matches && document.activeElement !== input;
  if (quiet) input.disabled = true;
  screen.dispatchEvent(new MouseEvent("mousemove", at)); // finds the link there
  screen.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 }));
  screen.dispatchEvent(new MouseEvent("mouseup", at));
  screen.dispatchEvent(new MouseEvent("mouseleave"));
  if (quiet) input.disabled = false;
}

/**
 * Programs that scroll by themselves are told in steps of the wheel. The emulator tells one for each
 * row the finger moves and one for each turn of the wheel, whatever a step is worth to the program,
 * and none once the finger is lifted. Here what they show moves as far as a page would.
 */
function scrollAsFar(term: Emulator, screen: Element, rowsOfStep: () => number, send: (steps: () => void) => void) {
  /** Steps in between go together, for the program then draws once for all of them. */
  const PAUSE = 40;
  let [moved, x, y] = [0, 0, 0];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The steps are made as turns of the wheel, which the emulator puts in the program's terms. */
  let telling = false;
  const tell = () => {
    timer = undefined;
    const row = term.dimensions?.css.cell.height;
    const steps = row ? Math.trunc(moved / (row * rowsOfStep())) : 0;
    if (!steps) return;
    moved -= steps * row! * rowsOfStep();
    const step = { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: Math.sign(steps) };
    send(() => {
      telling = true;
      for (let i = 0; i < Math.abs(steps); i++) screen.dispatchEvent(new WheelEvent("wheel", step));
      telling = false;
    });
    timer = setTimeout(tell, PAUSE);
  };
  /** Whether the program is told, rather than the history here being scrolled. */
  const told = () => term.modes.mouseTrackingMode !== "none" && term.modes.mouseTrackingMode !== "x10";
  const move = (by: number) => {
    if (by * moved < 0) moved = 0; // the other way at once
    moved += by;
    if (!timer) tell();
  };
  // Ahead of the emulator, which would tell its own.
  term.element!.addEventListener("wheel", (e) => {
    if (telling || !told() || !e.deltaY || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    [x, y] = [e.clientX, e.clientY];
    const row = term.dimensions?.css.cell.height ?? 0;
    move(e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? row : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row * term.rows : 1));
  }, { capture: true, passive: false });
  term.element!.addEventListener("-xterm-gesturestart", () => (moved = 0), true);
  term.element!.addEventListener("-xterm-gesturechange", (e) => {
    if (!told()) return;
    e.stopPropagation();
    const { translationY, clientX, clientY } = e as MouseEvent & { translationY: number };
    if (clientX !== undefined) [x, y] = [clientX, clientY]; // gliding, it has no place
    move(-translationY);
  }, true);
  return () => clearTimeout(timer);
}

export default function LiveTerminal({ address, rowsOfStep, shown, handle, onFail }: {
  address: string;
  /** How far the program scrolls for one step of the wheel. */
  rowsOfStep: number;
  /** Behind another tab it needs no connection. */
  shown: boolean;
  handle: React.Ref<LiveHandle>;
  onFail: () => void;
}) {
  const look = useLook();
  const box = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<{ term: Emulator; placed: PlacedPictures; link: LiveConnection | null; layOut: () => void } | null>(null);
  const [state, setState] = useState<"connecting" | "open" | "ended" | "failed">("connecting");
  const [foreign, setForeign] = useState(false);
  const [lost, setLost] = useState(0);
  const [sending, setSending] = useState<{ error?: string } | null>(null);
  const fail = useRef(onFail);
  fail.current = onFail;
  const rows = useRef(rowsOfStep);
  rows.current = rowsOfStep;
  const latest = useRef(look);
  latest.current = look;

  useImperativeHandle(handle, () => ({
    press: (key) => live.current?.link?.type(sequenceOf(key, live.current.term.modes.applicationCursorKeysMode)),
  }), []);

  useEffect(() => {
    const term = new Emulator({
      ...fontOf(latest.current),
      allowProposedApi: true, cursorBlink: true, scrollback: 2000, theme: colorsOf(latest.current),
      // For keys such as Shift+Enter, where a program asks for them.
      vtExtensions: { kittyKeyboard: true, win32InputMode: true },
    });
    answerNothing(term);
    term.open(host.current!);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.loadAddon(new ImageAddon());
    const placed = new PlacedPictures(term, (id) => api.terminalPicture(address, id));
    // Phones are spared the graphics processor; there, and without WebGL, it is drawn as ordinary text.
    if (!touch.matches) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch { /* no WebGL here */ }
    }

    term.attachCustomKeyEventHandler((e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && key === "v") return false; // the browser pastes
      if (mod && !e.altKey && key === "c" && (e.shiftKey || term.hasSelection())) {
        if (e.type === "keydown" && term.hasSelection()) {
          e.preventDefault();
          void navigator.clipboard?.writeText(term.getSelection());
          term.clearSelection();
        }
        return false;
      }
      return true;
    });
    // A program elsewhere can't read this device's clipboard: the picture goes there, and its path is pasted.
    const paste = async (e: ClipboardEvent) => {
      const pictures = pastedPictures(e.clipboardData);
      if (!pictures.length) return;
      e.preventDefault();
      e.stopPropagation();
      setSending({});
      try {
        for (const picture of pictures) {
          const path = await upload(address, picture);
          if (live.current?.term !== term) return;
          term.paste(path);
        }
        setSending(null);
      } catch (error) {
        setSending({ error: error instanceof Error ? error.message : String(error) });
        setTimeout(() => live.current?.term === term && setSending(null), 6000);
      }
    };
    // Ahead of the emulator, which only takes text.
    const place = host.current!;
    place.addEventListener("paste", paste, true);
    const screen = term.element!.querySelector(".xterm-screen")!;
    screen.addEventListener(TAP, (e) => clickOn(term, screen, e as MouseEvent));
    let together: string | null = null;
    term.onData((data) => {
      if (!isTyping(data)) return;
      if (together === null) live.current?.link?.type(data);
      else together += data;
    });
    const stopScrolling = scrollAsFar(term, screen, () => rows.current, (steps) => {
      together = "";
      steps();
      if (together) live.current?.link?.type(together);
      together = null;
    });

    /** A cell at the chosen size. Measured only there: rounded to whole pixels, others would give another number of columns each time. */
    let cell: { width: number; height: number; of: string } | null = null;
    /** Tells the service what would fit at the chosen size, and shows what there is as large as it can. */
    const layOut = (passes = 3) => {
      const { width, height } = box.current!.getBoundingClientRect();
      const drawn = term.dimensions?.css.cell;
      if (!drawn?.width || width < 40 || height < 40) return;
      const { monoSize, zoom } = latest.current;
      const wanted = Math.round((monoSize * zoom) / 20) / 5;
      const now = term.options.fontSize!;
      const again = (size: number) => {
        term.options.fontSize = size;
        requestAnimationFrame(() => live.current?.term === term && layOut(passes - 1));
      };
      const { fontFamily, fontWeight, lineHeight } = term.options;
      const of = [wanted, fontFamily, fontWeight, lineHeight, devicePixelRatio].join();
      if (cell?.of !== of) {
        if (now !== wanted && passes) return again(wanted);
        cell = { width: drawn.width, height: drawn.height, of };
      }
      const [room, tall] = [width - 2 * PAD, height - PAD];
      const fits: [number, number] = [Math.max(20, Math.floor(room / cell.width)), Math.max(5, Math.floor(tall / cell.height))];
      live.current?.link?.size(...fits);
      setForeign(term.cols !== fits[0] || term.rows !== fits[1]);
      const share = Math.min(room / (term.cols * drawn.width), tall / (term.rows * drawn.height));
      const next = term.cols <= fits[0] && term.rows <= fits[1] ? wanted : Math.max(MIN_FONT, Math.min(wanted, Math.floor(now * share * 5) / 5));
      if (next !== now && passes) again(next);
    };
    live.current = { term, placed, link: null, layOut };
    const watcher = new ResizeObserver(() => requestAnimationFrame(() => layOut()));
    watcher.observe(box.current!);
    return () => {
      watcher.disconnect();
      stopScrolling();
      place.removeEventListener("paste", paste, true);
      live.current = null;
      placed.dispose();
      term.dispose();
    };
  }, [address]);

  useEffect(() => {
    if (!shown || !live.current) return;
    const { term, placed, layOut } = live.current;
    const link = new LiveConnection(address, {
      onState: (next) => (next === "failed" ? fail.current() : setState(next)),
      onOutput: (bytes, first, drawn) => {
        if (first) term.reset();
        term.write(placed.read(bytes, first), drawn);
      },
      onPictures: (ids) => placed.renew(ids),
      onLost: () => setLost((n) => n + 1),
      // In its turn: what came before is still for the old size.
      onSize: (cols, rows) => term.write("", () => {
        term.resize(cols, rows);
        layOut();
      }),
    });
    live.current.link = link;
    layOut();
    return () => {
      link.close();
      if (live.current) live.current.link = null;
    };
  }, [address, shown]);

  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => setLost(0), 6000);
    return () => clearTimeout(timer);
  }, [lost]);

  useEffect(() => {
    const { term, layOut } = live.current ?? {};
    if (!term) return;
    term.options.theme = colorsOf(look);
    Object.assign(term.options, fontOf(look));
    const frame = requestAnimationFrame(() => layOut?.());
    return () => cancelAnimationFrame(frame);
  }, [look]);

  return (
    <div className="group/live relative min-h-0 flex-1">
      <div ref={box} className="absolute inset-0 overflow-auto overscroll-contain">
        <div ref={host} className="w-max px-[10px] pt-1" />
      </div>
      {state !== "open" && <p role="status" className="pointer-events-none absolute inset-x-0 top-2 text-center text-[0.8125rem] text-faint">{state === "ended" ? w.terminalGone : w.connecting}</p>}
      <div className="pointer-events-none absolute top-3 right-4 flex max-w-[80%] flex-col items-end gap-1.5 text-[0.75rem] *:rounded-md *:border *:border-line *:bg-raised *:px-2.5 *:py-1 *:shadow-sm">
        {sending && (
          <p role="status" className={`flex items-center gap-2 ${sending.error ? "text-bad" : "text-muted"}`}>
            {sending.error ?? <><Spinner className="text-warn" />{w.sendingPicture}</>}
          </p>
        )}
        {lost > 0 && <p role="alert" className="text-bad">{w.typingLost}</p>}
      </div>
      {state === "open" && foreign && (
        <button
          type="button"
          title={w.fitHereAbout}
          onClick={() => live.current?.link?.fit()}
          className="absolute right-4 bottom-3 flex items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-[0.75rem] text-muted opacity-0 shadow-sm group-hover/live:opacity-100 hover:text-fg focus-visible:opacity-100 touch:min-h-10 touch:opacity-90"
        >
          <Scaling size="0.8125rem" />{w.fitHere}
        </button>
      )}
    </div>
  );
}
