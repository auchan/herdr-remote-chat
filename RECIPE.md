# Remote Chat

A polished conversation UI for Claude Code, Codex, Antigravity and Pi in Herdr, on your phone and in any PC browser: readable chats, expandable diffs, approvals, images, tabs and split panes, with the live terminal one tap away. Connect from anywhere via Cloudflare or Tailscale. In Herdr itself, a small **Remote** button in the title bar shows whether other devices can connect; clicking it opens a panel that looks like Herdr's own Settings, where you start the service, sign in a phone with a QR code and choose how phones reach this computer. The agents open in the browser of the phone or PC. That page is served by a separate program, `herdr-remote-chat`, and is what the picture shows.

![Remote Chat](preview.png)

**Tell the person before adding it:** this mod runs programs (`exec`), downloads one from GitHub when they press Install, talks to a local service over `http://127.0.0.1` (port 8787, or a free one if that is taken), and reads a file outside its folder (where that service runs, with a key to it). Whoever signs in on a phone can type into this computer's terminals, so it is as sensitive as remote login.

## What you see

**The button.** 82 x 26, corner radius 7, on `raised`, 12px `muted` text: a 12px phone icon, "Remote", a 6px dot. It sits in the title bar just left of the Files and Changes buttons, or of the window buttons when those two are hidden. The dot's color:

| Dot | Meaning |
|---|---|
| `ansi2` (green) | Phones can connect |
| `working` | Connecting |
| `blocked` | Couldn't connect |
| `dim` | Remote access is off, or the service isn't running |

**The panel.** A dialog 760 wide and up to 520 high (85% of a small window). On the left a 170px column with a border on its right: the title "Remote Chat" (16px, semibold) and three sections, each an icon and a 13.5px label, the chosen one on `raised` with its icon in `accent`. On the right the section: a 13px semibold heading over a bordered card (radius 11, on `surface`) of rows at least 52px high, a 13.5px title and a 12px `muted` line on the left, the control on the right.

- **Status:** Service (Install, Start or Stop), Update available (only when the service is older than the mod), Start with Herdr (switch), Phone connection (the address or what went wrong, with Connect or Disconnect), Web page (Open).
- **Phone sign-in:** a QR code, always black on white, beside the same code as text to type, with Copy link and New code.
- **Connection:** four choices: this computer only; Cloudflare with your own domain; Tailscale; a temporary Cloudflare address. Below them the options of the chosen one: public address, tunnel token (masked), connect at start. A bar with Undo and Save appears under the page while something is unsaved.

Errors are one `blocked` line under the card, or in the save bar.

## How it behaves

- Agent statuses (working, blocked, done, idle) are not shown here; the phone's page shows them.
- Clicking the button opens the panel, clicking again closes it. Hovering it says the state in words and how many devices are online. It can be dragged, and moves with the window's right edge when the window is resized.
- Escape closes the panel. There is no key for it, so no `keys.json`; the palette has "Remote Chat".
- Open the panel once after adding the mod. That puts the button in the title bar, and it comes back at every start of Herdr.
- Install downloads the program for this system and version, compares its SHA-256 with the release's `SHA256SUMS`, and only then puts it in place and starts it. Update does the same, stopping the old one after the new one has arrived.
- While Start with Herdr is on (the default), the service is started when Herdr starts, if it is installed and not already running. It keeps running after Herdr closes. Stopped by hand, it stays stopped until Herdr's next start.
- A sign-in code works once, for five minutes. The QR code carries that code, never the login token.
- The panel asks the service for its state every 2.5 seconds, the button every 4, and neither while the window is hidden.

## Built from

- No layout, and no blocks: `mod.json` has `"place": "none"`, a `dialog` overlay 760 wide and one palette entry for `mod.open`.
- `main.js`: the panel, and the button when opened with the prop `badge`. `badge.js`: the button, a `window` overlay with `frame: "none"`, `keep: true` and the key `remote-chat-badge`. `service.js`: finding, installing, starting and calling the service. `ui.js`: rows, buttons, switches, the QR code. `i18n.js`: the words in English and Chinese, English for now. `release.js`: the GitHub repository and version to download. `config.js`: empty values, which `scripts/install-mod` fills in for people who build from source. `qr.js`: the QR encoder of uqr 0.1.3 (MIT).
- From `herdr`: `exec`, `home`, `readTextFile`, `shared`/`setShared` (`remote-chat.autostart`; reads `workspace.panels`), `openOverlay`/`closeOverlay`, `props`, `run("mod.open")`, `settings`, `theme`, `window`, `checking`. From gpui-base: `InputState`, `Input`, `Scrollbar`.
- Programs it runs: `herdr-remote-chat`; on Windows `powershell.exe`; elsewhere `sh`, `curl` or `wget`, `sha256sum` or `shasum`, `awk`, `mv`, `sleep`, `nohup`. The service itself runs `hc`, and `cloudflared` or `tailscale` if that connection is chosen; those two are the person's to install.
- Files: `~/.config/herdr-remote-chat/` holds the program (`bin/`), `token.txt`, `config.json` and, while it runs, `runtime.json`: its address, and a key that is only good for that run. The last three are secrets; the panel reads only `runtime.json`.
- Art: `smartphone.svg` and `globe.svg` here; `server.svg` and `spinner.svg` from the shipped `workspace-chrome`.
- The service is a Rust program with its web page built in; its source is in this repository (`src/`, `web/`). Its endpoints used here: `GET /api/status`, `GET` and `PUT /api/access`, `POST /api/access/start` and `/stop`, `/api/pair`, `/api/shutdown`, each with the key from `runtime.json` as a bearer token.

## Watch out

- **Copy only `mods/remote-chat/`.** The rest of the repository is the service's source and isn't needed.
- The folder's name is written into the code (`mods/remote-chat/...` icons, `mod.open remote-chat`, the button's overlay). Renamed, change those too.
- A mod runs only while something shows it, and `place` doesn't dock into Herdr's shipped layouts (tested on 0.1.21). The kept window is what brings the button back and starts the service. Kept windows belong to a layout: after switching layouts, open the panel once there.
- An overlay window's `at` is in window pixels, which Herdr's zoom doesn't scale, so the button's offsets are multiplied by the zoom. Opening the same key again keeps the old spot: close it first, then open it.
- Herdr reads mods without `setTimeout`; use `cx.timer`.
- Windows locks a running program's file, so Update keeps trying to replace it for up to 15 seconds after stopping it.
- Downloads exist for Windows x64 (also used on ARM), macOS and Linux, each x64 and ARM. The programs aren't code-signed, so a virus scanner may object. The macOS and Linux versions have not been used on a real desktop yet.
- Read the address from `runtime.json` each time; it can change when the service restarts. With a Cloudflare domain it stays 8787, and the service won't start while another program has it.
- With a Cloudflare domain, put a Cloudflare Access policy in front of it before adding the route. The README has the steps.

## Done when

- `herdr-app check` passes for the mod.
- `herdr-app do mod.open --name remote-chat` opens the panel and the Remote button appears; restart Herdr and the button is back.
- With no service, Status offers Install, and pressing it ends with "Running" and a Stop button.
- With the download damaged or the network off, Install says so in red and leaves nothing in `bin/`.
- After Stop, the dot turns `dim` and Start is offered; after restarting Herdr with Start with Herdr on, the service runs again.
- After choosing a connection and saving, the dot turns green, and a phone that scans the code sees the agents.
- At 100% and 120% zoom, and after resizing the window, the button overlaps nothing in the title bar.
