# 交接说明

用法和代码结构见 [README](README.zh-CN.md)。README 默认英文，改动时要同时更新 `README.md` 和 `README.zh-CN.md`。这里只记录代码里看不出来的决定。

## 界面

参照 Codex、Claude Code、Antigravity 应用：中性色、系统字体、以对话为主体，过程折叠成一行。**不要 EVA 或终端风格。**

桌面插件照 Herdr 设置界面的样子做成单独的弹窗：Herdr 0.1.21 的设置分区是写死的，插件加不进去，`frame/` 里的文件每次启动都会被重写。

插件有中英文两套文字。Herdr 还没有语言设置，`mods/remote-chat/i18n.js` 里的 `language()` 先固定返回 `en`，等 Herdr 提供接口后改这一处。

网页照 Herdr 默认布局 `main` 的 `sheet-tabs`、`sheet-pane`、`sheet-side` 来做（不是旧的 `tabs`、`pane`），尺寸是 Herdr 100% 缩放时的像素值换算成 rem，鼠标设备默认放大到 120%。"外观"设置照 Herdr 的 Settings > Look，只存在浏览器里；没有搬的是布局切换、终端字宽、滚动速度和 Helpers。

空间来自 Herdr 存在 herdr-core 里的文档 `herdr-app`（`hc connect` 的 `doc.get`），终端用标签 `herdr.space` 归属空间，颜色读 `~/.config/herdr-app/shared.json`。这些都不是公开接口，Herdr 升级后要核对。新建会话是 `hc run` 加 `herdr.space` 标签，Herdr 会自动收进对应空间，标签里是没见过的空间就新建一个。网页的标签页最初照抄 Herdr 的，之后各自独立：在网页上关掉标签页不会结束终端。

网页的配色取自 Herdr 自带的主题（`web/src/lib/themes.ts`），图标也是 Herdr 用的那套（许可见 `web/public/icon-licenses.txt`）。宽度 768px 以上有标签页和分屏：布局和拖放规则都在 `web/src/lib/panes.ts`，同一个终端只会打开一处；窗格靠标题栏（中间有手柄）拖动，标签页可以拖进窗格旁边，窗格也可以拖到标签栏的任意位置；拖的是什么记在 `web/src/lib/drag.ts`，标签页只能在同一个窗口里拖；窗格平铺渲染，分屏时不会重建对话；后台标签页留在页面里保住滚动位置，但不同步。`POST /api/sync` 的 `views` 列出屏幕上的全部终端，一个请求跟踪所有窗格，最多 12 个。

网页的中英文在 `web/src/lib/i18n.ts`，设置里可以手动选语言，默认看浏览器首选语言：是中文就用中文，否则用英文。切换立即生效、不刷新页面，所以不要把 `w.…` 存进模块级常量，用了 `memo` 的组件要调用 `useLanguage()`。服务端的报错一律写英文并带代码，由网页和插件按代码翻译，新加的报错要在两边的词典里补上中文。

插件随 Herdr 启动，靠的是标题栏里 "Remote" 按钮的 `keep` 窗口（`mods/remote-chat/badge.js`）。插件只有显示时才运行，而 Herdr 自带的布局是只读的，`mod.json` 的 `place` 对它们不生效（0.1.21 实测）。这样不用复制布局，也不依赖操作系统的开机项。

Herdr 装别人的插件时只复制 `mods/<名字>/`，不会运行安装脚本，所以插件自己下载程序。从源码安装时，脚本会写 `config.js` 指向源码目录里的程序，面板就不再提供下载和更新。校验值和程序在同一个 Release 里，能发现下载损坏，防不住 GitHub 账号被盗。

发布流程还没在 GitHub 上跑过。已在本机验证：Windows 上完整的安装和更新流程；Linux x64 的编译、测试和下载脚本；macOS 和 Linux ARM 只做过编译检查。

不要写死 Windows：启动命令、路径和安装脚本都要顾及 macOS 和 Linux。

## 会话匹配

- 用 Agent 进程本身确定会话：Claude 看 `~/.claude/sessions/<pid>.json`；Antigravity 看进程占用了哪个 `presence/*.lock`；Codex 的日志由后台守护进程占用，所以用终端标题对应 `session_index.jsonl` 里的会话名。
- 确定不了时，只按同一目录猜测，并在界面上标明。绝不显示其他目录的会话，否则会看着一个 Agent 却把消息发给另一个。
- 在"选择会话"里选一个会话就是接着聊（`server.rs` 的 `go_on`）：已经在别的终端打开就跳过去；本机 Claude 空闲且在同一文件夹时执行 `/resume <ID>`，等 `sessions/<pid>.json` 换成那个 ID 才算成功；其余的按 ID 用启动命令在新终端里恢复（`launch::resume_command`），因为各家终端里的列表只能按标题选，重名很多。Claude 遇到不存在的 ID 会把 `/resume` 当成普通消息，所以只对有日志的会话发送。Pi（和其他机器上的 Codex）恢复后要等说了话才匹配得上，先手动绑定。
- Claude Code 推荐的回复不进日志，只画在终端的空输入框里，整段是暗色（`controls::suggestion` 按颜色识别，新会话的 `Try "…"` 要排除）。它在回答结束几秒后才出现，所以网页在空闲后分几次去读（`Composer.tsx` 的 `useSuggestion`）。
- 内存里只有日志的末尾（最多 16 MB、500 条），网页滚动到顶部附近时自动加载更早的一页，翻完这些就用 `parsers::read_earlier` 直接从文件往前读。其他机器的日志在本机是一个稀疏文件，位置和原日志相同，前面没取的部分是空的（`Followers::missing`），翻到时由 `remote::fetch_earlier` 每次取 6 MB 填进去；消息和图片的编号就是日志里的位置，所以不用换算。
- 只有当前会话是猜的时候，选择才表示"这个终端用的是它"。这时手动选的会话只用来看：从网页发消息时，如果进程自己能确定会话（Claude、Antigravity），就取消手动选择，否则发出的消息永远不会出现。

## 同步

- 聊天和列表用长轮询而不是 SSE：Cloudflare 临时隧道不支持 SSE，长轮询断线后也能凭位置补齐。
- 2026-12-26 在手机上经固定域名和 Access 实测：往返约 620 ms，长轮询推送约 290 ms，等待 25 秒不会中断。

## 已完成和空闲

“已完成”指答完了但还没人看过。Herdr 各客户端用终端标签 `herdr.seen=<轮次>` 共享这件事（Herdr 仓库 `docs/labels.md`）：`turn` 比它大是已完成，否则是空闲。网页在前台有焦点、并且这个 Agent 在屏幕上时，通过 `POST /api/seen` 写回，每轮只写一次，只增不减。

## 聊天里的图片

- 消息里只带图片编号（日志、记录位置、第几张），网页需要时再从 `GET /api/image` 取，`small=true` 是缩略图（`src/pictures.rs`）。网页会长期缓存，所以编号里要有日志的标识，换了会话也不会显示错图。
- 发送图片：`POST /api/pictures` 收下图片，用 `hc put`（最大 8 MB）放到终端所在的机器，返回那里的路径；完整终端直接粘贴这个路径，聊天输入框在发送时交给 `live::paste`。每张图的路径必须单独粘贴，Agent 才会当成图片；Claude Code 处理大图要几秒，所以等界面上出现这张图再继续；最后用 `hc keys enter`，因为有图片时 Codex 不理会 `hc send` 的回车。
- Claude Code 和 Codex 的图片就在日志里；Antigravity 的在会话文件夹里，只读这个文件夹之内的文件。返回前按内容判断格式，只放行 PNG、JPEG、GIF、WebP。
- 每种日志里，`pictures()` 列出的顺序必须和解析消息时的计数一致。
- Claude Code 工作途中用户发的消息记在 `attachment` / `queued_command` 里，不是普通的 `user` 记录。

## 模型、推理等级、权限、上下文

- 在 `src/controls.rs`。读：会话日志加上终端画面底部的状态栏。改：像人一样操作 Agent 自己的菜单（`/model`、`/effort`、`/permissions`、Shift+Tab），改完再读一次确认。菜单的样子以 Claude Code 2.1.358、Codex 0.179.0、Antigravity 1.6.4 为准，它们改版后先查这里；测试里有各家菜单的样本。
- Claude Code 和 Codex 用"仅本次会话"，不动用户的默认设置；Antigravity 没有这个选项，会存成它的默认值。
- 只在 Agent 空闲时操作，每个终端一把锁，结束或出错都会关掉菜单。`hc send` 会等桌面上没写完的草稿；它对斜杠命令会空等 5 秒，所以菜单一出现就不再等它。
- 切换不做二次确认（用户要求）：Claude Code 换模型时提醒要重读历史、Codex 开完全访问时的提问，都由 bridge 直接答"是"。
- 模型列表从菜单读，缓存 30 分钟。上下文总容量：Codex 在日志里；另外两个用 `/context` 问，存在 `windows.json`。Claude Code 的状态栏里有百分比时直接用，总容量由用量除以百分比推算（`estimated_window`）；推不出来时，打开上下文面板会自动问。
- 权限的叫法跟各家官方一致（`i18n.ts` 的 `agentModes`）：Codex 照它 VS Code 扩展里的中文语言包，Claude Code 照官方中文文档（它界面上的标签只有英文），Antigravity 没有中文，按英文译。
- 其他文件走 `POST /api/files`，发送时把路径附在文字后面。`hc put` 会把文件名里的中文换成下划线。

## 终端画面

- 默认是完整终端：`GET /api/terminal` 是 WebSocket，`src/live.rs` 用 `hc connect` 的 framed 模式接上终端，把程序的原始输出转给网页里的 xterm.js。"文字"模式仍走长轮询，内容是 herdr-core 首帧里的文字和颜色码。WebSocket 连试三次都不通，会自动改用文字模式。
- 每个网页终端有两条流：一条 `observe` 只看，不影响任何人，并负责报告终端大小；另一条用来打字。终端的大小由最后打字的一方决定，所以桌面开着它时，网页打字前先报当前大小，保持不变；打开终端视图（或切回那个标签页、页面）时自动按网页窗口排版，点"适应本窗口"也一样；之后电脑上打字就换回电脑的大小，断线重连不会抢回来。
- 程序对终端的查询由 herdr-core 回答，网页里的模拟器不能再答一遍，否则会变成打字（`answerNothing`）。
- xterm.js 用的是预发布版，因为正式版还不支持 Kitty 图片协议。触屏设备不用 WebGL。
- Claude Code 的图片用 Kitty 协议的 Unicode 占位符（`U=1`），xterm.js 的图片插件不支持，由 `web/src/lib/placed.ts` 画：占位符进终端前换成空格加不可见的变体选择符（直接隐藏字符的话，DOM 渲染会算错宽度）。只支持 PNG。
- 图片只传一次，之后重绘只有占位符，herdr-core 也不给后来的人补发，所以 `src/graphics.rs` 用一条连接旁听本机所有 Agent，记住图片（每个终端最多 16 MB），网页连上时先补发。服务启动之前的图片、其他机器上打开终端之前的图片拿不到，显示为空白。
- 关闭窗格或标签页和 Herdr 一样会结束里面的终端（`/api/end`）。Agent 在工作或等人处理、普通终端里有程序在跑（`busy`）时先确认；右键标签页可以仅从网页隐藏。自动化测试里点关闭会真的结束终端，只能对自己开的或模拟服务做。
- 新开的 Agent 发出第一条消息后才有对话记录，之前（`epoch` 为 `new`）显示空对话；还没干过活的 Agent 不按目录猜会话，猜到的只会是别人的。正在看终端时（自己敲命令启动的，或之前找不到记录的）不能自动换成聊天，否则像是窗口被关掉了。默认显示对话还是终端由设置里的 `view` 决定，点图标只改那一个。
- WebSocket 会检查来源，否则本机其他端口上的网页也能借用登录状态打开终端。

## 确认请求

回答前会核对屏幕上的选项和光标是否还和用户看到的一样，不一样就拒绝发送。

## 还没做或没测过

- 完整终端只在本机浏览器里测过，用户 2026-12-26 试过显示正常，但没有逐项确认 Cloudflare 隧道、真实手机和 Codex 的全屏动画。
- Tailscale 没有在真机上试过，只测了对状态输出的判断。
- Cloudflare 临时隧道没有试通，创建时一直返回 429。
- Access 登录真正过期后的表现，只用模拟的跳转测过。
- 推送通知没有做。Android 的推送依赖 Google 服务，要先确认能否送达。
