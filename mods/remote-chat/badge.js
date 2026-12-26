// The small "Remote" button in the title bar: whether phones can connect, and the way to the panel.
//
// It is also what runs us when Herdr starts: mods run only while something shows
// them, Herdr's own layouts take no additions, but a kept window comes back at
// every start.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, run, settings, shared, theme, window } from "herdr";
import { api, autostart, installed, startService } from "./service.js";
import { strings } from "./i18n.js";

const KEY = "remote-chat-badge";
const WIDTH = 82;

// Shared by every copy, until the mod is reloaded.
let openId = null;
let started = false;

/** Left of the window's buttons and of the Files and Changes buttons, where shown. In window
 *  pixels, which Herdr's zoom does not scale. */
function spot() {
  const zoom = settings().zoom;
  const buttons = window()?.buttons ? 116 : 12;
  const panels = shared("workspace.panels") ?? ["files", "changes"];
  const right = (buttons + panels.length * 84 + WIDTH) * zoom;
  return { x: Math.max(0, Math.round(globalThis.window.viewport_size().width - right)), y: Math.round(15 * zoom) };
}

/** Opens the sign's window unless it is open. Dragged elsewhere, it stays there. */
export function openBadge() {
  if (!openId) place();
}

function place() {
  const at = spot();
  openOverlay({ mod: "remote-chat", props: { badge: true, x: at.x }, kind: "window", frame: "none", key: KEY, keep: true, at });
}

export class Badge {
  constructor(cx) {
    this.id = openId = props().overlay;
    this.x = props().x;
    this.clients = 0;
    this.access = null;
    const first = !started;
    started = true;
    cx.spawn(async (cx) => {
      await this.refresh(cx);
      if (first && !this.online && autostart() && (await installed()))
        await startService().catch((e) => console.error("Remote Chat didn't start:", e));
    });
    cx.timer.every(4000, (cx) => {
      if (window()?.visible !== false) cx.spawn((cx) => this.refresh(cx));
    });
    // Follow the window's edge. Opening the same key again would keep the old spot, so close first.
    cx.timer.every(500, () => {
      if (window()?.visible === false || this.id !== openId || spot().x === this.x) return;
      closeOverlay(this.id);
      place();
    });
  }

  async refresh(cx) {
    const before = JSON.stringify([this.clients, this.access]);
    try {
      const status = await api("GET", "/api/status");
      this.online = true;
      this.clients = status.clients;
      this.access = status.access;
    } catch {
      this.online = false;
      this.access = null;
    }
    if (JSON.stringify([this.clients, this.access]) !== before) cx.notify();
  }

  close() {
    if (openId === this.id) openId = null;
  }

  render() {
    const t = theme();
    const w = strings();
    const phase = this.access?.phase ?? "stopped";
    const color = { stopped: t.dim, starting: t.working, online: t.ansi2, failed: t.blocked }[phase];
    return h_flex()
      .id("rc-badge")
      .w(WIDTH)
      .h(26)
      .gap(6)
      .items_center()
      .justify_center()
      .rounded(7)
      .bg(t.raised)
      .text_size(12)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(phase === "online" ? w.phones.online(this.clients) : w.phones[phase])
      .on_click(() => run("mod.open", { name: "remote-chat" }))
      .child(svg("mods/remote-chat/smartphone.svg").size(12).text_color(t.muted))
      .child(w.remote)
      .child(div().size(6).rounded(3).bg(color));
  }
}
