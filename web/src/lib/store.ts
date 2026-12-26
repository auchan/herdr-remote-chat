import { useSyncExternalStore } from "react";
import { ApiError, api } from "./api";
import { mergeMessages } from "./turns";
import type { AccessStatus, ChatUpdate, Message, SyncUpdate, Terminal } from "./types";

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
  /** Show the terminal itself instead of the chat. */
  terminalView: boolean;
}

const EMPTY_CHAT: Chat = { epoch: "", rev: 0, match: null, more: false, messages: [], screen: null, outgoing: [] };

let state: State = {
  connection: "connecting",
  terminals: null,
  coreError: null,
  access: null,
  chats: {},
  selected: null,
  terminalView: false,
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
  const { chat, screen } = update;
  if (chat) {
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
  if (screen) {
    updateChat(screen.address, () => ({
      screen: { hash: screen.hash, text: screen.text, terminal: state.terminalView },
    }));
  }
}

function position(): Record<string, string> {
  const at: Record<string, string> = { agents: String(revisions.agents), access: String(revisions.access) };
  if (state.selected) {
    const chat = state.chats[state.selected] ?? EMPTY_CHAT;
    at.address = state.selected;
    at.epoch = chat.epoch;
    at.rev = String(chat.rev);
    at.terminal = String(state.terminalView);
    if (chat.screen?.terminal === state.terminalView) at.screen = chat.screen.hash;
  }
  return at;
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

const addressInUrl = () => {
  const match = /^#\/t\/(.+)$/.exec(location.hash);
  return match ? decodeURIComponent(match[1]!) : null;
};

function followUrl() {
  const selected = addressInUrl();
  if (selected === state.selected) return;
  set({ selected, terminalView: false });
  resync();
}
window.addEventListener("popstate", followUrl);

export function openTerminal(address: string) {
  const url = `#/t/${encodeURIComponent(address)}`;
  // From the list, add a step to go back from; between chats, stay one step deep.
  if (state.selected) history.replaceState(history.state, "", url);
  else history.pushState({ fromList: true }, "", url);
  followUrl();
}

export function closeTerminal() {
  if (history.state?.fromList) history.back();
  else {
    history.replaceState(null, "", location.pathname);
    followUrl();
  }
}

export function setTerminalView(terminalView: boolean) {
  set({ terminalView });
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
  state = { ...state, selected: addressInUrl() };
  resync();
}
