// Text with SGR colour codes, as the service sends it for the light terminal view.

import type { CSSProperties } from "react";

export interface Span {
  text: string;
  style?: CSSProperties;
}

interface Pen {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  inverse?: boolean;
}

/** One of the 256 colours: the theme's 16, a 6x6x6 cube and greys. */
export function paletteColor(n: number): string {
  if (n < 16) return `var(--ansi${n})`;
  const level = (v: number) => (v ? 55 + v * 40 : 0);
  const [r, g, b] = n < 232 ? [level(Math.floor((n - 16) / 36)), level(Math.floor((n - 16) / 6) % 6), level((n - 16) % 6)] : Array(3).fill(8 + (n - 232) * 10);
  return `rgb(${r} ${g} ${b})`;
}

/** The colour after 38 or 48, and how many of the numbers it took. */
function colorAt(codes: number[], at: number): [string | undefined, number] {
  if (codes[at] === 5) return [paletteColor(Math.min(255, codes[at + 1] ?? 0)), 2];
  if (codes[at] === 2) return [`rgb(${codes.slice(at + 1, at + 4).map((c) => Math.min(255, c || 0)).join(" ")})`, 4];
  return [undefined, 1];
}

function apply(pen: Pen, code: string): Pen {
  let next = { ...pen };
  const codes = code
    .split(";")
    .flatMap((part) => {
      const parts = part.split(":");
      if (parts.length === 1) return part;
      // With colons a colour may name its colour space: 38:2::r:g:b.
      if (/^[345]8$/.test(parts[0]!)) return parts[1] === "2" && parts.length > 5 ? [parts[0]!, "2", ...parts.slice(3, 6)] : parts;
      return part === "4:0" ? "24" : parts[0]!;
    })
    .map(Number);
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]!;
    if (c === 0) next = {};
    else if (c === 1) next.bold = true;
    else if (c === 2) next.dim = true;
    else if (c === 3) next.italic = true;
    else if (c === 4 || c === 21) next.underline = true;
    else if (c === 7) next.inverse = true;
    else if (c === 9) next.strike = true;
    else if (c === 22) next.bold = next.dim = undefined;
    else if (c === 23) next.italic = undefined;
    else if (c === 24) next.underline = undefined;
    else if (c === 27) next.inverse = undefined;
    else if (c === 29) next.strike = undefined;
    else if (c === 39) next.fg = undefined;
    else if (c === 49) next.bg = undefined;
    else if (c >= 30 && c < 38) next.fg = paletteColor(c - 30);
    else if (c >= 40 && c < 48) next.bg = paletteColor(c - 40);
    else if (c >= 90 && c < 98) next.fg = paletteColor(c - 82);
    else if (c >= 100 && c < 108) next.bg = paletteColor(c - 92);
    else if (c === 38 || c === 48 || c === 58) {
      const [color, used] = colorAt(codes, i + 1);
      if (c !== 58) next[c === 38 ? "fg" : "bg"] = color;
      i += used;
    }
  }
  return next;
}

function styleOf(pen: Pen): CSSProperties | undefined {
  const fg = pen.inverse ? (pen.bg ?? "var(--bg)") : pen.fg;
  const bg = pen.inverse ? (pen.fg ?? "var(--screen)") : pen.bg;
  const style: CSSProperties = {};
  if (fg) style.color = fg;
  if (bg) style.background = bg;
  if (pen.bold) style.fontWeight = "var(--screen-bold)";
  if (pen.dim) style.opacity = 0.6;
  if (pen.italic) style.fontStyle = "italic";
  if (pen.underline || pen.strike) style.textDecoration = [pen.underline && "underline", pen.strike && "line-through"].filter(Boolean).join(" ");
  return Object.keys(style).length ? style : undefined;
}

export function parseAnsi(text: string): Span[] {
  const spans: Span[] = [];
  let pen: Pen = {};
  text.split(/\x1b\[([\d;:]*)m/).forEach((part, i) => {
    if (i % 2) pen = apply(pen, part);
    else if (part) spans.push({ text: part, style: styleOf(pen) });
  });
  return spans;
}

export const plainText = (text: string) => text.replace(/\x1b\[[\d;:]*m/g, "");
