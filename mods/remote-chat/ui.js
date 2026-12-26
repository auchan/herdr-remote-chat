// The pieces of Herdr's Settings (frame/settings/main.js), so this looks like part of it.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { encode } from "./qr.js";

export const caption = (t, text, color = t.muted) =>
  div().px(2).pt(8).text_size(12).line_height("17px").text_color(color).child(text);

/** A titled card of rows. */
export function group(t, title, rows) {
  return v_flex()
    .w_full()
    .child(div().px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground).child(title))
    .child(
      v_flex()
        .w_full()
        .rounded(11)
        .border_1()
        .border_color(t.border)
        .bg(t.surface)
        .children(rows.map((row, i) => (i ? row.border_t(1).border_color(t.border) : row))),
    );
}

/** One setting: what it is on the left, the control on the right. */
export function row(t, title, about, control, aboutColor = t.muted) {
  return h_flex()
    .w_full()
    .min_h(52)
    .px(16)
    .py(12)
    .gap(12)
    .items_center()
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(3)
        .child(div().text_size(13.5).text_color(t.foreground).child(title))
        .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(aboutColor).child(about))),
    )
    .when(Boolean(control), (el) => el.child(div().flex_none().child(control)));
}

export function button(t, id, label, onClick, { primary = false, busy = false } = {}) {
  return h_flex()
    .id(id)
    .flex_none()
    .px(12)
    .py(5)
    .gap(6)
    .items_center()
    .rounded(7)
    .border_1()
    .border_color(primary ? t.solid : t.border)
    .bg(primary ? t.solid : t.raised)
    .text_size(13)
    .text_color(primary ? t.solid_foreground : t.foreground)
    .cursor_pointer()
    .hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover)))
    .on_click(onClick)
    .when(busy, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).spin(900)))
    .child(label);
}

export function toggle(t, id, on, onClick) {
  return div()
    .id(id)
    .w(36)
    .h(20)
    .rounded(10)
    .p(2)
    .cursor_pointer()
    .bg(on ? t.accent : t.hover)
    .flex()
    .when(on, (el) => el.justify_end())
    .on_click(onClick)
    .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
}

/** One of several choices; the whole row picks it. */
export function choice(t, id, title, about, on, onClick) {
  const dot = div()
    .size(16)
    .rounded(8)
    .border_1()
    .border_color(on ? t.accent : t.input)
    .flex()
    .items_center()
    .justify_center()
    .when(on, (el) => el.child(div().size(8).rounded(4).bg(t.accent)));
  return row(t, title, about, dot).id(id).cursor_pointer().on_click(onClick);
}

export const input = (t, state, focused) =>
  Input.new(state)
    .w(300)
    .h(32)
    .px(10)
    .rounded(7)
    .border_1()
    .border_color(focused ? t.accent : t.input)
    .bg(t.background)
    .text_size(13)
    .text_color(t.foreground);

/** Each QR line as runs of [dark, length], ready to draw. */
export function qrLines(text) {
  return encode(text, { border: 2 }).data.map((line) => {
    const runs = [];
    for (const dark of line) {
      if (runs.at(-1)?.[0] === dark) runs.at(-1)[1]++;
      else runs.push([dark, 1]);
    }
    return runs;
  });
}

/** Always black on white: some cameras can't read the inverse. */
export function qr(t, lines, unit = 5) {
  return v_flex()
    .flex_none()
    .p(4)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg("#ffffff")
    .children(
      lines.map((runs) =>
        h_flex()
          .h(unit)
          .children(runs.map(([dark, n]) => div().flex_none().w(n * unit).h(unit).bg(dark ? "#000000" : "#ffffff"))),
      ),
    );
}
