import { useSyncExternalStore } from "react";
import { ApiError, api } from "./api";
import { closePane, type Layout, MAX_PANES, ONE_PANE, panesOf, parseLayout, resizeSplit, showIn, type Split, splitPane } from "./panes";
import { mergeMessages } from "./turns";
import type { AccessStatus, ChatUpdate, Message, Position, SyncUpdate, Terminal } from "./types";

export interface Outgoing {
  key: number;
  text: string;
  state: "sending" | "sent" | "failed";
  error?: string;
  /** Newest message when it was sent; its own log record comes later. */
  after: number;
}

export interface Chat {
  epoch: string;
  rev: number;
  match: ChatUpdate["match"];
  more: boolean;
  messages: Message[];
  screen: { hash: string; text: string; terminal: boolean } | null;
  outgoing: Outgoing[];
}

type Connection = "connecting" | "online" | "offline" | "login" | "gateway";

interface State {
  connection: Connection;
  terminals: Terminal[] | null;
  coreError: string | null;
  access: AccessStatus | null;
  /** Kept for every terminal seen, so that switching back is instant. */
  chats: Record<string, Chat>;
  selected: string | null;
  /** Terminals shown as they are instead of as a chat. */
  asTerminal: string[];
  /** Room for the list and panes next to each other. */
  wide: boolean;
  layout: Layout;
  focused: number;
  /** The focused pane covers the others. */
  zoomed: boolean;
}

const EMPTY_CHAT: Chat = { epoch: "", rev: 0, match: null, more: false, messages: [], screen: null, outgoing: [] };

const wideScreen = matchMedia("(min-width: 768px)");

let state: State = {
  connection: "connecting",
  terminals: null,
  coreError: null,
  access: null,
  chats: {},
  selected: null,
  asTerminal: [],
  wide: wideScreen.matches,
  layout: ONE_PANE,
  focused: ONE_PANE.id,
  zoomed: false,
};
const listeners = new Set<() => void>();
let revisions = { agents: 0, access: 0 };
let polling: AbortController | null = null;

export const getState = () => state;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function updateChat(address: string, change: (chat: Chat) => Partial<Chat>) {
  const chat = state.chats[address] ?? EMPTY_CHAT;
  set({ chats: { ...state.chats, [address]: { ...chat, ...change(chat) } } });
}

export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(state),
  );
}

export const useChat = (address: string) => useStore((s) => s.chats[address] ?? EMPTY_CHAT);

const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

function applyUpdate(update: SyncUpdate) {
  if (update.agents) {
    revisions.agents = update.agents.rev;
    set({ terminals: update.agents.terminals, coreError: update.agents.error });
  }
  if (update.access) {
    revisions.access = update.access.rev;
    set({ access: update.access });
  }
  for (const chat of update.chats ?? []) {
    updateChat(chat.address, (old) => {
      const messages = mergeMessages(old.messages, chat);
      const arrived = (o: Outgoing) =>
        messages.some((m) => m.id > o.after && m.role === "user" && same(m.text ?? "", o.text));
      return {
        epoch: chat.epoch,
        rev: chat.rev,
        match: chat.match,
        more: chat.reset ? chat.more : old.more,
        messages,
        outgoing: old.outgoing.filter((o) => !arrived(o)),
      };
    });
  }
  for (const { address, hash, text } of update.screens ?? []) {
    updateChat(address, () => ({ screen: { hash, text, terminal: state.asTerminal.includes(address) } }));
  }
}

/** The terminals on screen: every pane on a wide one, otherwise just the open one. */
function shownAddresses(s: State): string[] {
  if (!s.wide) return s.selected ? [s.selected] : [];
  const panes = panesOf(s.layout).filter((p) => !s.zoomed || p.id === s.focused);
  return panes.flatMap((p) => p.address ?? []);
}

function position(): Position {
  const views = shownAddresses(state).map((address) => {
    const { epoch, rev, screen } = state.chats[address] ?? EMPTY_CHAT;
    const terminal = state.asTerminal.includes(address);
    return { address, epoch, rev, screen: screen?.terminal === terminal ? screen.hash : "", terminal };
  });
  return { ...revisions, views };
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

/** (Re)start the poll, for example because what we want to follow has changed. */
export function resync() {
  polling?.abort();
  const controller = new AbortController();
  polling = controller;
  void poll(controller.signal);
}

async function poll(signal: AbortSignal) {
  let failures = 0;
  while (!signal.aborted) {
    // A hidden page would only drain the battery. Becoming visible starts a new poll.
    if (document.hidden) return;
    try {
      // The server answers within 25 s; anything much longer is a dead connection.
      const update = await api.sync(position(), AbortSignal.any([signal, AbortSignal.timeout(40_000)]));
      if (signal.aborted) return;
      failures = 0;
      if (state.connection !== "online") set({ connection: "online" });
      applyUpdate(update);
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof ApiError ? error.code : "offline";
      if (code === "unauthorized" || code === "gateway") {
        set({ connection: code === "gateway" ? "gateway" : "login" });
        return;
      }
      // One dropped request is normal on a phone; don't alarm anyone yet.
      if (++failures > 1) set({ connection: "offline" });
      await sleep(Math.min(500 * 2 ** failures, 8_000), signal);
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.connection !== "login") resync();
});
window.addEventListener("online", resync);

// The open terminal is part of the URL, which makes the phone's back gesture work.
// On a wide screen it is the one in the focused pane.

const addressInUrl = () => {
  const match = /^#\/t\/(.+)$/.exec(location.hash);
  return match ? decodeURIComponent(match[1]!) : null;
};
const urlOf = (address: string | null) => (address ? `#/t/${encodeURIComponent(address)}` : location.pathname);

const LAYOUT = "panes";

/** Changes what is on screen, and follows exactly that from now on. */
function show(patch: Partial<Pick<State, "layout" | "focused" | "zoomed" | "selected" | "wide">>) {
  const before = shownAddresses(state).join("\n");
  const next = { ...state, ...patch };
  if (next.wide) next.selected = panesOf(next.layout).find((p) => p.id === next.focused)?.address ?? null;
  const shown = shownAddresses(next);
  set({ ...next, asTerminal: next.asTerminal.filter((a) => shown.includes(a)) });
  if (state.wide && addressInUrl() !== state.selected) history.replaceState(history.state, "", urlOf(state.selected));
  if (patch.layout) {
    // Each window keeps its own; a new one starts with the latest.
    const saved = JSON.stringify(state.layout);
    sessionStorage.setItem(LAYOUT, saved);
    localStorage.setItem(LAYOUT, saved);
  }
  if (shown.join("\n") !== before) resync();
}

/** The layout with `address` in view, and its pane in focus. */
function reveal(address: string): Pick<State, "layout" | "focused"> {
  const open = panesOf(state.layout).find((p) => p.address === address);
  if (open) return { layout: state.layout, focused: open.id };
  return { layout: showIn(state.layout, state.focused, address), focused: state.focused };
}

function followUrl() {
  const selected = addressInUrl();
  if (selected !== state.selected) show(selected ? { selected, ...reveal(selected) } : { selected });
}
window.addEventListener("popstate", followUrl);
wideScreen.addEventListener("change", () =>
  show({ wide: wideScreen.matches, ...(state.selected ? reveal(state.selected) : {}) }),
);

export function openTerminal(address: string) {
  // From the list on a phone, add a step to go back from; otherwise stay one step deep.
  if (state.wide || state.selected) history.replaceState(history.state, "", urlOf(address));
  else history.pushState({ fromList: true }, "", urlOf(address));
  followUrl();
}

/** Back to the list, on a phone. */
export function closeTerminal() {
  if (history.state?.fromList) history.back();
  else {
    history.replaceState(null, "", location.pathname);
    followUrl();
  }
}

export function focusPane(id: number) {
  if (id !== state.focused) show({ focused: id });
}

export function splitFrom(id: number, dir: Split["dir"], address: string | null = null) {
  if (panesOf(state.layout).length >= MAX_PANES) return;
  const [layout, focused] = splitPane(state.layout, id, dir, address);
  show({ layout, focused, zoomed: false });
}

/** Next to the focused pane, unless it is open already or that pane is free. */
export function openBeside(address: string) {
  const panes = panesOf(state.layout);
  const free = panes.find((p) => p.id === state.focused)?.address === null;
  if (free || panes.some((p) => p.address === address)) openTerminal(address);
  else splitFrom(state.focused, "row", address);
}

export function removePane(id: number) {
  const layout = closePane(state.layout, id);
  const panes = panesOf(layout);
  const focused = panes.some((p) => p.id === state.focused) ? state.focused : panes[0]!.id;
  show({ layout, focused, zoomed: false });
}

export const toggleZoom = (id: number) => show({ focused: id, zoomed: !state.zoomed });
export const resizePanes = (split: number, ratio: number) => show({ layout: resizeSplit(state.layout, split, ratio) });

export function setTerminalView(address: string, on: boolean) {
  const others = state.asTerminal.filter((a) => a !== address);
  set({ asTerminal: on ? [...others, address] : others });
  resync();
}

let nextKey = 1;

export async function sendText(address: string, text: string) {
  const key = nextKey++;
  const change = (patch: Partial<Outgoing>) =>
    updateChat(address, (c) => ({ outgoing: c.outgoing.map((o) => (o.key === key ? { ...o, ...patch } : o)) }));
  updateChat(address, (c) => ({
    outgoing: [...c.outgoing, { key, text, state: "sending", after: c.messages.at(-1)?.id ?? -1 }],
  }));
  try {
    await api.send(address, text);
    change({ state: "sent" });
    // Normally the log record replaces it. Commands leave none, and other machines have no log here.
    setTimeout(() => dismiss(address, key), state.chats[address]?.match ? 60_000 : 4_000);
  } catch (error) {
    change({ state: "failed", error: error instanceof Error ? error.message : String(error) });
  }
}

export function dismiss(address: string, key: number) {
  updateChat(address, (c) => ({ outgoing: c.outgoing.filter((o) => o.key !== key) }));
}

export async function loadEarlier(address: string) {
  const { epoch, messages } = state.chats[address] ?? EMPTY_CHAT;
  if (!messages.length) return;
  const page = await api.history(address, messages[0]!.id);
  updateChat(address, (c) =>
    c.epoch === epoch && c.messages[0]?.id === messages[0]!.id
      ? { messages: [...page.messages, ...c.messages], more: page.more }
      : {},
  );
}

export async function logIn(credentials: { code: string } | { token: string }) {
  await api.login(credentials);
  set({ connection: "connecting" });
  resync();
}

export async function logOut() {
  await api.logout();
  location.reload();
}

/** Pairing links look like `/#pair=CODE`; a fragment never reaches a server or its logs. */
export async function start() {
  const pairing = /^#pair=([A-Za-z0-9]+)$/.exec(location.hash);
  if (pairing) {
    history.replaceState(null, "", location.pathname);
    // An already paired device may open the link again; then the old login still works.
    await api.login({ code: pairing[1]! }).catch(() => {});
  }
  const layout = parseLayout(sessionStorage.getItem(LAYOUT) ?? localStorage.getItem(LAYOUT)) ?? ONE_PANE;
  const panes = panesOf(layout);
  state = { ...state, layout, focused: (panes.find((p) => p.address) ?? panes[0]!).id };
  const selected = addressInUrl();
  show(selected ? { selected, ...reveal(selected) } : {});
  resync();
}
