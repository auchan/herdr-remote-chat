// Finds, installs, starts and talks to the service (the herdr-remote-chat program) on Windows,
// macOS and Linux. Run from a checkout, it is the one built there; otherwise it lives in
// ~/.config/herdr-remote-chat, downloaded from this panel's release.

import { exec, home, readTextFile, setShared, shared, window } from "herdr";
import { BRIDGE_BIN, BRIDGE_DIR } from "./config.js";
import { DOWNLOADS, VERSION } from "./release.js";

const windows = () => window()?.platform === "windows";
const native = (path) => (windows() ? path.replaceAll("/", "\\") : path);
const folder = () => BRIDGE_DIR || native(`${home()}/.config/herdr-remote-chat`);
const binFolder = () => native(`${folder()}/bin`);
const binary = () => BRIDGE_BIN || native(`${binFolder()}/herdr-remote-chat${windows() ? ".exe" : ""}`);
const runtimeFile = () => `${folder()}/${BRIDGE_BIN ? ".data/" : ""}runtime.json`;

/** Where the service is, and the key to it, which is only good while it runs. The lasting token is
 *  never sent: after a crash the port may be another program's. */
async function running() {
  let found = null;
  try {
    found = JSON.parse(await readTextFile(runtimeFile()));
  } catch { /* not running */ }
  if (found?.error) throw fail(found.error, found.error);
  if (!found?.port) throw fail("not_running", "not running");
  return { url: `http://127.0.0.1:${found.port}`, key: found.key };
}

export const localUrl = async () => (await running()).url;

export async function api(method, path, body) {
  const { url, key } = await running();
  const headers = { Authorization: `Bearer ${key}` };
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(url + path, { method, headers, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.code });
  return data;
}

const fail = (code, message) => Object.assign(new Error(message), { code });
const quote = (text) => `'${text.replace(/'/g, "''")}'`; // for PowerShell
const powershell = (script, options) =>
  exec("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", script], options);

/** Starts the service on its own, so that it outlives Herdr's window. */
export async function startService() {
  const [bin, dir] = [binary(), folder()];
  const r = windows()
    ? await powershell(`Start-Process -FilePath ${quote(bin)} -WorkingDirectory ${quote(dir)} -WindowStyle Hidden`)
    : await exec("sh", ["-c", 'cd "$1" && [ -x "$2" ] && { nohup "$2" >/dev/null 2>&1 </dev/null & }', "sh", dir, bin]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `exit code ${r.code}`);
}

/** Whether there is a program to start. A checkout's is taken for granted. */
export async function installed() {
  if (BRIDGE_BIN) return true;
  try {
    return (await exec(binary(), ["--version"], { timeout: 10_000 })).code === 0;
  } catch {
    return false;
  }
}

/** Whether the running service is older than this panel expects, and ours to replace. */
export function outdated(running) {
  if (BRIDGE_BIN || !running) return false;
  const [a, b] = [running, VERSION].map((v) => v.split(".").map(Number));
  const i = a.findIndex((n, i) => n !== b[i]);
  return i >= 0 && a[i] < b[i];
}

// Both download next to the program, check it against the release's SHA256SUMS, and leave it
// as `download`. Exit codes: see INSTALL_ERRORS.

const DOWNLOAD_WINDOWS = (base, dir) => `
$ErrorActionPreference = 'Stop'
$base = ${quote(base)}; $dir = ${quote(dir)}; $asset = 'herdr-remote-chat-windows-x64.exe'
$file = [IO.Path]::Combine($dir, 'download')
try { [void][IO.Directory]::CreateDirectory($dir) } catch { exit 13 }
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $web = New-Object Net.WebClient
  $sums = $web.DownloadString($base + '/SHA256SUMS')
  $web.DownloadFile($base + '/' + $asset, $file)
} catch { exit 10 }
$want = ''
foreach ($line in $sums -split '\\r?\\n') { $hash, $name = $line -split '\\s+\\*?', 2; if ($name -eq $asset) { $want = $hash } }
$have = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($file))).Replace('-', '')
if (-not $want -or $have -ne $want) { [IO.File]::Delete($file); exit 11 }
`;

const DOWNLOAD_UNIX = `
case $(uname -s) in Darwin) os=macos ;; Linux) os=linux ;; *) exit 12 ;; esac
case $(uname -m) in x86_64 | amd64) arch=x64 ;; arm64 | aarch64) arch=arm64 ;; *) exit 12 ;; esac
asset=herdr-remote-chat-$os-$arch
mkdir -p "$2" && cd "$2" || exit 13
get() { if command -v curl >/dev/null; then curl -fsSL -o "$2" "$1"; else wget -qO "$2" "$1"; fi; }
get "$1/SHA256SUMS" sums && get "$1/$asset" download || exit 10
want=$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1 }' sums)
rm -f sums
if command -v sha256sum >/dev/null; then have=$(sha256sum download); else have=$(shasum -a 256 download); fi
[ -n "$want" ] && [ "\${have%% *}" = "$want" ] || { rm -f download; exit 11; }
chmod +x download || exit 13
`;

// Windows keeps a program's file locked until it has fully exited, so try for a while.
const REPLACE_WINDOWS = (from, to) => `
foreach ($i in 1..60) {
  try { [IO.File]::Delete(${quote(to)}); [IO.File]::Move(${quote(from)}, ${quote(to)}); exit 0 } catch { Start-Sleep -Milliseconds 250 }
}
exit 13
`;

const INSTALL_ERRORS = { 10: "download_failed", 11: "download_damaged", 12: "unsupported_system", 13: "cannot_write" };

function check(r) {
  if (r.code !== 0) throw fail(INSTALL_ERRORS[r.code], r.stderr.trim() || `exit code ${r.code}`);
}

/** Downloads the service, or its newer version, and starts it. One that is running keeps
 *  running until the new one has arrived intact. */
export async function installService() {
  const dir = binFolder();
  const options = { timeout: 600_000 };
  check(windows() ? await powershell(DOWNLOAD_WINDOWS(DOWNLOADS, dir), options) : await exec("sh", ["-c", DOWNLOAD_UNIX, "sh", DOWNLOADS, dir], options));
  await api("POST", "/api/shutdown").then(stopped, () => {}); // not running
  const from = native(`${dir}/download`);
  try {
    check(windows() ? await powershell(REPLACE_WINDOWS(from, binary())) : await exec("mv", ["-f", from, binary()]));
  } catch (e) {
    await startService().catch(() => {}); // the old one, if there was one
    throw e;
  }
  await startService();
}

/** Waits until it is gone, up to 10 seconds. On Windows the file's lock does this. */
async function stopped() {
  for (let i = 0; i < 40 && !windows(); i++) {
    if (!(await running().catch(() => null))) return;
    await exec("sleep", ["0.25"]);
  }
}

const AUTOSTART = "remote-chat.autostart";

/** Whether the service starts with Herdr; on unless switched off. */
export const autostart = () => shared(AUTOSTART) !== false;
export const setAutostart = (on) => setShared(AUTOSTART, on);
