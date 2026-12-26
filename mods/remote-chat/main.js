// Remote Chat's settings: the bridge, signing in a phone, and how phones reach
// this computer. Herdr's own Settings takes no sections from mods, so this is a
// dialog that looks the same. Opened from the palette.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Scrollbar } from "gpui-base";
import { theme, settings, props, closeOverlay, checking, window } from "herdr";
import { Badge, openBadge } from "./badge.js";
import { strings } from "./i18n.js";
import { REPO, VERSION } from "./release.js";
import { api, autostart, installed, installService, localUrl, outdated, setAutostart, startService } from "./service.js";
import { button, caption, choice, group, input, qr, qrLines, row, toggle } from "./ui.js";

const SECTIONS = [
  { id: "status", icon: "mods/workspace-chrome/server.svg" },
  { id: "phone", icon: "mods/remote-chat/smartphone.svg" },
  { id: "access", icon: "mods/remote-chat/globe.svg" },
];

const MODES = ["off", "named", "tailscale", "quick"];

export default class RemoteChat extends View {
  init(_props, cx) {
    if (props()?.badge) {
      this.badge = new Badge(cx);
      return;
    }
    this.section = "status";
    this.online = null; // null until the first answer
    this.installed = null; // looked up while the service is down
    this.version = null;
    this.clients = 0;
    this.access = null;
    this.busy = null; // the id of the button at work
    this.error = null; // { code, message }
    this.pairing = null; // { code, url, link, lines }
    this.copied = false;
    this.saved = null; // access settings the bridge uses
    this.draft = null; // and as edited here
    this.focused = null;

    this.urlInput = this.field("url", "https://chat.example.com", (value) => {
      if (this.draft) this.draft.tunnelUrl = value.trim();
    });
    this.tokenInput = this.field("token", "", (value) => {
      this.newToken = value.trim();
    });
    this.tokenInput.set_masked(true);
    this.newToken = "";

    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    openBadge();
    this.poll(cx);
    cx.timer.every(2500, (cx) => {
      if (window()?.visible !== false) this.poll(cx);
    });
  }

  field(name, placeholder, onChange) {
    const state = InputState.new({ placeholder });
    state.on("change", (_e, cx) => {
      onChange(state.value());
      cx.notify();
    });
    state.on("focus", (_e, cx) => {
      this.focused = name;
      cx.notify();
    });
    state.on("blur", (_e, cx) => {
      if (this.focused === name) this.focused = null;
      cx.notify();
    });
    return state;
  }

  describe({ code, message }) {
    return strings().errors[code] ?? message;
  }

  async close() {
    this.badge?.close();
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  // The bridge -----------------------------------------------------------

  poll(cx) {
    cx.spawn(async (cx) => {
      if (await this.refresh()) cx.notify();
    });
  }

  /** Reads the bridge's state; true if anything shown changed. */
  async refresh() {
    const seen = () => JSON.stringify([this.online, this.installed, this.version, this.clients, this.access, this.pairing?.code, this.trouble, Boolean(this.draft)]);
    const before = seen();
    try {
      const status = await api("GET", "/api/status");
      this.online = true;
      this.trouble = null;
      this.installed = null;
      this.version = status.version;
      this.clients = status.clients;
      this.access = status.access;
      if (this.pairing && this.pairing.url !== this.access.url) this.pairing = null;
      if (!this.draft) this.edit(await api("GET", "/api/access"));
    } catch (e) {
      this.trouble = e?.code === "port_taken" ? e.code : null;
      this.installed ??= await installed();
      this.online = false;
      this.access = this.pairing = this.saved = this.draft = null;
    }
    return seen() !== before;
  }

  edit(saved) {
    this.saved = saved;
    this.draft = { ...saved };
    this.urlInput.set_value(saved.tunnelUrl);
    this.tokenInput.set_value("");
    this.newToken = "";
  }

  run(id, cx, work) {
    if (this.busy) return;
    this.busy = id;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work(cx);
      } catch (e) {
        this.error = { code: e?.code, message: String(e?.message || e) };
      } finally {
        this.busy = null;
      }
      await this.refresh();
      cx.notify();
    });
  }

  select(section, cx) {
    this.section = section;
    this.error = null;
    this.handle.focus();
    if (section === "phone" && !this.pairing && this.access?.phase === "online") this.pair(cx);
    cx.notify();
  }

  startBridge(cx) {
    this.run("bridge", cx, startService);
  }

  install(cx) {
    this.run("install", cx, async () => {
      try {
        await installService();
      } finally {
        this.installed = null;
      }
    });
  }

  stopBridge(cx) {
    this.run("bridge", cx, () => api("POST", "/api/shutdown"));
  }

  connect(cx, on) {
    this.run("connect", cx, () => api("POST", on ? "/api/access/start" : "/api/access/stop"));
  }

  /** The link carries a code that works once, for five minutes, and never the token. */
  openInBrowser(cx) {
    this.run("open", cx, async (cx) => {
      const { code } = await api("POST", "/api/pair");
      cx.open_url(`${await localUrl()}/#pair=${code}`);
      this.dismiss();
    });
  }

  pair(cx) {
    this.run("pair", cx, async (cx) => {
      const { code, url, expiresIn } = await api("POST", "/api/pair");
      if (!url) throw Object.assign(new Error("not connected"), { code: "not_connected" });
      const link = `${url}/#pair=${code}`;
      const pairing = { code, url, link, lines: qrLines(link) };
      this.pairing = pairing;
      this.copied = false;
      cx.timer.after(expiresIn * 1000, (cx) => {
        if (this.pairing !== pairing) return;
        this.pairing = null;
        cx.notify();
      });
    });
  }

  copyLink(cx) {
    cx.write_to_clipboard(this.pairing.link);
    this.copied = true;
    cx.timer.after(2500, (cx) => {
      this.copied = false;
      cx.notify();
    });
    cx.notify();
  }

  dirty() {
    const changed = ["mode", "autoStart", "tunnelUrl"].some((key) => this.draft[key] !== this.saved[key]);
    return changed || Boolean(this.newToken) || this.saved.saved === false;
  }

  save(cx) {
    this.run("save", cx, async () => {
      const { mode, autoStart, tunnelUrl } = this.draft;
      const body = { mode, autoStart, tunnelUrl };
      if (this.newToken) body.tunnelToken = this.newToken;
      this.edit(await api("PUT", "/api/access", body));
      await api("POST", "/api/access/start");
    });
  }

  // Sections -------------------------------------------------------------

  connectionText(w) {
    const { phase, url, mode, error, errorCode } = this.access;
    if (mode === "off") return w.phases.off;
    if (phase === "online" && url) return url;
    if (phase === "failed" && error) return this.describe({ code: errorCode, message: error });
    return w.phases[phase];
  }

  connectButton(t, w) {
    if (this.access.mode === "off") return button(t, "rc-choose", w.chooseConnection, (_e, cx) => this.select("access", cx));
    const on = this.access.phase === "online" || this.access.phase === "starting";
    return button(t, "rc-connect", on ? w.disconnect : w.connect, (_e, cx) => this.connect(cx, !on), { busy: this.busy === "connect" });
  }

  service(t, w) {
    const busy = this.busy === "bridge";
    if (this.busy === "install") return row(t, w.service, w.installing, button(t, "rc-install", w.install, () => {}, { busy: true }));
    if (this.online === null) return row(t, w.service, w.checking);
    if (this.online) return row(t, w.service, w.running(this.clients), button(t, "rc-stop", w.stop, (_e, cx) => this.stopBridge(cx), { busy }));
    if (this.installed) return row(t, w.service, w.errors[this.trouble] ?? w.notRunning, button(t, "rc-start", w.start, (_e, cx) => this.startBridge(cx), { primary: true, busy }));
    return row(t, w.service, w.notInstalled(REPO), button(t, "rc-install", w.install, (_e, cx) => this.install(cx), { primary: true }));
  }

  status(t, w) {
    const service = this.service(t, w);
    const start = row(t, w.autostart, w.autostartAbout, toggle(t, "rc-autostart", autostart(), (_e, cx) => {
      setAutostart(!autostart());
      cx.notify();
    }));
    if (!this.online || this.busy === "install") return group(t, w.sections.status, [service, start]);
    const update = row(t, w.update, w.updateAbout(this.version, VERSION), button(t, "rc-update", w.updateNow, (_e, cx) => this.install(cx), { primary: true }));
    return group(t, w.sections.status, [
      service,
      ...(outdated(this.version) ? [update] : []),
      start,
      row(t, w.phone, this.connectionText(w), this.connectButton(t, w), this.access.phase === "failed" ? t.blocked : t.muted),
      row(t, w.web, w.webAbout, button(t, "rc-open", w.open, (_e, cx) => this.openInBrowser(cx), { busy: this.busy === "open" })),
    ]);
  }

  phone(t, w) {
    if (this.access.phase !== "online")
      return group(t, w.sections.phone, [row(t, w.phoneUnreachable, this.connectionText(w), this.connectButton(t, w))]);
    const p = this.pairing;
    if (!p)
      return group(t, w.sections.phone, [
        row(t, w.qr, w.qrAbout, button(t, "rc-pair", w.create, (_e, cx) => this.pair(cx), { primary: true, busy: this.busy === "pair" })),
      ]);
    const step = (title, text) =>
      v_flex().gap(3)
        .child(div().text_size(13.5).text_color(t.foreground).child(title))
        .child(div().text_size(12).line_height("17px").text_color(t.muted).child(text));
    return group(t, w.sections.phone, [
      h_flex().w_full().p(16).gap(20).items_center()
        .child(qr(t, p.lines))
        .child(
          v_flex().flex_1().min_w(0).gap(14)
            .child(step(w.scan, w.qrAbout))
            .child(step(w.orType, w.typeAt(p.url.replace("https://", ""))))
            .child(div().text_size(18).font_family(settings().font_family ?? "JetBrains Mono").text_color(t.foreground).child(p.code))
            .child(
              h_flex().gap(8)
                .child(button(t, "rc-copy", this.copied ? w.copied : w.copyLink, (_e, cx) => this.copyLink(cx)))
                .child(button(t, "rc-again", w.newCode, (_e, cx) => this.pair(cx), { busy: this.busy === "pair" })),
            ),
        ),
    ]).child(caption(t, w.codeLost));
  }

  accessSettings(t, w) {
    const d = this.draft;
    const set = (key, value) => (_e, cx) => {
      d[key] = value;
      cx.notify();
    };
    const page = v_flex().w_full().gap(22).child(
      group(t, w.sections.access, MODES.map((mode) => choice(t, `rc-m-${mode}`, ...w.modes[mode], d.mode === mode, set("mode", mode)))),
    );
    if (d.mode === "off") return page;
    const rows = [row(t, w.autoConnect, null, toggle(t, "rc-auto", d.autoStart, set("autoStart", !d.autoStart)))];
    if (d.mode === "named")
      rows.unshift(
        row(t, w.publicUrl, null, input(t, this.urlInput, this.focused === "url")),
        row(t, w.tunnelToken, d.hasTunnelToken ? w.tokenSaved : w.tokenNeeded, input(t, this.tokenInput, this.focused === "token")),
      );
    return page.child(group(t, w.options, rows));
  }

  /** Stays in view under the page while there is something to save. */
  saveBar(t, w) {
    return h_flex().flex_none().px(28).py(12).gap(12).items_center().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(12).text_color(this.error ? t.blocked : t.muted)
        .child(this.error ? this.describe(this.error) : w.saveAbout))
      .child(button(t, "rc-undo", w.undo, (_e, cx) => { this.error = null; this.edit(this.saved); cx.notify(); }))
      .child(button(t, "rc-save", this.draft.mode === "off" ? w.save : w.saveAndConnect, (_e, cx) => this.save(cx),
        { primary: true, busy: this.busy === "save" }));
  }

  render() {
    if (this.badge) return this.badge.render();
    const t = theme();
    const w = strings();
    const viewport = globalThis.window.viewport_size();
    const zoom = settings().zoom;
    const ready = this.online && this.access && this.draft;
    const body = this.section === "status" || !ready ? this.status(t, w) : this.section === "phone" ? this.phone(t, w) : this.accessSettings(t, w);
    const saving = ready && this.section === "access" && this.dirty();

    const nav = v_flex().p(10).gap(2)
      .child(div().px(10).pt(6).pb(12).text_size(16).font_semibold().child("Remote Chat"))
      .children(SECTIONS.map((s) => {
        const on = s.id === this.section;
        return h_flex()
          .id(`rc-s-${s.id}`)
          .gap(10)
          .px(10)
          .py(7)
          .items_center()
          .rounded(7)
          .cursor_pointer()
          .bg(on ? t.raised : "#00000000")
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => this.select(s.id, cx))
          .child(svg(s.icon).size(15).text_color(on ? t.accent : t.dim))
          .child(div().flex_1().text_size(13.5).text_color(on ? t.foreground : t.muted).child(w.sections[s.id]));
      }));

    return h_flex()
      .id("remote-chat")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        this.dismiss();
        cx.stop_propagation();
      })
      .w_full()
      .h(Math.max(1, Math.min(520, (viewport.height * 0.85) / zoom - 2)))
      .min_h(0)
      .items_start()
      .text_color(t.foreground)
      .child(div().flex_none().w(170).h_full().border_r(1).border_color(t.border).child(nav))
      .child(
        v_flex().flex_1().min_w(0).h_full()
          .child(
            div().relative().flex_1().min_h(0)
              .child(
                div().id("rc-body").size_full().overflow_y_scroll().child(
                  div().px(28).py(22).child(body)
                    .when(Boolean(this.error) && !saving, (el) => el.child(caption(t, this.describe(this.error), t.blocked))),
                ),
              )
              .child(Scrollbar.vertical("rc-body").absolute().inset_0()),
          )
          .when(saving, (el) => el.child(this.saveBar(t, w))),
      );
  }
}
