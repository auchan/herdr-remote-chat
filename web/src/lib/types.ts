export type Provider = "claude-code" | "codex" | "antigravity" | "pi";
export type Status = "blocked" | "error" | "done" | "working" | "idle" | "shell";

export interface Terminal {
  address: string;
  remote: boolean;
  provider: string | null;
  status: Status;
  statusKind?: string;
  statusMsg?: string;
  statusMs?: number;
  /** Without an agent: something other than the shell is running. */
  busy: boolean;
  /** How often it has stopped working. */
  turn: number;
  /** It counts as working only for what it left running, and is free for the next message. */
  background?: boolean;
  /** Nobody has looked since, on any device. */
  unseen: boolean;
  title: string;
  cwd: string;
  /** Herdr's space it is in. */
  space: string | null;
  branch: string | null;
}

/** Terminals as Herdr lays them out. */
export type Arrangement = string | { row: boolean; children: Arrangement[]; weights: number[] };

export interface Space {
  id: string;
  name: string;
  machine: string | null;
  folder: string;
  color: string | null;
  tabs: Arrangement[];
}

/** Another computer in Herdr. */
export interface Machine {
  name: string;
  state: "connecting" | "connected" | "needs_login" | "unreachable";
}

export interface ToolCall {
  id: string;
  name: string;
  kind: "command" | "read" | "edit" | "search" | "web" | "agent" | "plan" | "other";
  target?: string;
  input?: string;
  diff?: string;
  output?: string;
  /** Ids of the pictures in its result. */
  images?: string[];
  isError: boolean;
}

export interface Message {
  id: number;
  role: "user" | "assistant";
  text?: string;
  thinking?: string;
  tools?: ToolCall[];
  images?: string[];
  model?: string;
  timestamp?: string;
}

/** What an agent runs with. */
export interface Controls {
  model: string | null;
  effort: string | null;
  /** ask, edits, auto, plan, full or read. */
  mode: string | null;
  /** Tokens in the context. */
  used: number | null;
  window: number | null;
  percent: number | null;
}

export interface Choice {
  name: string;
  about: string;
}

export type AccessMode = "off" | "quick" | "named" | "tailscale";

export interface AccessStatus {
  phase: "stopped" | "starting" | "online" | "failed";
  mode: AccessMode;
  url: string | null;
  error: string | null;
  errorCode: string | null;
  actionUrl: string | null;
}

export interface AccessSettings {
  mode: AccessMode;
  autoStart: boolean;
  tunnelUrl: string;
  hasTunnelToken: boolean;
  /** Whether these are on disk, rather than only in effect until the bridge stops. */
  saved: boolean;
}

export interface ChatUpdate {
  address: string;
  epoch: string;
  rev: number;
  reset: boolean;
  match: "manual" | "exact" | "directory" | null;
  provider: Provider | null;
  more: boolean;
  messages: Message[];
}

export interface SyncUpdate {
  agents?: { rev: number; terminals: Terminal[]; spaces: Space[]; machines?: Machine[]; error: string | null };
  access?: AccessStatus & { rev: number };
  chats?: ChatUpdate[];
  screens?: { address: string; hash: string; text: string; full: boolean; more: boolean }[];
}

/** What the page has, so that the service sends only what differs. */
export interface Position {
  agents: number;
  access: number;
  views: { address: string; epoch: string; rev: number; screen: string; terminal: boolean; live: boolean }[];
}

export interface SessionSummary {
  provider: Provider;
  id: string;
  filePath: string;
  mtimeMs: number;
  title?: string;
  folder?: string;
}
