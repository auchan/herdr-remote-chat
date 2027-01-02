// The connection of one live terminal. It carries the program's own output, so an emulator can draw it.

import { Inflate } from "fflate";

export interface LiveEvents {
  /** The program's output. Call `drawn` once it is on screen, which lets more come. */
  onOutput: (bytes: Uint8Array, first: boolean, drawn: () => void) => void;
  /** The program sent these pictures, which are fetched apart from its output. */
  onPictures: (ids: number[]) => void;
  onSize: (cols: number, rows: number) => void;
  /** What was typed waited too long for something else to be entered, and was thrown away. */
  onLost: () => void;
  onState: (state: "connecting" | "open" | "ended" | "failed") => void;
}

const [OUTPUT, SIZE, PICTURES, PACKED] = [0, 3, 4, 5];

/** Unpacks output, of which each part builds on those before. */
export function unpacker(): (packed: Uint8Array) => Uint8Array {
  let parts: Uint8Array[] = [];
  const inflate = new Inflate((part) => parts.push(part));
  return (packed) => {
    parts = [];
    inflate.push(packed);
    if (parts.length === 1) return parts[0]!;
    const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  };
}

/** Without a single byte in so many tries, something on the way doesn't let it through. */
const TRIES = 3;

export class LiveConnection {
  private socket: WebSocket | null = null;
  private fits: [number, number] | null = null;
  /** Fit the terminal on connecting: the person just came to it, or it fitted when the connection broke. */
  private fitting = true;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private stopped = false;

  constructor(private address: string, private events: LiveEvents) {
    document.addEventListener("visibilitychange", this.visible);
    window.addEventListener("online", this.visible);
    this.visible();
  }

  /** A hidden page would only drain the battery. */
  private visible = () => {
    if (this.stopped) return;
    if (document.hidden) {
      this.drop();
      this.fitting = true;
    } else if (!this.socket) this.open();
  };

  private open() {
    clearTimeout(this.retry);
    this.events.onState("connecting");
    const url = new URL(`/api/terminal?address=${encodeURIComponent(this.address)}&packed=true`, location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.binaryType = "arraybuffer";
    let first = true;
    const unpack = unpacker();
    socket.onopen = () => {
      if (this.fitting) this.say("fit");
      if (this.fits) this.say({ size: this.fits });
    };
    socket.onmessage = ({ data }) => {
      if (typeof data === "string") {
        const { closed, lost } = JSON.parse(data) as { closed?: string; error?: string; lost?: boolean };
        if (lost) this.events.onLost();
        if (closed !== undefined) {
          this.stopped = true;
          this.events.onState("ended");
        }
        return;
      }
      const bytes = new Uint8Array(data as ArrayBuffer);
      const body = bytes[0] === PACKED ? unpack(bytes.subarray(1)) : bytes.subarray(1);
      if (bytes[0] === SIZE) {
        const view = new DataView(body.buffer, body.byteOffset);
        const [cols, rows] = [view.getUint16(0, true), view.getUint16(2, true)];
        // Another size means that someone elsewhere took over: a broken connection is no reason to take it back.
        this.fitting = cols === this.fits?.[0] && rows === this.fits[1];
        this.events.onSize(cols, rows);
      } else if (bytes[0] === PICTURES) {
        const view = new DataView(body.buffer, body.byteOffset);
        this.events.onPictures(Array.from({ length: body.length >> 2 }, (_, i) => view.getUint32(i * 4, true)));
      } else if (bytes[0] === OUTPUT || bytes[0] === PACKED) {
        this.events.onOutput(body, first, () => this.socket === socket && this.say({ ack: body.length }));
        if (first) this.events.onState("open");
        first = false;
        this.failures = 0;
      }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.stopped || document.hidden) return;
      if (++this.failures >= TRIES) this.events.onState("failed");
      this.retry = setTimeout(() => this.open(), Math.min(15_000, 500 * 2 ** this.failures));
    };
  }

  private drop() {
    clearTimeout(this.retry);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private say(message: { ack: number } | { size: [number, number] } | "fit") {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  type(text: string) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(new TextEncoder().encode(text));
  }

  /** What fits here; the terminal takes it on if nobody else has it open. */
  size(cols: number, rows: number) {
    if (this.fits?.[0] === cols && this.fits[1] === rows) return;
    this.fits = [cols, rows];
    this.say({ size: this.fits });
  }

  /** Make the terminal fit here, also for those who have it open elsewhere. */
  fit() {
    this.say("fit");
  }

  close() {
    this.stopped = true;
    document.removeEventListener("visibilitychange", this.visible);
    window.removeEventListener("online", this.visible);
    this.drop();
  }
}

const NAMED: Record<string, string> = { enter: "\r", esc: "\x1b", tab: "\t", "shift+tab": "\x1b[Z", backspace: "\x7f", space: " " };
const ARROWS: Record<string, string> = { up: "A", down: "B", right: "C", left: "D" };

/** What a key of the on-screen row types. */
export function sequenceOf(key: string, applicationCursor: boolean): string {
  if (ARROWS[key]) return `\x1b${applicationCursor ? "O" : "["}${ARROWS[key]}`;
  const ctrl = /^ctrl\+([a-z])$/.exec(key);
  if (ctrl) return String.fromCharCode(ctrl[1]!.charCodeAt(0) - 96);
  return NAMED[key] ?? key;
}

/** Reports the emulator makes by itself, which nobody typed: focus, and the pointer passing over. */
export function isTyping(data: string): boolean {
  if (data === "\x1b[I" || data === "\x1b[O") return false;
  const mouse = /^\x1b\[<(\d+);\d+;\d+[Mm]$/.exec(data);
  return !mouse || (Number(mouse[1]) & 35) !== 35;
}
