import { describe, w } from "./i18n";
import type { AccessSettings, AccessStatus, Choice, Controls, Message, Position, Provider, SessionSummary, SyncUpdate } from "./types";

/** `unauthorized`: log in to the bridge. `gateway`: the login in front of it (Cloudflare Access) expired. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message = "",
  ) {
    super(describe(code, message));
  }
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  const raw = body instanceof Blob;
  try {
    response = await fetch(path, {
      method,
      signal,
      // Access answers expired sessions with a redirect to its login page on another origin.
      redirect: "manual",
      headers: body === undefined ? undefined : { "content-type": raw ? body.type : "application/json" },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError("offline");
  }
  if (response.type === "opaqueredirect") throw new ApiError("gateway");
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.code ?? "failed", data?.error ?? w.requestFailed(response.status));
  if (data === null) throw new ApiError("http");
  return data as T;
}

const get = <T>(path: string, params: Record<string, string> = {}, signal?: AbortSignal) =>
  request<T>("GET", `${path}?${new URLSearchParams(params)}`, undefined, signal);
const post = <T = unknown>(path: string, body: unknown = {}) => request<T>("POST", path, body);

/** Pictures in a chat are fetched by the page itself, `small` ones for thumbnails. */
export const pictureUrl = (address: string, id: string, small = false) =>
  `/api/image?${new URLSearchParams({ address, id, small: String(small) })}`;

/** One that an answer names by its file. */
export const namedPictureUrl = (address: string, path: string) => `/api/image/file?${new URLSearchParams({ address, path })}`;

/** A file that an answer links to. */
export interface LinkedFile {
  name: string;
  path: string;
  folder: string;
  size: number;
  /** Null for what isn't text. */
  text: string | null;
  cut: boolean;
  /** For a web page: what lets its frame load it, and files beside it. */
  page: string | null;
}

export const downloadUrl = (address: string, path: string) => `/api/download?${new URLSearchParams({ address, path })}`;

export const api = {
  sync: (position: Position, signal: AbortSignal) => request<SyncUpdate>("POST", "/api/sync", position, signal),
  login: (credentials: { code: string } | { token: string }) => post("/api/auth", credentials),
  logout: () => post("/api/logout"),
  history: (address: string, before: number, epoch: string) =>
    get<{ messages: Message[]; more: boolean }>("/api/history", { address, before: String(before), epoch }),
  sessions: (address: string, all: boolean) =>
    get<{ sessions: SessionSummary[]; current: string | null; byFolder?: boolean; goesOn?: boolean }>("/api/sessions", { address, all: String(all) }),
  /** The reply the agent proposes. */
  suggestion: (address: string) => get<{ text: string | null }>("/api/suggestion", { address }),
  /** Answers with the terminal that has the session now. */
  bind: (address: string, filePath: string | null, folder?: string) => post<{ address: string }>("/api/bind", { address, filePath, folder }),
  send: (address: string, text: string, pictures: string[] = []) => post("/api/send", { address, text, pictures }),
  openFile: (address: string, path: string) => post<LinkedFile>("/api/open", { address, path }),
  /** A terminal's screen with this many lines above it. */
  terminalHistory: (address: string, lines: number) => get<{ text: string; more: boolean }>("/api/terminal/history", { address, lines: String(lines) }),
  /** One in a terminal, as the program sent it. */
  terminalPicture: async (address: string, id: number) => {
    const response = await fetch(`/api/terminal/picture?${new URLSearchParams({ address, id: String(id) })}`, { redirect: "manual" });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  },
  putPicture: (address: string, picture: Blob) => post<{ path: string }>(`/api/pictures?${new URLSearchParams({ address })}`, picture),
  keys: (address: string, keys: string[], expect: string[] = []) => post("/api/keys", { address, keys, expect }),
  seen: (address: string, turn: number) => post("/api/seen", { address, turn }),
  putFile: (address: string, file: File) =>
    post<{ path: string }>(`/api/files?${new URLSearchParams({ address, name: file.name })}`, new Blob([file], { type: "application/octet-stream" })),
  controls: (address: string) => get<Controls>("/api/controls", { address }),
  choices: (address: string, of: "model" | "effort") => get<Choice[]>("/api/controls/choices", { address, of }),
  control: (address: string, set: "model" | "effort" | "mode", to: string) =>
    post<Controls>("/api/controls", { address, set, to }),
  contextWindow: (address: string) => post<Controls>("/api/controls/window", { address }),
  end: (address: string) => post("/api/end", { address }),
  interrupt: (address: string) => post("/api/interrupt", { address }),
  agents: (machine: string | null) => get<{ installed: Provider[] }>("/api/agents", machine ? { machine } : {}),
  folders: (path: string, machine: string | null) => get<{ path: string; parent: string | null; folders: string[] }>("/api/folders", machine ? { path, machine } : { path }),
  startTerminal: (where: { space: string } | { folder: string; machine: string | null }, agent: Provider | null) =>
    post<{ address: string }>("/api/terminals", { ...where, agent }),
  accessSettings: () => get<AccessSettings>("/api/access"),
  saveAccess: (settings: Omit<AccessSettings, "hasTunnelToken" | "saved"> & { tunnelToken?: string }) =>
    request<AccessSettings>("PUT", "/api/access", settings),
  startAccess: () => post<AccessStatus>("/api/access/start"),
  stopAccess: () => post<AccessStatus>("/api/access/stop"),
  pair: () => post<{ code: string; expiresIn: number; url: string | null }>("/api/pair"),
};
