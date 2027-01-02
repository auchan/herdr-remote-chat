import { useSyncExternalStore } from "react";
import { ApiError, api } from "./api";
import { currentLook, type Look, onLook } from "./look";
import {
  activeTab, closeIn, closeTab, dropOn, dropTab, fillPane, focusedPane, followHerdr, MAX_PANES, moveTab, ONE_TAB, openAddresses,
  panesOf, parseWorkspace, patchTab, type Place, resizeSplit, reveal, selectSpace, selectTab, type Side, type Split, splitPane, type Tab,
  toNewTab, type Workspace,
} from "./panes";
import { mergeMessages, sameMessage } from "./turns";
import type { AccessStatus, ChatUpdate, Message, Position, Machine, Provider, Space, SyncUpdate, Terminal } from "./types";

/** A picture already on the terminal's machine, and one to show here meanwhile. */
export interface SentPicture {
  path: string;
  url: string;
}

export interface Outgoing {
  key: number;
  text: string;
  pictures: SentPicture[];
  state: "sending" | "sent" | "failed";
  error?: string;
  /** It got as far as the agent's input, and waits there. */
  unsent?: boolean;
  /** Newest message when it was sent; its own log record comes later. */
  after: number;
}

export interface Chat {
  epoch: string;
  rev: number;
  match: ChatUpdate["match"];
  more: boolean;
  messages: Message[];
  /** `full`: the program has the whole screen and keeps what was before to itself. `more`: there is history to fetch. */
  screen: { hash: string; text: string; full: boolean; more: boolean; terminal: boolean } | null;
  /** There was a conversation to show at some point. */
  hadChat: boolean;
  outgoing: Outgoing[];
}

export interface OpenFile {
  address: string;
  path: string;
  line?: number;
}

type Connection = "connecting" | "online" | "offline" | "login" | "gateway";

interface State {
  connection: Connection;
  terminals: Terminal[] | null;
  spaces: Space[];
  machines: Machine[];
  coreError: string | null;
  access: AccessStatus | null;
  /** Kept for every terminal seen, so that switching back is instant. */
  chats: Record<string, Chat>;
  selected: string | null;
  /** How terminals are shown where someone chose, instead of as the settings say. */
  views: Record<string, Look["view"]>;
  /** Agents started here that Herdr doesn't report yet. */
  starting: Record<string, Provider>;
  /** Terminals whose own connection doesn't get through, shown as text. */
  asText: string[];
  /** Room for the list and panes next to each other. */
  wide: boolean;
  space: Workspace;
  /** Terminals someone wants to end while they are at work, or that didn't end. */
  ending: { terminals: Terminal[]; hide: () => void; error?: string } | null;
  /** Opened from a chat, shown beside it. */
  file: OpenFile | null;
  /** To open once Herdr lists it. */
  opening: string | null;
  /** The empty pane it was started for. */
  openingIn: Place | null;
}

const EMPTY_CHAT: Chat = { epoch: "", rev: 0, match: null, more: false, messages: [], screen: null, hadChat: false, outgoing: [] };

const wideScreen = matchMedia("(min-width: 768px)");

let state: State = {
  connection: "connecting",
  terminals: null,
  spaces: [],
  machines: [],
  coreError: null,
  access: null,
  chats: {},
  selected: null,
  views: {},
  starting: {},
  asText: [],
  wide: wideScreen.matches,
  space: ONE_TAB,
  ending: null,
  file: null,
  opening: null,
  openingIn: null,
};
/** As the terminal itself instead of a chat. */
export const inTerminal = (s: State, address: string) => (s.views[address] ?? currentLook().view) === "terminal";

const listeners = new Set<() => void>();
let revisions = { agents: 0, access: 0 };
let polling: AbortController | null = null;

export const getState = () => state;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
  if ("terminals" in patch || "space" in patch || "selected" in patch) look();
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

/** Nothing was said yet, so there is no log either. */
export const isNew = (chat: Chat) => chat.epoch === "new";

export const useChat = (address: string) => useStore((s) => s.chats[address] ?? EMPTY_CHAT);

function applyUpdate(update: SyncUpdate) {
  if (update.agents) {
    revisions.agents = update.agents.rev;
    const { terminals, spaces, machines = [], error } = update.agents;
    for (const { address, provider } of terminals) {
      if (!provider) continue;
      const before = state.terminals?.find((t) => t.address === address);
      // Someone started it by hand in the terminal in front of them, and is typing there.
      if (before && !before.provider && !state.starting[address] && shownAddresses(state).includes(address)) setView(address, "terminal");
      started(address);
    }
    set({ terminals, spaces, machines, coreError: error });
    // While Herdr can't be reached the list may be empty; that closes nothing.
    if (!error) settle();
  }
  if (update.access) {
    revisions.access = update.access.rev;
    set({ access: update.access });
  }
  for (const chat of update.chats ?? []) {
    const { epoch, hadChat } = state.chats[chat.address] ?? EMPTY_CHAT;
    // Its log couldn't be found, so the terminal is what one is looking at and typing into.
    // It stays; the chat is a click away.
    if (chat.match && epoch === "none" && !hadChat) setView(chat.address, "terminal");
    updateChat(chat.address, (old) => {
      const messages = mergeMessages(old.messages, chat);
      // Another log, as after `/clear`, counts from the start.
      const outgoing = chat.epoch === old.epoch ? old.outgoing : old.outgoing.map((o) => ({ ...o, after: -1 }));
      const arrived = (o: Outgoing) =>
        messages.some((m) => m.id > o.after && m.role === "user" && sameMessage(m, o));
      return {
        epoch: chat.epoch,
        rev: chat.rev,
        match: chat.match,
        hadChat: old.hadChat || chat.match !== null,
        more: chat.reset ? chat.more : old.more,
        messages,
        outgoing: outgoing.filter((o) => !arrived(o)),
      };
    });
  }
  for (const { address, hash, text, full, more } of update.screens ?? []) {
    updateChat(address, () => ({ screen: { hash, text, full, more, terminal: inTerminal(state, address) } }));
  }
}

/** The terminals on screen: every pane of the tab on a wide one, otherwise just the open one. */
function shownAddresses(s: State): string[] {
  if (!s.wide) return s.selected ? [s.selected] : [];
  const tab = activeTab(s.space);
  return tab.zoomed ? [focusedPane(tab).address ?? []].flat() : openAddresses(tab);
}

/** On screen now, not behind another tab or a zoomed pane. */
export const useShown = (address: string) => useStore((s) => shownAddresses(s).includes(address));

/** Turns told to Herdr while their agent has stayed on screen. */
const looked = new Map<string, number>();

/** What a person has in front of them stops being "done", here and in every other Herdr client.
 *  Once per turn: then marking it unread elsewhere isn't undone by a page nobody watches. */
function look() {
  const looking = !document.hidden && document.hasFocus() ? shownAddresses(state) : [];
  for (const address of looked.keys()) if (!looking.includes(address)) looked.delete(address);
  for (const address of looking) {
    const terminal = state.terminals?.find((t) => t.address === address);
    if (!terminal?.provider || looked.get(address) === terminal.turn) continue;
    looked.set(address, terminal.turn);
    if (terminal.unseen) api.seen(address, terminal.turn).catch(() => looked.delete(address));
  }
}
for (const event of ["focus", "blur"]) window.addEventListener(event, look);
document.addEventListener("visibilitychange", look);

export function showAsText(address: string) {
  if (state.asText.includes(address)) return;
  set({ asText: [...state.asText, address] });
  resync();
}

function position(): Position {
  const views = shownAddresses(state).map((address) => {
    const { epoch, rev, screen } = state.chats[address] ?? EMPTY_CHAT;
    const terminal = inTerminal(state, address);
    const live = currentLook().terminal === "live" && !state.asText.includes(address);
    return { address, epoch, rev, screen: screen?.terminal === terminal ? screen.hash : "", terminal, live };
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

const SAVED = "tabs";

/** Changes what is on screen, and follows exactly that from now on. */
function show(patch: Partial<Pick<State, "space" | "selected" | "wide">>) {
  const before = shownAddresses(state).join("\n");
  const next = { ...state, ...patch };
  if (next.wide) next.selected = focusedPane(activeTab(next.space)).address;
  const shown = shownAddresses(next);
  const open = next.wide ? next.space.tabs.flatMap(openAddresses) : shown;
  set({ ...next, views: Object.fromEntries(Object.entries(next.views).filter(([a]) => open.includes(a))) });
  if (state.wide && addressInUrl() !== state.selected) history.replaceState(history.state, "", urlOf(state.selected));
  if (patch.space) {
    // Each window keeps its own; a new one starts with the latest.
    const saved = JSON.stringify(state.space);
    sessionStorage.setItem(SAVED, saved);
    localStorage.setItem(SAVED, saved);
  }
  if (shown.join("\n") !== before) resync();
}

const spaceOf = (address: string) => state.terminals?.find((t) => t.address === address)?.space ?? "";
const showSelected = (selected: string | null) =>
  selected ? { selected, space: reveal(state.space, selected, spaceOf(selected)) } : { selected };

/** Brings the tabs in line with the terminals there are. */
function settle() {
  const { terminals, spaces, opening, openingIn } = state;
  if (!terminals) return;
  const found = opening !== null && terminals.some((t) => t.address === opening);
  if (found) set({ opening: null, openingIn: null });
  if (!state.wide) {
    if (found) openTerminal(opening);
    return;
  }
  const before = !found ? state.space
    : openingIn ? fillPane(state.space, opening, spaceOf(opening), openingIn)
    : reveal(state.space, opening, spaceOf(opening));
  const space = followHerdr(before, spaces, terminals);
  if (space !== state.space) show({ space });
}

export const frontTab = (id: number) => show({ space: selectTab(state.space, id) });
export const frontSpace = (id: string) => show({ space: selectSpace(state.space, id) });
/** Takes it off this page only: its terminals go on. */
export const hideTab = (id: number) => show({ space: closeTab(state.space, id) });
export const closeWholeTab = (id: number) =>
  end(openAddresses(state.space.tabs.find((t) => t.id === id)!), () => state.space.tabs.some((t) => t.id === id) && hideTab(id));
/** One that was in front comes back there: others may have been opened on the way. */
export const placeTab = (id: number, before: number | null, front: boolean) => {
  const space = moveTab(state.space, id, before);
  show({ space: front ? selectTab(space, id) : space });
};
export const openInNewTab = (address: string, before: number | null = null) => show({ space: toNewTab(state.space, address, before) });

function started(address: string) {
  if (!state.starting[address]) return;
  const { [address]: _, ...starting } = state.starting;
  set({ starting });
}

/** Opens a terminal that was just started, as soon as it is listed. */
export function openWhenListed(address: string, agent: Provider | null, openingIn: Place | null = null) {
  set({ opening: address, openingIn, starting: agent ? { ...state.starting, [address]: agent } : state.starting });
  // An agent that doesn't come up has left its reason in the terminal.
  if (agent) setTimeout(() => started(address), 20_000);
  settle();
}

function followUrl() {
  const selected = addressInUrl();
  if (selected !== state.selected) show(showSelected(selected));
}
window.addEventListener("popstate", () => {
  if (state.file && !history.state?.file) set({ file: null });
  followUrl();
});

/** On a phone it covers the chat, and going back closes it. */
export function openFile(file: OpenFile) {
  if (!state.wide && !state.file) history.pushState({ ...history.state, file: true }, "");
  set({ file });
}

export function closeFile() {
  // First, as pages in the frame have a history of their own.
  set({ file: null });
  if (history.state?.file) setTimeout(() => history.back());
}
wideScreen.addEventListener("change", () => {
  show({ wide: wideScreen.matches, ...showSelected(state.selected) });
  settle();
});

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

/** Changes the tab in front. */
const showTab = (patch: Partial<Tab>) => show({ space: patchTab(state.space, state.space.active, patch) });

export function focusPane(id: number) {
  if (id !== activeTab(state.space).focused) showTab({ focused: id });
}

export function splitFrom(id: number, dir: Split["dir"], address: string | null = null) {
  const tab = activeTab(state.space);
  if (panesOf(tab.layout).length >= MAX_PANES) return;
  const [layout, focused] = splitPane(tab.layout, id, dir, address);
  showTab({ layout, focused, zoomed: false });
}

/** Next to the focused pane, unless it is open already or that pane is free. */
export function openBeside(address: string) {
  const free = focusedPane(activeTab(state.space)).address === null;
  if (free || state.space.tabs.some((t) => openAddresses(t).includes(address))) openTerminal(address);
  else splitFrom(activeTab(state.space).focused, "row", address);
}

export function removePane(id: number) {
  const tab = activeTab(state.space);
  const pane = panesOf(tab.layout).find((p) => p.id === id)!;
  end(pane.address === null ? [] : [pane.address], () => {
    const now = state.space.tabs.find((t) => t.id === tab.id);
    if (now && panesOf(now.layout).some((p) => p.id === id && p.address === pane.address)) show({ space: closeIn(state.space, now, id) });
  });
}

const atWork = (t: Terminal) => (t.provider ? t.status === "working" || t.status === "blocked" : t.busy && !state.starting[t.address]);

/** Ends terminals as closing does in Herdr, and first hides them here. Asks before it stops any at work. */
export function end(addresses: string[], hide: () => void) {
  const terminals = (state.terminals ?? []).filter((t) => addresses.includes(t.address));
  if (terminals.some(atWork)) set({ ending: { terminals, hide } });
  else void endNow(terminals, hide);
}

export const dropEnding = () => set({ ending: null });

export async function endNow(terminals: Terminal[], hide: () => void) {
  set({ ending: null });
  hide();
  const results = await Promise.allSettled(terminals.map((t) => api.end(t.address)));
  // What Herdr no longer lists has ended all the same.
  const left = terminals.filter((t, i) => results[i]!.status === "rejected" && state.terminals?.some((now) => now.address === t.address));
  const failed = results.find((r) => r.status === "rejected");
  if (left.length && failed) set({ ending: { terminals: left, hide: () => {}, error: failed.reason instanceof Error ? failed.reason.message : String(failed.reason) } });
}
export const toggleZoom = (id: number) => showTab({ focused: id, zoomed: !activeTab(state.space).zoomed });
export const resizePanes = (split: number, ratio: number) =>
  showTab({ layout: resizeSplit(activeTab(state.space).layout, split, ratio) });
export const dropTerminal = (address: string, pane: number, side: Side) => show({ space: dropOn(state.space, address, pane, side) });

export const mergeTab = (id: number, pane: number, side: Side) => show({ space: dropTab(state.space, id, pane, side) });

const setView = (address: string, view: Look["view"]) => set({ views: { ...state.views, [address]: view } });

export function setTerminalView(address: string, on: boolean) {
  setView(address, on ? "terminal" : "chat");
  resync();
}

let nextKey = 1;

const hasLog = (chat?: Chat) => chat !== undefined && (chat.match !== null || isNew(chat));

export async function sendText(address: string, text: string, pictures: SentPicture[] = []) {
  const key = nextKey++;
  const change = (patch: Partial<Outgoing>) =>
    updateChat(address, (c) => ({ outgoing: c.outgoing.map((o) => (o.key === key ? { ...o, ...patch } : o)) }));
  updateChat(address, (c) => ({
    outgoing: [...c.outgoing, { key, text, pictures, state: "sending", after: c.messages.at(-1)?.id ?? -1 }],
  }));
  try {
    await api.send(address, text, pictures.map((p) => p.path));
    change({ state: "sent" });
    // Normally the log record replaces it. Commands leave none, and other machines have no log here.
    setTimeout(() => dismiss(address, key), hasLog(state.chats[address]) ? 60_000 : 4_000);
  } catch (error) {
    // It is in the agent's own input then, so sending it again would double it.
    const unsent = error instanceof ApiError && error.code === "picture";
    change({ state: "failed", unsent, error: error instanceof Error ? error.message : String(error) });
  }
}

export function dismiss(address: string, key: number) {
  updateChat(address, (c) => ({ outgoing: c.outgoing.filter((o) => o.key !== key) }));
}

/** `arrived` is called just before they are shown. */
export async function loadEarlier(address: string, arrived: () => void) {
  const { epoch, messages } = state.chats[address] ?? EMPTY_CHAT;
  if (!messages.length) return;
  const page = await api.history(address, messages[0]!.id, epoch);
  arrived();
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
  const space = parseWorkspace(sessionStorage.getItem(SAVED) ?? localStorage.getItem(SAVED)) ?? ONE_TAB;
  state = { ...state, space };
  const selected = addressInUrl();
  // Its space is known once the terminals are.
  if (state.wide) state = { ...state, opening: selected };
  show(state.wide ? {} : { selected });
  resync();
}

// Which terminals the service has to read depends on how they are shown.
let { terminal: mode, view } = currentLook();
onLook(() => {
  const next = currentLook();
  if (mode === next.terminal && view === next.view) return;
  if (mode !== next.terminal) set({ asText: [] });
  if (view !== next.view) set({ views: {} });
  ({ terminal: mode, view } = next);
  if (state.connection !== "login") resync();
});
