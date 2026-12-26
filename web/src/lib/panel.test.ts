import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error: plain JavaScript, which Herdr loads
import { api } from "../../../mods/remote-chat/service.js";
import { files } from "./herdr.mock";

let asked: [string, string][] = [];
const FOLDER = "/home/me/.config/herdr-remote-chat";

beforeEach(() => {
  asked = [];
  vi.stubGlobal("fetch", async (url: string, { headers }: { headers: Record<string, string> }) => {
    asked.push([url, headers.Authorization!]);
    return new Response("{}");
  });
  files[`${FOLDER}/token.txt`] = "the lasting token";
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of Object.keys(files)) delete files[name];
});

test("the panel follows the bridge to its port, with the key of this run", async () => {
  files[`${FOLDER}/runtime.json`] = JSON.stringify({ url: "http://127.0.0.1:50123", pid: 1, key: "this run" });
  await api("GET", "/api/status");
  expect(asked).toEqual([["http://127.0.0.1:50123/api/status", "Bearer this run"]]);
});

test("without a running bridge nobody is asked", async () => {
  await expect(api("GET", "/api/status")).rejects.toMatchObject({ code: "not_running" });
  files[`${FOLDER}/runtime.json`] = JSON.stringify({ url: "", pid: 0, key: "", error: "port_taken" });
  await expect(api("GET", "/api/status")).rejects.toMatchObject({ code: "port_taken" });
  expect(asked).toEqual([]);
});
