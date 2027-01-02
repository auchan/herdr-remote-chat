import type { IBufferCell, Terminal } from "@xterm/xterm";

// Pictures of the Kitty graphics protocol that are placed by characters, as Claude Code does it. The
// program sends the picture once and then writes a character for each cell of it: the marks above the
// character count the row and the column, and its colour is the picture's id. The image addon doesn't
// know them, and as text they are boxes with marks all over the place. So the terminal gets a space for
// each, with the numbers in characters that are never seen, and the picture is drawn over the spaces.
// https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders

/** The space for a cell of a picture. After it come its numbers: variation selectors 17 to 256. */
const BLANK = " \ufe0f";
const FIRST = 0xe0100;
const NUMBERED = 240;
/** A picture may be told of a moment before it is there to be fetched. */
const TRIES = 4;
/** Enough for any screen and its history. */
const MOST = 200;

/** The marks for 0, 1, 2 and so on, by their code points: kitty's rowcolumn-diacritics.txt. */
const MARKS = (
  "305 30d-30e 310 312 33d-33f 346 34a-34c 350-352 357 35b 363-36f 483-487 592-595 597-599 59c-5a1 5a8-5a9 5ab-5ac 5af " +
  "5c4 610-617 657-65b 65d-65e 6d6-6dc 6df-6e2 6e4 6e7-6e8 6eb-6ec 730 732-733 735-736 73a 73d 73f-741 743 745 747 " +
  "749-74a 7eb-7f1 7f3 816-819 81b-823 825-827 829-82d 951 953-954 f82-f83 f86-f87 135d-135f 17dd 193a 1a17 1a75-1a7c " +
  "1b6b 1b6d-1b73 1cd0-1cd2 1cda-1cdb 1ce0 1dc0-1dc1 1dc3-1dc9 1dcb-1dcc 1dd1-1de6 1dfe 20d0-20d1 20d4-20d7 20db-20dc " +
  "20e1 20e7 20e9 20f0 2cef-2cf1 2de0-2dff a66f a67c-a67d a6f0-a6f1 a8e0-a8f1 aab0 aab2-aab3 aab7-aab8 aabe-aabf aac1 " +
  "fe20-fe26 10a0f 10a38 1d185-1d189 1d1aa-1d1ad 1d242-1d244"
).split(" ").flatMap((range) => {
  const [first, last = first] = range.split("-").map((code) => parseInt(code, 16)) as [number, number?];
  return Array.from({ length: last! - first + 1 }, (_, i) => first + i);
});
const NUMBERS = new Map(MARKS.map((code, i) => [String.fromCodePoint(code), i]));

/** The program's output with spaces for the cells of pictures. */
export function blanked(output: string): string {
  return output.replace(/\u{10eeee}(\p{M}*)/gu, (_, marks: string) => {
    const numbers = [...marks].map((mark) => NUMBERS.get(mark) ?? NUMBERED);
    // Without its number a column goes on from the one before, which does for the few that are too high.
    const known = numbers.findIndex((n) => n >= NUMBERED);
    return BLANK + numbers.slice(0, known < 0 ? 3 : known).map((n) => String.fromCodePoint(FIRST + n)).join("");
  });
}

export interface Tile {
  id: number;
  row: number;
  col: number;
}

/** What a cell shows of which picture. Marks left out go on from the cell before. */
export function tileOf(chars: string, color: number, before: Tile | null): Tile | null {
  if (!chars.startsWith(BLANK)) return null;
  const [row, col, high] = [...chars.slice(BLANK.length)].map((mark) => mark.codePointAt(0)! - FIRST);
  const same = before && (before.id & 0xffffff) === color && (row === undefined || row === before.row) ? before : null;
  return {
    id: high === undefined && col === undefined && same ? same.id : (high ?? 0) * 2 ** 24 + color,
    row: row ?? same?.row ?? 0,
    col: col ?? (same ? same.col + 1 : 0),
  };
}

interface Picture {
  cols: number;
  rows: number;
  image: ImageBitmap | null;
}

type Control = Record<string, string | undefined>;

/** The control data of a graphics command and its payload. */
export function readCommand(data: string): [Control, string] {
  const at = data.indexOf(";");
  const control = at < 0 ? data : data.slice(0, at);
  return [Object.fromEntries(control.split(",").map((part) => part.split("="))), at < 0 ? "" : data.slice(at + 1)];
}

/** Load it after the image addon, which gets what isn't for here. */
export class PlacedPictures {
  private pictures = new Map<number, Picture>();
  /** One that comes in parts. */
  private coming: { control: Control; parts: string[] } | null = null;
  /** How often each was asked for. */
  private asked = new Map<number, number>();
  private canvas = document.createElement("canvas");
  private disposed = false;
  private decoder = new TextDecoder();
  /** The last cell of the output so far, whose marks may still come. */
  private rest = "";

  /** `fetch` gives the sequences that brought a picture, or null if it isn't there. */
  constructor(private term: Terminal, private fetch: (id: number) => Promise<Uint8Array | null>) {
    this.canvas.style.cssText = "position:absolute;top:0;left:0;pointer-events:none;z-index:1";
    term.element!.querySelector(".xterm-screen")!.append(this.canvas);
    term.parser.registerApcHandler({ final: "G" }, (data) => this.take(data));
    term.onRender(({ start, end }) => this.draw(start, end));
  }

  dispose() {
    this.disposed = true;
    for (const { image } of this.pictures.values()) image?.close();
    this.pictures.clear();
    this.canvas.remove();
  }

  /** The program's output, for the terminal. */
  read(bytes: Uint8Array, first: boolean): string {
    if (first) {
      [this.decoder, this.rest] = [new TextDecoder(), ""];
      this.asked.clear();
    }
    const output = this.rest + this.decoder.decode(bytes, { stream: true });
    this.rest = /\u{10eeee}\p{M}*$/u.exec(output)?.[0] ?? "";
    return blanked(output.slice(0, output.length - this.rest.length));
  }

  /** The program sent these, perhaps in place of others. They are fetched once they are on screen. */
  renew(ids: number[]) {
    for (const id of ids) {
      this.forget(id);
      this.asked.delete(id);
    }
    this.term.refresh(0, this.term.rows - 1);
  }

  private async ask(id: number) {
    const before = this.asked.get(id) ?? 0;
    if (before >= TRIES) return;
    this.asked.set(id, TRIES); // not again while it is on its way
    const bytes = await this.fetch(id).catch(() => null);
    if (this.disposed || this.pictures.has(id)) return;
    if (bytes) return this.learn(bytes);
    setTimeout(() => {
      if (this.disposed || this.asked.get(id) !== TRIES) return;
      this.asked.set(id, before + 1);
      if (before + 1 < TRIES) this.term.refresh(0, this.term.rows - 1);
    }, 1000);
  }

  private learn(bytes: Uint8Array) {
    for (const [, data] of new TextDecoder().decode(bytes).matchAll(/\x1b_G([^\x1b]*)\x1b\\/g)) this.take(data!);
  }

  /** Whether it was for a picture placed by characters. */
  private take(data: string): boolean {
    const [control, payload] = readCommand(data);
    if (this.coming && !control.a) {
      this.coming.parts.push(payload);
      if (control.m !== "1") this.finish();
      return true;
    }
    const id = Number(control.i);
    if (control.a === "d") {
      if (control.d === "A") for (const known of [...this.pictures.keys()]) this.forget(known);
      if (control.d === "I") this.forget(id);
      return false;
    }
    if (control.U !== "1" || !id) return false;
    if (control.a === "T") {
      this.coming = { control, parts: [payload] };
      if (control.m !== "1") this.finish();
    } else if (control.a === "p") {
      const picture = this.pictures.get(id);
      if (picture) this.place(picture, control);
    }
    return true;
  }

  private forget(id: number) {
    this.pictures.get(id)?.image?.close();
    this.pictures.delete(id);
  }

  private place(picture: Picture, { c, r }: Control) {
    picture.cols = Number(c) || picture.cols;
    picture.rows = Number(r) || picture.rows;
    this.term.refresh(0, this.term.rows - 1);
  }

  private finish() {
    const { control, parts } = this.coming!;
    this.coming = null;
    const id = Number(control.i);
    const picture: Picture = { cols: 0, rows: 0, image: null };
    this.forget(id);
    this.pictures.set(id, picture);
    if (this.pictures.size > MOST) this.forget(this.pictures.keys().next().value!);
    this.place(picture, control);
    void this.decode(control, parts.join("")).then((image) => {
      if (this.disposed || this.pictures.get(id) !== picture) return image.close();
      picture.image = image;
      this.term.refresh(0, this.term.rows - 1);
    }).catch(() => {}); // its place stays empty
  }

  /** PNG is what agents send. */
  private async decode({ f }: Control, payload: string): Promise<ImageBitmap> {
    if (f !== "100") throw new Error("unsupported format");
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return createImageBitmap(new Blob([bytes], { type: "image/png" }));
  }

  private draw(start: number, end: number) {
    const { term, canvas } = this;
    const size = term.dimensions;
    const context = canvas.getContext("2d");
    if (!size || !context) return;
    const { cell, canvas: whole } = size.device;
    if (canvas.width !== whole.width || canvas.height !== whole.height) {
      [canvas.width, canvas.height] = [whole.width, whole.height];
      [start, end] = [0, term.rows - 1];
    }
    canvas.style.width = `${size.css.canvas.width}px`;
    canvas.style.height = `${size.css.canvas.height}px`;
    context.clearRect(0, start * cell.height, canvas.width, (end + 1 - start) * cell.height);
    const buffer = term.buffer.active;
    let reused: IBufferCell | undefined;
    for (let y = start; y <= end; y++) {
      const line = buffer.getLine(buffer.viewportY + y);
      if (!line?.translateToString().includes(BLANK)) continue;
      let before: Tile | null = null;
      /** Cells next to each other that show neighbouring parts are drawn as one. */
      let run: { x: number; length: number; tile: Tile } | null = null;
      const drawRun = () => run && this.drawRun(context, run.x, y, run.length, run.tile, cell);
      for (let x = 0; x < line.length; x++) {
        reused = line.getCell(x, reused);
        const tile: Tile | null = reused ? tileOf(reused.getChars(), reused.getFgColor(), before) : null;
        if (tile && run && before && tile.id === before.id && tile.row === before.row && tile.col === before.col + 1) run.length++;
        else {
          drawRun();
          run = tile && { x, length: 1, tile };
        }
        if (tile && !this.pictures.has(tile.id)) void this.ask(tile.id);
        before = tile;
      }
      drawRun();
    }
  }

  private drawRun(context: CanvasRenderingContext2D, x: number, y: number, length: number, tile: Tile, cell: { width: number; height: number }) {
    const { width, height } = cell;
    const { image, cols, rows } = this.pictures.get(tile.id) ?? {};
    if (!image || !cols || !rows) return;
    // As large as fits its cells, in the middle of them.
    const scale = Math.min((cols * width) / image.width, (rows * height) / image.height);
    const [w, h] = [image.width * scale, image.height * scale];
    context.save();
    context.beginPath();
    context.rect(x * width, y * height, length * width, height);
    context.clip();
    context.drawImage(image, (x - tile.col) * width + (cols * width - w) / 2, (y - tile.row) * height + (rows * height - h) / 2, w, h);
    context.restore();
  }
}
