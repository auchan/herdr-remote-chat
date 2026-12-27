# herdr-remote-chat

[English](README.md) | 简体中文

为 Herdr 里的 Claude Code、Codex、Antigravity 和 Pi 精心打造的**对话界面**，**手机**和**任何电脑的浏览器**都能用。对话清晰易读，代码改动可以展开，支持审批、图片、标签页和分屏，实时终端一点就到。通过 **Cloudflare** 或 **Tailscale** 随处连接。

一个 Rust 程序，内含网页界面，运行时不需要 Node。

![浏览器和手机上的 Remote Chat](preview.png)

| 查看所有 Agent | 处理确认请求 | 对话模式 | 终端模式 |
|:-:|:-:|:-:|:-:|
| <img src="docs/phone-agents.png" width="200" alt="查看所有 Agent"> | <img src="docs/phone-approval.png" width="200" alt="处理确认请求"> | <img src="docs/phone-conversation.png" width="200" alt="对话模式"> | <img src="docs/phone-terminal.png" width="200" alt="终端模式"> |

- **手机和电脑都能用**：同一个网页适配两种屏幕。宽屏上有标签页和分屏，可以把 Agent 拖到想要的位置，同时看几个
- **对话和终端随时切换**：点一个按钮，就能在对话和实时终端之间切换。对话便于阅读，工具调用和代码改动可以展开；终端带颜色和图片，可以直接输入。默认用哪种，可以在设置的"外观"里选
- 支持把 **Claude Code**、**Codex**、**Antigravity**、**Pi** 的会话显示成对话，包括这台电脑和已添加到 Herdr 的 Linux、macOS 机器，远程机器上不用安装任何东西；普通终端显示实时终端
- Agent 等待确认时，直接在手机上选择
- 你发送的图片和 Agent 查看的图片会显示缩略图，点击可以看大图
- 用 Ctrl+V 粘贴，或点输入框里的 + 选择图片和其他文件，发给 Agent
- 在输入框里切换 Agent 的模型、推理等级和权限，查看上下文用量
- 显示 Herdr 的空间（Spaces）和机器，可以在任意一台上启动 Agent、终端和新建空间
- 设置里的"外观"可以按设备调整主题、缩放和字体，也可以把终端改成更省流量的文字模式

网页有中英文，默认跟随设备语言，也可以在设置里手动选择；桌面面板目前是英文。

## 开始使用

需要 Rust 和 Node 24（只在构建时用到）。

```powershell
cd web; npm ci; npm run build; cd ..
cargo build --release
.\target\release\herdr-remote-chat.exe
```

启动后会打印一个登录链接，5 分钟内有效，只能用一次。

桌面插件（会顺便构建）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-mod.ps1 -Build   # Windows
```
```sh
scripts/install-mod.sh --build                                                        # macOS、Linux
```

<img src="docs/panel.png" width="640" alt="Herdr 里的 Remote Chat 面板，显示手机登录用的二维码">

装好后从命令面板打开一次 **Remote Chat**，以后服务会随 Herdr 自动启动，可以在面板里关闭。标题栏里的 **Remote** 按钮用圆点显示远程访问的状态，点它打开面板，也可以拖到别处。macOS 和 Linux 还没有在真机上完整测试过。

不从源码安装时，只需要 `mods/remote-chat/` 这个文件夹：面板里会出现 **Install** 按钮，从 GitHub Releases 下载编译好的程序，校验后放到 `~/.config/herdr-remote-chat/bin/`。

## 用手机连接

程序只监听 `127.0.0.1`。在桌面面板的 **Connection** 里选一种连接方式，再生成二维码用手机扫描。

没有装桌面插件时，在这台电脑上打开网页，设置里有同样的选项；从手机打开的网页不显示这些。

| 方式 | 地址 | 准备工作 |
|---|---|---|
| Cloudflare 固定域名 | 你自己的域名 | 见下文 |
| Tailscale | `设备名.xxx.ts.net` | 电脑和手机都装好 Tailscale 并登录；设备名会写入公开的证书日志 |
| Cloudflare 临时地址 | 每次都变 | 安装 `cloudflared`；创建可能被限流 |

### Cloudflare 固定域名

登录这个程序就等于能操作你的电脑，所以**先配置登录保护，再添加路由**：

1. Zero Trust → Access controls → Applications：为域名新建 Self-hosted 应用，只允许你自己的邮箱。
2. Networking → Tunnels：新建隧道，复制 token。不要运行页面上的安装命令，隧道由本程序启动。
3. 隧道的 Routes：添加 Published application，域名与第 1 步完全一致，Service URL 填 `http://127.0.0.1:8787`。
4. 在本程序的设置里选"Cloudflare 固定域名"，填入地址和 token。

首次打开时会先经过 Cloudflare 登录，扫码链接里的配对码可能因此丢失，这时手动输入配对码即可。

## 环境变量

| 变量 | 说明 |
|---|---|
| `HOST`、`PORT` | 默认 `127.0.0.1`、`8787`。8787 被其他程序占用时会改用空闲端口；自己设置了 `PORT`，或使用 Cloudflare 自有域名（路由里写明了端口）时除外 |
| `HERDR_REMOTE_DATA_DIR` | 数据目录。默认是源码目录下的 `.data`，否则为 `~/.config/herdr-remote-chat` |
| `BRIDGE_TOKEN` | 指定登录 token，否则自动生成 |
| `CF_TUNNEL_TOKEN`、`CF_TUNNEL_URL`、`AUTO_TUNNEL=1` | 覆盖设置里保存的隧道配置 |

数据目录里的 `token.txt`、`config.json` 和 `runtime.json` 含有密钥，不要提交或分享。

## 发布

1. 让 `mods/remote-chat/release.js` 里的 `VERSION` 与 `Cargo.toml` 的版本一致。插件的行为或界面变了，也要更新 `RECIPE.md` 和 `preview.png`。
2. 推送 `v` 加版本号的 tag，例如 `v0.2.0`。`.github/workflows/release.yml` 会在各系统上编译、测试，再建一个草稿版本。
3. 在 GitHub 上检查草稿并手动发布。发布之前，面板还下载不到它。

## 开发

```powershell
cargo test                    # 后端测试
cd web; npm test              # 前端测试
cd web; npm run dev           # 热更新，/api 转发到 8787（可用 BRIDGE_URL 修改）
```

| 位置 | 内容 |
|---|---|
| `src/hc.rs` | 跟随 `hc events`，发送文字和按键 |
| `src/sessions.rs` | 找到终端对应的会话文件 |
| `src/parsers/` | 增量解析三种会话日志 |
| `src/sync.rs` | 长轮询：客户端报告自己的位置，只返回变化 |
| `src/access/` | cloudflared 和 Tailscale |
| `web/src/` | React 界面，`lib/` 是逻辑，`components/` 是组件 |
| `mods/remote-chat/` | Herdr 桌面插件 |
