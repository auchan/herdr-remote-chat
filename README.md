# herdr-remote-chat

English | [简体中文](README.zh-CN.md)

A polished **conversation UI** for Claude Code, Codex, Antigravity and Pi in Herdr, on your **phone** and in **any PC browser**. Readable chats, expandable diffs, approvals, images, tabs and split panes, with the live terminal one tap away. Connect from anywhere via **Cloudflare** or **Tailscale**.

One Rust program with its web page built in; it doesn't need Node to run.

![Remote Chat in a browser and on a phone](preview.png)

| All your agents | Answer an approval | As a conversation | As a terminal |
|:-:|:-:|:-:|:-:|
| <img src="docs/phone-agents.png" width="200" alt="All your agents"> | <img src="docs/phone-approval.png" width="200" alt="Answer an approval"> | <img src="docs/phone-conversation.png" width="200" alt="As a conversation"> | <img src="docs/phone-terminal.png" width="200" alt="As a terminal"> |

- **Phone and PC:** the same page fits both. On a wide screen, use tabs and split panes, and drag agents into place, to follow several at once
- **Conversation or terminal:** one button switches an agent between a readable conversation, with tool calls and code changes you can expand, and its live terminal, with colors and images, which you can type into. Choose under Settings > Look which comes first
- Reads the conversations of **Claude Code**, **Codex**, **Antigravity** and **Pi**, on this computer and on the Linux and macOS machines added to Herdr, where nothing needs installing. Plain terminals show the live terminal
- When an agent waits for an approval, choose the answer on your phone
- Shows the images you sent and the ones an agent looked at as thumbnails; click one to view it
- Paste with Ctrl+V, or use the + in the message box, to send images and other files to an agent
- Switch an agent's model, reasoning effort and permissions in the message box, and see how full its context is
- Shows Herdr's spaces and machines, and starts agents, terminals and new spaces on any of them
- Set theme, zoom and fonts for each device under Settings > Look, or a text view of terminals that uses less data

The web page is in English or Chinese, following the device's language unless you choose one in Settings; the desktop panel is in English.

## Getting started

You need Rust and Node 24 (only to build).

```powershell
cd web; npm ci; npm run build; cd ..
cargo build --release
.\target\release\herdr-remote-chat.exe
```

It prints a sign-in link that works once, for 5 minutes.

The desktop mod (this also builds the program):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-mod.ps1 -Build   # Windows
```
```sh
scripts/install-mod.sh --build                                                        # macOS, Linux
```

<img src="docs/panel.png" width="640" alt="The Remote Chat panel in Herdr, with a QR code to sign in a phone">

Then open **Remote Chat** once from the command palette. From then on the service starts with Herdr; you can switch that off in the panel. The dot on the **Remote** button in the title bar shows the state of remote access. Click the button to open the panel, or drag it elsewhere. macOS and Linux haven't been fully tested on real machines yet.

Without the source code, the folder `mods/remote-chat/` is all you need: the panel then has an **Install** button that downloads the built program from GitHub Releases, checks it and puts it in `~/.config/herdr-remote-chat/bin/`.

## Connecting a phone

The program listens only on `127.0.0.1`. Choose a connection under **Connection** in the desktop panel, then create a QR code and scan it with your phone.

Without the desktop mod, open the web page on the computer itself: its settings have the same choices. Opened from a phone, the page doesn't show them.

| Connection | Address | What it takes |
|---|---|---|
| Cloudflare, your domain | Your own domain | See below |
| Tailscale | `device.xxx.ts.net` | Tailscale installed and signed in on both the computer and the phone. The device name goes into public certificate logs |
| Cloudflare, temporary address | Changes every time | `cloudflared` installed. Cloudflare may limit how many you can create |

### Cloudflare with your own domain

Whoever signs in to this program can control your computer, so **set up the login protection before you add the route**:

1. Zero Trust → Access controls → Applications: create a Self-hosted application for the domain and allow only your own email address.
2. Networking → Tunnels: create a tunnel and copy its token. Don't run the install command on that page; this program starts the tunnel.
3. In the tunnel's Routes, add a Published application with exactly the domain from step 1 and the Service URL `http://127.0.0.1:8787`.
4. In this program's settings choose "Cloudflare, your domain" and enter the address and the token.

The first visit goes through Cloudflare's sign-in, which can lose the pairing code in the scanned link. If so, type the code in.

## Environment variables

| Variable | Meaning |
|---|---|
| `HOST`, `PORT` | `127.0.0.1` and `8787` by default. If another program has 8787, a free port is used, except with a `PORT` you set or your own Cloudflare domain, whose route names the port |
| `HERDR_REMOTE_DATA_DIR` | The data folder. By default `.data` in the source folder, otherwise `~/.config/herdr-remote-chat` |
| `BRIDGE_TOKEN` | Sets the login token instead of generating one |
| `CF_TUNNEL_TOKEN`, `CF_TUNNEL_URL`, `AUTO_TUNNEL=1` | Override the saved tunnel settings |

`token.txt`, `config.json` and `runtime.json` in the data folder hold secrets. Don't commit or share them.

## Releasing

1. Make `VERSION` in `mods/remote-chat/release.js` match the version in `Cargo.toml`. If the mod looks or behaves differently, update `RECIPE.md` and `preview.png` too.
2. Push a tag made of `v` and the version, such as `v0.2.0`. `.github/workflows/release.yml` builds and tests on every system and then drafts a release.
3. Check the draft on GitHub and publish it by hand. Until then the panel can't download it.

## Development

```powershell
cargo test                    # backend tests
cd web; npm test              # web tests
cd web; npm run dev           # live reload; /api goes to 8787 (change it with BRIDGE_URL)
```

| Where | What |
|---|---|
| `src/hc.rs` | Follows `hc events`, sends text and keys |
| `src/sessions.rs` | Finds the session file that belongs to a terminal |
| `src/parsers/` | Reads the three kinds of session logs as they grow |
| `src/sync.rs` | Long polling: the client says where it is and gets only what changed |
| `src/access/` | cloudflared and Tailscale |
| `web/src/` | The React page: logic in `lib/`, components in `components/` |
| `mods/remote-chat/` | The Herdr desktop mod |
