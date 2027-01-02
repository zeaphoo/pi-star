# Changelog

本项目的所有重要变更记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。发布时由 `scripts/release-notes.sh` 抽取对应
版本段落作为 GitHub Release 正文；发布流水线会校验该段落存在。

## [Unreleased]

### Added

- **Desktop preview screenshots** — desktop Web preview tabs gain a capture button and `Mod+Shift+S` (`Cmd+Shift+S` on macOS) shortcut to capture the currently visible preview area or a dragged selection without including the selection overlay. Captures are copied to the clipboard and can be inserted into the current chat draft (without sending) or saved to pi-star's temporary capture folder; direct and proxy previews both work, while browsers show no capture entry.
- **Preview capture boundary and cleanup** — preview capture only runs in the desktop app's main window and never captures the desktop or other apps; saved captures live in a temporary folder that expires files after 24 hours and caps file count and total size.
- **Pi Star Desktop (Chromium-based package)** — a separate Chromium-based shell (`electron/`) runs alongside the Tauri app with its own `pi-star-desktop` package name, data directory for its Chromium profile (`net.quadhub.pi-star-desktop`), shared desktop config/logs with Tauri (`net.quadhub.pi-star`), and artifact names (`pi-star-desktop_<ver>_linux_<arch>.deb` / `.AppImage`); it bundles the same `pi-star` server and `pi-runtime`, keeps the desktop marker and command bridge (clipboard-image fallback, preview capture, startup splash, quit confirmation, renderer watchdog and macOS native menu), cleans up process trees on Windows, and is built with `./scripts/package-electron.sh`.
- **Pi Star Desktop releases for Windows and macOS** — release builds now also publish the Chromium-based desktop app for Windows (NSIS installer) and macOS (Intel and Apple Silicon DMGs), alongside the Linux deb and AppImage; the macOS package uses the same hardened runtime and signing/notarization credentials as the Tauri app when configured.

### Changed

- **Windows installer progress page** — the NSIS setup no longer scrolls through every file it extracts; it shows a simple progress bar, and the uninstaller likewise hides the per-file log.
- **Linux release package** — Linux releases now publish the Chromium-based `pi-star-desktop` deb and AppImage instead of the Tauri/WebKitGTK `pi-star-app` Linux packages; the Tauri Linux shell remains available for local builds with `./scripts/package-linux-app.sh`.
- **Linux desktop DMABUF rendering** — the desktop app no longer forces WebKitGTK's alternative renderer off on every Linux launch. If the main window fails to appear within the startup time limit (or cannot be created), the shell now shows a native warning that a graphics driver or WebKitGTK startup problem may be involved and suggests the `WEBKIT_DISABLE_DMABUF_RENDERER=1` workaround.

### Fixed

- **Lower idle memory for the local server** — the session catalogue now updates incrementally and stops re-reading unchanged or long-unopened transcripts, active sessions parse and summarize only newly appended lines, and artifacts and newly appended user messages read only the records they need instead of the whole transcript.
- **Finished answers settle without refreshing or jumping** — a turn's markdown stays in the same transcript row and keeps its parsed blocks and code/diff views from the first streamed token through message end and settling, while a reader who scrolled away keeps their place in the answer instead of being pulled back up.
- **Windows checkpoint and artifact paths** — checkpoint and session-artifact file paths on Windows now use the plain display form without the extended-length prefix, so relative paths and file links match the rest of the UI.
- **Line numbers and diff markers stay out of code selections** — selecting code in the file viewer, unified or split diffs, patch cards, markdown code blocks, dataset source and the editor no longer includes or highlights the gutter's line numbers, `+`/`-` markers or fold chevrons.
- **No false interrupted-tool warning in a running sub-agent's transcript** — while a sub-agent still runs, its newest tool call without a result now shows as pending instead of an interrupted call, and the crash/restart notice appears only once the run has actually settled or a recorded result is marked interrupted.
- **No false connection-pool warning for stream-bus channels** — the Debug panel no longer warns that a page holding several WebSocket channels has filled HTTP/1.1's per-origin connection pool; those channels share one WebSocket.
- **Linux desktop paste of clipboard images** — pasting an image into the composer now works in the Linux desktop app: when WebKitGTK delivers an empty paste event, the shell reads the clipboard image and attaches it.
- **Linux desktop IME candidate window follows the caret** — the desktop shell now reports the focused editor's viewport caret rectangle to WebKitGTK, so the input method candidate window stays at the text after scrolling instead of drifting off position.
- **Terminal close cleans up its process tree** — closing a Linux terminal now terminates processes left in its PTY session, including background, disowned or session-escaping jobs, instead of only signalling the shell process.
- **Desktop recovery from a frozen window no longer quits** — when the renderer watchdog rebuilds an unresponsive Chromium main window, the app stays running and reopens the console instead of treating the brief windowless state as the user closing the last window.
- **Shared desktop preferences parse consistently** — the Chromium shell now reads the shared desktop preferences as TOML just like the Tauri shell, accepting comments and legacy keys instead of overwriting valid port settings or accepting invalid values.
- **Terminal splits no longer refresh the existing pane** — adding a split in the main terminal or the dock keeps the existing shell's screen, scrollback, selection and focus in place instead of tearing down and replaying the terminal, and focuses the newly created pane.

### 中文

**新增**

- **桌面版预览截图**：桌面应用的 Web 预览标签新增截图按钮与 `Mod+Shift+S`（macOS `Cmd+Shift+S`）快捷键，可截取当前可见的预览区域或拖拽选区，选区界面不会进入图片。截图会写入剪贴板，并可插入当前对话草稿（不自动发送）或保存到 pi-star 的临时截图目录；direct 与 proxy 预览均可用，普通浏览器不显示入口。
- **预览截图的权限与清理边界**：预览截图仅在桌面应用主窗口内进行，不截取桌面或其他应用；保存的截图位于临时目录，超过 24 小时自动清理，并限制文件数量与总大小。
- **Pi Star Desktop（Chromium 桌面版）**：新增独立的 Chromium/Electron 壳（`electron/`），与 Tauri 版并存，使用单独的 `pi-star-desktop` 包名、Chromium 配置目录（`net.quadhub.pi-star-desktop`）、与 Tauri 共享的桌面配置/日志目录（`net.quadhub.pi-star`）和安装包名称（`pi-star-desktop_<ver>_linux_<arch>.deb` / `.AppImage`）；同样内嵌 `pi-star` 服务和 `pi-runtime`，保留桌面标记与命令桥（剪贴板图片兜底、预览截图、启动 splash、退出确认、渲染器看门狗和 macOS 原生菜单），补齐 Windows 进程树清理，构建命令为 `./scripts/package-electron.sh`。
- **Pi Star Desktop 的 Windows 与 macOS 发布包**：发布构建现在除了 Linux 的 deb 与 AppImage，也会产出 Windows（NSIS 安装包）和 macOS（Intel、Apple Silicon DMG）的 Chromium 桌面版；macOS 包在配置了与 Tauri 版相同的签名和公证凭据时，也使用硬化运行时完成签名、公证。

**变更**

- **Windows 安装进度页更简洁**：NSIS 安装程序不再滚动显示所有解压文件，只保留进度条；卸载程序同样隐藏逐文件日志。
- **Linux 发布包**：Linux Release 改为发布基于 Chromium 的 `pi-star-desktop` deb 与 AppImage，不再发布 Tauri/WebKitGTK 的 `pi-star-app` Linux 包；Tauri Linux 壳仍可通过 `./scripts/package-linux-app.sh` 本地构建。
- **Linux 桌面版 DMABUF 渲染**：桌面应用不再每次 Linux 启动都强制关闭 WebKitGTK 的替代渲染器；如果主窗口在启动期限内没有显示出来（或无法创建），桌面壳会弹出原生提示，说明可能是显卡驱动或 WebKitGTK 启动问题，并建议使用 `WEBKIT_DISABLE_DMABUF_RENDERER=1` 兼容启动。

**修复**

- **降低本地服务端的常驻内存**：会话目录改为增量更新，不再反复读取未变化或很久未打开的会话；运行中的会话只解析并汇总新追加的行；读取会话产物和新追加的用户消息时只读取需要的记录，不再整份解析会话记录。
- **回答结束时不再刷新或跳动**：一个回合的 Markdown 从首个流式 token 到消息结束和最终结算始终保持同一行与同一套已解析块及代码/diff 视图，滚到中间阅读的读者也会留在原位置，不再被拉回上方。
- **终端分屏不再刷新已有窗格**：在主终端或右侧停靠栏新增分屏时，已有终端的画面、滚屏历史、选区和焦点保持不变，不再重建并重放整段输出；焦点会落到新建的窗格。
- **Windows 检查点与产物路径**：Windows 上的检查点和会话产物文件路径改用不带扩展长度前缀的显示形式，相对路径和文件链接与界面其余部分保持一致。
- **行号和 diff 标记不再被一起选中**：在文件视图、统一或分栏 diff、补丁卡片、Markdown 代码块、数据集源码和编辑器中选中代码时，不再包含或高亮左侧行号、`+`/`-` 标记和折叠箭头。
- **运行中的子代理转录不再误报工具中断**：子代理仍在运行时，尚无结果的最新工具调用会显示为等待中，而不再显示为已中断；只有当运行确实结束或结果被标记为中断时，才会出现服务停止/重启的提示。
- **流总线频道不再触发连接池误报**：调试面板不再把页面持有的多个 WebSocket 频道算作占满 HTTP/1.1 每个源的连接池；这些频道共用一条 WebSocket 连接。
- **Linux 桌面版粘贴剪贴板图片**：当 WebKitGTK 的粘贴事件没有携带图片时，桌面壳直接读取系统剪贴板里的图片并加入输入框，图片粘贴在 Linux 桌面版恢复可用。
- **Linux 桌面版输入法候选窗跟随光标**：桌面壳把当前输入框的光标矩形（视口坐标）告知 WebKitGTK，页面滚动后输入法候选窗仍停在输入位置，不再漂移。
- **终端关闭会清理进程树**：关闭 Linux 终端时会结束该 PTY 会话里残留的进程，包括后台、被 disown 或脱离原会话的任务，不再只给 shell 进程发信号。
- **桌面窗口卡死重建时不再退出应用**：Chromium 桌面版的渲染器看门狗重建无响应的主窗口时，应用会保持运行并重新打开控制台，不会把短暂没有窗口的状态误判为用户关闭了最后一个窗口。
- **共享桌面偏好解析一致**：Chromium 桌面版现在和 Tauri 版一样按 TOML 读取共享的桌面偏好，支持注释和旧版遗留键，不再覆盖合法的端口配置或接受非法取值。

## [0.11.1] - 2026-12-30

### Changed

- **Bundled fodelta 0.6.0** — checkpoints now also honor `.git/info/exclude`, global Git ignore, parent `.gitignore` files and common VCS ignore files, and oversized files are skipped with a warning instead of failing the whole snapshot.
- **Debug server port** — debug builds of `pi-star` now listen on `30153` by default so a development server can run while the installed desktop app keeps the release default `30151`; Vite development proxies to `30153`.

### Fixed

- **CommandCode session headers** — requests to CommandCode, including summarization and session titles, now carry a stable per-conversation `CommandCode-Session-Id` header, so they no longer fail with `session_id_required`.
- **QuickPI transport retries** — reqwest transport failures such as `error sending request`, DNS, TLS and connection reset errors are now retried by the agent-level policy, and transport errors preserve the underlying cause chain in their message.
- **Stale project identity after directory rename** — an old empty project group no longer appears beside the renamed project when a session's saved cwd is a symlink; the sidebar now prefers the server-resolved session identity and refreshes stale validated/worktree project caches.
- **Per-session main view** — switching sessions restores that session's last Chat/Code/Git/Terminal/Preview view instead of sharing one browser-wide choice; explicit `?view=` links still apply once.
- **Completed subagent status after resume** — a completed subagent tool call keeps its recorded completed status when the same child session is resumed later, instead of flipping back to Running.

### 中文

**变更**

- **内置 fodelta 0.6.0**：打点现在也会读取 `.git/info/exclude`、全局 Git 忽略文件、上层 `.gitignore` 以及常见 VCS 的忽略文件；超大文件会被跳过并给出警告，不再导致整次快照失败。
- **debug 服务端口**：`pi-star` 的 debug 构建默认监听 `30153`，因此开发服务器可以与保持 release 默认端口 `30151` 的已安装桌面应用同时运行；Vite 开发代理也指向 `30153`。

**修复**

- **CommandCode 会话请求头**：发往 CommandCode 的请求（包括会话摘要和标题生成）现在都会携带每个对话稳定的 `CommandCode-Session-Id` 请求头，不再因 `session_id_required` 失败。
- **QuickPI 传输错误重试**：reqwest 的传输错误（如 `error sending request`、DNS、TLS、连接重置）现在会被 agent 级重试策略识别并重试，同时错误消息会保留底层原因链。
- **目录改名后的旧项目身份**：当会话保存的 cwd 是指向改名后目录的软链接时，侧边栏不再在改名后的项目旁显示空的旧项目分组；现在优先使用服务端解析出的会话项目身份，并刷新过期的 validated/worktree 缓存。
- **按会话记住主视图**：切换会话会恢复该会话上次的 Chat/Code/Git/Terminal/Preview 视图，不再所有会话共用一个浏览器级选择；显式 `?view=` 链接仍只对本次打开生效。
- **恢复会话后子代理的完成状态**：已完成的子代理工具调用在同一个子会话稍后被恢复时保持记录的完成状态，不再翻回 Running。

## [0.11.0] - 2026-12-28

### Added

- **On-demand KaTeX and language packs** — KaTeX now loads only when a message
  first contains a formula, and non-English language packs load only for the
  reader's language; English (and any message without math) never fetches the
  extra chunks. Settings and the first render no longer ship every locale or the
  math renderer in the main bundle.
- **Android Back closes overlays** — on touch devices, the system Back closes the
  topmost open layer before leaving the page: mobile drawer and artifacts pane,
  top-bar menus, sidebar menus and sheets, dialogs, the directory picker, Models
  steps, Quick Open, the command palette, shortcut help and Find. Settings still
  walks up its phone levels first, and desktop Escape is unchanged.
- **Toast close button and timing fixes** — each floating toast has a `×` that
  dismisses it at once without restarting the oldest remaining countdown; a
  clicked toast's text focus no longer holds it, a tap or keyboard focus still
  does, and a hidden page pauses the countdown so background notices wait to be
  read.
- **Entry labels in the chat, minimap and Branches** — pi's `label` entries now
  ride on the session read (newest wins, an empty label clears it) and show above
  the message they mark, on the minimap's turn and under its outline row, and on
  every Branches row that stands for the labelled entries; a tool result's label
  goes on the assistant call card. The view cache keeps labels with the window.
- **Natural file-name order** — the file tree, file search, changes tree and folder
  picker now sort names numerically and case-blindly (`step2` before `step10`),
  with a stable code-unit fallback for ties (`README`/`readme`, `01`/`1`).
- **Standalone extension switches** — Settings › Plugins lists top-level
  extensions outside packages with an enable/disable switch and Reload session;
  toggling writes the scope's settings `extensions` override and keeps plain
  settings entries.
- **User images load lazily in history** — reads with deferred media serve
  user-uploaded images through a private immutable route and lazy-load them in
  the transcript; editing a message restores the original images first, and
  optimistic message keys match inline and deferred images by type and size.
- **Session titles ignore extension messages** — hidden and extension-authored
  custom messages no longer enter the title transcript when the user wrote
  anything; a visible extension message still names a session with no user text.
- **Session search covers every session, images and large files** — removed the
  500-session and 1 MB-line caps, raised the file window to 64 MB, and let the
  search cache keep the newest sessions while stopping only past the newest 500
  when it is full.
- **Unread dot rests after three pulses** — an idle sidebar no longer keeps
  animating unread dots; the awaiting-input dot keeps pulsing until answered.
- **Patch fences and cleaner patch previews** — a completed `diff` or `patch`
  Markdown fence that parses as a unified patch now renders as the same split
  patch view as an edit card, keeping its language label and Copy button; file
  paths drop git's side prefixes, added/deleted files are labelled New file /
  Deleted file, blank context lines without a leading space are kept, and
  patches without `@@` headers no longer show invented line numbers.
- **Windows image paths, math fences and minimap headings** — Markdown images at
  Windows drive paths (`D:/…`) load through the file API like relative paths;
  display math after a triple-backtick code span or a fence opening on a list
  marker's line no longer swallows the rest of the reply; and minimap outline
  heading jumps count headings in quotes, lists and raw HTML so they land on the
  heading clicked.
- **Step start times on duration labels** — hovering a thinking block's duration
  or a tool card's time shows when that step started, accounting for parallel
  tool batches. QuickPI now records `durationMs` on persisted tool results and
  tool-execution-end events, so both engines show tool timings.
- **Browser notification switches** — Settings › General › Chat adds a master
  switch and separate Turn completion / Needs input switches for page
  notifications, stored per browser and checked before showing a notification or
  prompting for permission; they leave the completion sound, badge and unread
  dots untouched.
- **Plain-path file mentions and pi 1.11** — the `@` file menu, file-tree and
  line mentions, drops and uploads now insert plain paths instead of `@path`
  (quoted when needed, with `./!date` and quoted `/export` exceptions), and the
  menu keeps following folder picks and backspaces; QuickPI no longer strips a
  leading `@` from tool paths. The bundled pi runtime is updated to 1.11.0 with
  a regenerated model catalog (43 providers, 1752 chat models), and model
  configuration accepts image/classifier-only override entries.
- **Clearer General settings sections** — General views separate settings
  groups with a heading and hairline rule plus generous whitespace instead of
  boxed cards, and General › Chat splits reasoning, replies and input, queue
  modes, notices and browser notifications into distinct sections.
- **Themed sliders in General settings** — font-weight, chat size/width and
  terminal range controls now share a thin neutral rail, accent filled portion
  and small ringed thumb through `SettingsRange`, replacing the browser's chunky
  native accent-colour slider.
- **Markdown preview contents** — a file's Markdown preview has a table-of-contents
  button once it has at least three headings; choosing one jumps to it, and
  in-document `#fragment` links reach preview headings through their anchors.
- **Swipe right for sessions on a phone** — on a portrait phone, a right swipe
  started in the chat transcript opens the sidebar drawer, leaving code, tables,
  controls, the screen edges, open dialogs and a zoomed page alone.

### Fixed

- **Large image prompts stay on the session stream** — the stream bus now
  accepts frames up to 20 MiB, and a larger command is sent over HTTP without
  closing the WebSocket, so its live events and later commands keep flowing and
  prompts with several images no longer fail back to the composer.
- **File rename dialogs leave Enter and Escape to the IME** — while a rename or
  new-folder name is being composed, Enter no longer submits the dialog and
  Escape no longer closes it; plain Enter and Escape still work as before.
- **A search hit far up a long session opens at the message** — search results
  older than the loaded page ask the server for one `through=<entry>` page down
  to the hit, even during a run; a hit on another branch still opens the session
  at its end. Older pages continue to page by complete turns.
- **A session deleted in another tab leaves its open page** — the server
  remembers ids it deleted and answers a missing deleted session's event channel
  with `session_ended` instead of retrying a 404; the page falls back to a fresh
  composer in the same folder and carries the typed draft across.
- **Tool output travels as changes and cut output is sent once** — a running
  tool's `tool_execution_update` is sent as a delta against the last output the
  page has (the stream starts whole per subscriber and ring replay keeps full
  events), and `details.truncation.content` / an edit's repeated `diff` are left
  out of browser copies while session files, the model and exports keep them.
- **Blank probe prompts no longer appear as empty turns** — a user message with
  no text or image followed by an empty reply is left out of transcript pages,
  turn counts, minimap rows, titles and live `message_end` handling; `/context`
  probes and their empty replies no longer show as empty bubbles.
- **Notifications say when a run failed and which session it was** — a run that
  ends on an error (a refused key, quota or exhausted retries) notifies "Task
  stopped with an error." instead of "Task finished.", and both engines report
  the failure; the notification title is the session's sidebar title rather than
  only a stored name.
- **Recall and Stop return queued images too** — steered/follow-up images still
  queued in either engine come back with the texts into the composer, including
  prompts parked behind a compaction; QuickPI clears its lane queue before abort
  and pi's native queue is cleared before abort.
- **The transcript stays at the bottom while the composer grows** — when the
  input area gets taller and shrinks the chat history viewport, a reader who
  was following the tail remains pinned to the latest message instead of
  leaving the last lines clipped; scrolling away still leaves the view where it
  is.
- **Inline math on lines with Markdown links** — `\(…\)` on a line that also
  contains a Markdown link, URL or raw HTML tag now becomes inline math while
  math-like escapes inside actual link destinations, URLs and tags stay literal;
  many unclosed brackets are scanned in one linear pass.
- **Prompts sent during compaction go straight to the queue** — sending while a
  compaction is running now shows the message as a queued row immediately
  instead of flashing it as a chat bubble first, covering normal sends, images,
  duplicate queued text, steer/follow-up during auto-compaction, and the case
  where compaction ends before the request arrives.
- **Busy and focused composer states no longer fight over one border** — the
  composer keeps a neutral border while a run or compaction is active, showing
  it with a faint warning surface wash; focusing adds the accent focus ring
  without flipping the edge from yellow to blue, and Bash mode keeps its subtle
  surface wash.
- **Compaction entries in the turn outline read as compaction** — the outline
  labels a compacted-conversation anchor as "Conversation compacted" instead of
  previewing its raw summary Markdown.
- **Loading earlier turns from the outline no longer scrolls the chat** — the
  outline's earlier-turns control now loads complete earlier turns directly,
  shows a loading state, and keeps the reader's current transcript position;
  all transcript history loading now pages by complete turns (five turns per
  page, ending on turn boundaries instead of an arbitrary message count),
  including the initial session load, branch switches, scroll restoration,
  search fallback, the top scroll sentinel and the subagent viewer.

### 中文

**新增**

- **KaTeX 与语言包按需加载**：KaTeX 只在消息首次出现公式时加载，非英语语言包只在阅读者使用该语言时加载；英语及不含数学的内容不会请求这些额外分块。设置页和首屏不再把全部语言包与数学渲染器打进主包。
- **Android 返回键关闭浮层**：在触摸设备上，系统返回键会先关闭最上层浮层而不是离开页面，包括移动端抽屉与产物面板、顶栏菜单、侧栏菜单与底部面板、对话框、目录选择器、Models 步骤、快速打开、命令面板、快捷键帮助和查找栏；设置页仍先逐级返回手机层级，桌面端 Esc 行为不变。
- **Toast 可手动关闭与计时修正**：每条浮动提示都有 `×` 可立即关闭，且不会重置剩余最旧提示的倒计时；点击提示文本产生的焦点不再把它留住，键盘焦点或手机点击仍会暂停，页面隐藏时也不计时，后台提示等读者回来再看。
- **对话、小地图与分支显示条目标签**：pi 的 `label` 条目随会话读取返回（最后写入者生效，空标签清除），并显示在被标记消息上方、小地图轮次与目录行中，以及分支面板中该行代表的所有条目标签；工具结果的标签归到发起调用的助手卡片。视图缓存会与消息窗口一起保存标签。
- **文件名自然排序**：文件树、文件搜索、变更树和目录选择器现在按数字与大小写不敏感方式排序（`step2` 在 `step10` 前），比较相等时用稳定的码位兜底（`README`/`readme`、`01`/`1`）。
- **独立扩展开关**：设置 › 插件会列出不属于插件包的顶层扩展，提供启用/停用开关和重新加载会话；切换会写入对应 scope 的 `extensions` 覆盖项，并保留普通设置条目。
- **历史用户图片按需加载**：延迟媒体读取会通过私有不可变路由提供用户上传的图片，并在对话中按需加载；编辑历史消息时会先取回原图，乐观消息 key 按图片类型和大小匹配内联与延迟形式。
- **生成会话标题时排除扩展消息**：有真实用户文本时，隐藏及扩展写入的 custom 消息不再进入标题摘要；没有用户文本但存在可见扩展消息时仍会生成标题。
- **会话搜索覆盖所有会话、图片消息和大文件**：移除 500 个会话与 1 MB 单行上限，文件读取窗口提高到 64 MB，并让最新会话优先进缓存，只有在超过最新 500 个会话且缓存已满时才提前结束搜索。
- **未读圆点闪烁三次后停止**：侧栏空闲时不再持续重绘；等待输入的圆点仍持续闪烁直到得到回答。
- **补丁围栏与更干净的补丁预览**：已闭合的 `diff` / `patch` Markdown 围栏若能被解析为 unified patch，会像编辑卡片一样显示拆分补丁视图并保留语言标签与复制按钮；文件路径去掉 git 的侧前缀，新增/删除文件显示为「新文件 / 已删除文件」，保留缺少前导空格的空白上下文行，没有 `@@` 头的补丁不再显示编造的行号。
- **Windows 图片路径、数学围栏与小地图标题**：Markdown 中 Windows 盘符路径的图片（`D:/…`）像相对路径一样通过文件 API 加载；三反引号代码段之后或列表标记行上的围栏之后的显示数学不再吞掉后文；小地图大纲标题跳转会计入引用、列表和原始 HTML 中的标题，点击后准确跳到对应标题。
- **时长标签显示步骤开始时间**：悬停思考块的时长或工具卡的时间会显示该步骤开始的时间，并正确处理并行工具批次。QuickPI 现在会在持久化的工具结果和 `tool_execution_end` 事件中记录 `durationMs`，两个引擎都能显示工具耗时。
- **浏览器通知开关**：设置 › 通用 › 对话新增页面通知总开关以及「回合完成」「需要输入」两个分类开关，按浏览器保存，在显示通知或请求权限前检查；不影响完成音效、角标与未读圆点。
- **路径引用去掉 `@` 并升级 pi 1.11**：`@` 文件菜单、文件树与行引用、拖放和上传现在插入普通路径（必要时加引号，`./!date` 与带引号的 `/export` 例外），选完目录或退格回已选文件时菜单仍继续；QuickPI 不再剥掉工具路径的前导 `@`。内置 pi 运行时升级到 1.11.0 并重新生成模型目录（43 个 provider、1752 个对话模型），模型配置也接受仅含图片/分类模型覆盖的条目。
- **通用设置分区更清晰**：通用设置改用标题 + 细分隔线和大间距区分分组，不再使用带边框卡片；通用 › 对话将默认推理、回复与输入、排队消息、提示和浏览器通知拆成清晰分区。
- **通用设置滑块主题化**：字体粗细、对话字号/宽度和终端范围的滑块统一使用细轨道、强调色已填充部分和小圆环滑块（`SettingsRange`），替代浏览器默认的粗重原生滑块。
- **Markdown 预览目录**：Markdown 文件预览在至少有三个标题时显示目录按钮，点击可跳到对应标题；文档内的 `#fragment` 链接也能正确跳到预览标题。
- **手机上右滑打开会话列表**：竖屏手机上，在对话区向右滑动可打开侧栏抽屉；代码块、表格、控件、屏幕边缘、打开的对话框和缩放中的页面不会触发。

**修复**

- **多图提示不再断开会话流**：流总线的单帧上限提高到 20 MiB，更大的命令改走 HTTP 而不关闭 WebSocket，会话的实时事件和后续命令仍通过原连接传输，带多张图片的提示不会再被退回输入框。
- **文件重命名对话框把 Enter 和 Esc 交给输入法**：重命名或新建文件夹的名称正在输入法组合期间，Enter 不再提交对话框，Esc 也不再关闭它；普通 Enter 和 Esc 行为不变。
- **长会话深处的搜索命中会直接打开到消息位置**：早于当前已加载页面的搜索结果会以一次 `through=<entry>` 请求让服务端返回到命中条目的页面（运行中也可用）；命中在另一分支时仍在会话末尾打开。更早历史继续按完整轮次分页。
- **其他标签页删除会话后，已打开的页面会离开该会话**：服务端记住本进程删除过的会话 id，对文件已不存在的已删除会话事件通道返回 `session_ended` 而不是持续重试；页面回到同一目录下的新输入框，并把已输入草稿带过去。
- **工具输出按变化发送，截断内容只发送一次**：运行中工具的 `tool_execution_update` 只发送相对于页面已有输出的变化（每个订阅首个更新发全量，环形缓冲回放保留全量事件）；浏览器副本会去掉 `details.truncation.content` 以及已有 `patch` 时重复的 `diff`，会话文件、模型上下文与导出保持原样。
- **空白试探提示不再显示为空轮次**：没有文本也没有图片的用户消息紧跟空回复时，会从对话页、轮次计数、小地图行、标题和实时 `message_end` 处理中排除；`/context` 的试探提示及其空回复不再出现为空气泡。
- **通知会说明运行因错误结束及所属会话**：运行以错误结束（密钥被拒、额度用尽、重试耗尽）时通知“任务因错误中止。”而不是“任务已完成。”，两个引擎都会上报失败状态；通知标题使用侧栏中的会话标题，而不只是保存的名称。
- **移回与停止也会带回排队图片**：两个引擎中仍在队列里的引导/后续消息图片会随文本一起回到输入框，包括压缩期间暂存的提示；QuickPI 在停止前清空队列，pi 原生队列也在停止前清空。
- **输入区变高时对话保持贴底**：输入区随草稿换行或提示条增加而变高、压缩对话历史视口时，原本跟随末尾的读者会继续停在最新消息处，不再让最后几行被遮住；主动向上滚动后仍保持原阅读位置。
- **含 Markdown 链接的行内数学**：同一行同时含有 Markdown 链接、URL 或原始 HTML 标签时，`\(…\)` 现在仍会转换为行内数学，而真正的链接目标、URL 和标签内部的数学样式转义保持原样；大量未闭合括号只线性扫描一遍。
- **压缩期间发送的消息直接进入排队**：压缩进行中发送消息时，会立即在排队列表中显示，不再先闪现为聊天气泡；覆盖普通发送、带图片、重复排队文本、自动压缩期间的引导/后续消息，以及压缩在请求到达前结束的情况。
- **输入框的运行业态与聚焦态不再争抢同一条边框**：运行或压缩时输入框保持中性边框，改用很淡的警示底色表达；聚焦时叠加主题色焦点环，不再出现边缘从黄色突然变成蓝色；Bash 模式保留柔和的工具底色。
- **轮次目录把压缩节点显示为压缩**：目录中的会话压缩节点现在显示为“会话已压缩”，不再直接预览压缩摘要的 Markdown 原文。
- **目录加载更早轮次时不再滚动对话**：目录顶部的“更早轮次”按钮现在按完整轮次直接加载历史并显示加载状态，同时保持当前对话的阅读位置；所有对话历史加载现在都按完整轮次分页（每页 5 轮，以轮次边界切页，而不是任意消息数量），包括初始会话加载、分支切换、滚动恢复、搜索回退、滚动到顶部和子代理查看器。

## [0.10.0] - 2026-12-23

### Added

- **Guided model service setup** — Settings › Models now opens on a connected-services overview
  that shows each service's type, availability, enabled/total model counts, default-model holder
  and an enable switch, with the full tree editor still one step away under Advanced editor. The
  single Add model service flow offers Recommended, Local and Custom paths, region-aware ordering
  that follows your language or an explicit choice (never IP or network location), explicit
  sign-in/API-key buttons, and search across every provider including connected ones; region
  preference never filters providers out.
- **Connect and use in one go** — saving a credential or endpoint now fetches its models, enables
  that service only when the current model scope would hide all of them, and picks a default
  model only when none exists, then shows a summary with Start using and View models. If model
  discovery fails, the saved credential stays connected and you can retry or add models manually.
- **Local runtime discovery and guided custom endpoints** — Local checks fixed loopback runtimes
  once (Ollama, LM Studio, llama.cpp/LocalAI, vLLM, SGLang) and can connect a discovered one
  without an API key, or accept a manual address with non-loopback and plain-HTTP warnings. Custom
  shows only the basic fields by default and folds headers, compatibility, context overrides,
  sampling parameters and manual models into Advanced settings, fetching models before connecting
  and letting you add them manually if none are found. Nothing is installed, started, downloaded
  or LAN-scanned, and probes send no credentials.
- **Automatic HTTP port discovery in Web preview** — while the preview workspace is visible,
  pi-star scans TCP listeners owned by project processes (task runs, terminal PTYs and, where
  the platform allows, same-user processes working in the project), normalizes wildcard binds,
  excludes its own ports and probes each candidate briefly; only services that answer HTTP are
  listed. Discovered services appear in the preview target picker for one-click opening, merge
  with printed URLs without duplicates, and disappear when their port closes. Unrelated
  services and non-HTTP ports are never listed; manual input and printed URLs keep working.
- **Read-only log preview** — Preview has a `log` tab for project task runs and `*.log` files,
  with a findable picker for task output and discovered project logs, manual relative paths,
  bounded cursor-based incremental reads, ANSI-stripped line display, case-insensitive search with
  highlights, ERROR/WARN/INFO/DEBUG/Other level filters, follow/pause/resume, clear view, and
  readable notices for truncation, rotation, deleted files and expired task runs. Task output
  reuses the existing run ring; file reads never load a whole file or modify it, and log content
  is not stored in workspace state or localStorage.
- **Model onboarding goes straight to setup** — when no model is available, the Configure model
  button opens Settings › Models directly on the add-service view (Recommended when available,
  otherwise Local), while ordinary Models entries still open the overview; the prompt itself
  makes no provider-auth request, and closing Settings refreshes and restores the composer or
  project prompt.
- **Session affinity header switch** — custom compatible providers can enable session affinity
  headers in Advanced settings or in their provider detail, writing
  `compat.sendSessionAffinityHeaders: true` for gateways such as Command Code that require a
  per-conversation session ID. Reconnecting the same endpoint also merges missing compatibility
  flags without overwriting existing ones.


- **Model lists refresh in the background** — each provider remembers when its list
  was last fetched and uses an expiry suited to its kind (local, custom, gateway or
  official). Launching the app, refocusing the window, coming back online, opening the
  model picker, and saving a credential or provider edit refresh
  stale lists without blocking the UI; an explicit Refresh still fetches immediately.
  Names, limits, modalities, reasoning efforts and prices published by the provider's
  own endpoint are kept, and the list stays readable from the last good snapshot while
  refreshing; a failed fetch backs off instead of replacing it with the models.dev
  catalog, which remains only the fallback for providers without a list endpoint.
- **Read-only data file previews** — CSV, TSV, JSON, JSONL/NDJSON, JSONC and JSON5 files can be browsed in a Preview workspace data tab and from the file browser with a continuously scrolling virtual table, sorting, search, column filters, column hiding, resizable columns and copy/CSV/JSON export of loaded rows. JSON documents add a JSON Hero-style structure tree with type badges, counts, keyboard/filter/expand controls and a selected-node JSON inspector, a Miller-column view, a source view with line numbers, and table views for arrays, objects and scalars. Table data is cached per open file up to a bounded budget server-side; missing fields, nulls, empty strings, truncated values and malformed JSONL lines are shown distinctly.
- **Unpushed commits at a glance** — History marks every commit that has not reached the remote
  origin yet with an accented “Unpushed” pill, including a branch that has never been pushed.
- **Independent pi-star data directory** — pi-star's own sidebars, workspace layouts and session
  index cache now live under its own data directory (`--data-dir`, `PI_STAR_DATA_DIR`, or the
  platform data directory) instead of pi's `~/.pi/agent`, while shared protocol files such as
  `trust.json` stay beside pi's. Existing session UI state migrates on first start; the desktop
  shell keeps its own `net.quadhub.pi-star` directory for `desktop.toml` and logs.
- **Workspace layouts follow the project across browsers** — terminal tabs, splits and their live
  directories, Code/Git/Preview tabs, the right dock and recently run tasks are now saved per project
  on the server (`state/workspaces/<hash>.json`), with per-section revisions so unrelated edits do
  not conflict. `localStorage` remains the first-paint cache and migrates old data once; clearing a
  browser or opening the same server in another browser restores the same workbench.
- **Project colors and a project settings dialog** — each project can pick an identity color from
  a theme-aware 15-color palette plus Default, drawn as a terminal-style 8×2 grid of large filled
  blocks with a check on the selected swatch, so its name is colored in the sidebar groups,
  date-list rows, project bars, pickers and search results. The project menu opens a quick palette,
  and a new Project Settings dialog edits the display name and color. Project names move out of
  session UI state into `state/project-settings.json` (`GET`/`PATCH /api/project-settings`) and are
  migrated on first start; the palette meets WCAG AA contrast on every theme.

- **Unified keyboard shortcuts and discoverability** — Pi Star now has one command registry,
  native desktop defaults (`⌘N`/`Ctrl+N` new session, `⌘P` quick open, `⇧⌘P` command palette,
  `⌘,` settings, `⌘1…6` main views, `F6` focus regions, `⌘W` close tab and more), a macOS native
  menu, command palette, searchable shortcut help on `⌘/`, Settings › Shortcuts with rebinding
  and conflict checks, and responsive keycap hints across menus and tooltips. Terminal/input/IME
  boundaries are preserved, Windows/Linux readline keys pass through to the terminal, and the
  composer key decisions now match pi-web's pure logic.

### Changed

- **Overview cards drop the redundant enable-all switch** — connected-service cards no longer show the per-card enable-all switch, while the available / disabled / unresolved status labels remain (zero enabled models reads as disabled); counts, default-model badge and Manage stay.
- **`/api/models` stays fast after the first read** — the server caches the model snapshot until settings.json, models.json, auth.json or models-store.json changes instead of refetching every 5 seconds, parses scoped and all-model views together, and skips JSONC comment stripping for plain JSON files.
- **Family usage reads follow activity instead of a timer** — `/api/sessions/stats` is no longer polled every 3 seconds while a session runs: single-session families use the live session summary, and sub-agent families refresh on transcript progress, child start/finish, and when the tab returns.
- **Opening Models uses the cached list** — the Models panel no longer starts a model-list refresh when it opens, so cached models.json data and the last model snapshot render immediately without waiting on provider requests; a background refresh triggered elsewhere still updates the panel in place when it finishes.
- **OpenCode Go joins the recommended services** — the provider catalog now carries OpenCode Go in both regions' Recommended section and the recommended list shows up to eight cards, so no existing recommendation is pushed out.
- **Provider usage refreshes on open** — opening a connected provider that reports usage automatically queries its current limits while keeping the cached snapshot visible; Kimi's logo now renders on its black brand tile so the white mark stays visible in light themes.
- **Shortcuts settings use the full dialog width** — the shortcuts list no longer caps at 820px and leaves an empty right column inside Settings.
- **Selected sessions match the settings sidebars** — the active chat row keeps the quiet rounded card style with a clearer soft-accent tint and border instead of the accent bar wash, preserving its corner radius.
- **Settings dialogs share one calmer visual language** — primary buttons now use the soft accent-filled style instead of solid blue, and every split-view sidebar's rows follow General's rounded card-like style without icons at a compact height, with the same border/surface selection, clearer group spacing and tidier footer actions.
- **Connected-services cards stay compact** — the overview now lays cards out in a responsive auto-filling grid at a compact card width instead of two stretched columns, and the Advanced editor entry sits right after the Connected services heading, the active Settings tab underline spans the full tab width, the default model gets its own full-width line below the model count, and the region selector no longer repeats the resolved region beside Auto. The add view shares one fixed toolbar for segment tabs and search covering every provider, groups its providers into Recommended / Common / All sections (connected services stay in their normal section with a Connected · Manage action instead of a separate block), unifies unconnected action buttons on a softer accent style so one- and two-button cards look alike without a wall of solid blue, narrows its provider cards, previews three cards plus Show all in the All section, and keeps already-shown cards in place when Show all reveals the rest.
- **Models setup is readable and keyboard-friendly everywhere** — the new setup screens follow
  every theme's palette, use status labels instead of colour alone, move focus into the add view
  and back to its trigger, step back one level per Escape, announce busy/status/error changes to
  screen readers, show loading placeholders, keep touch targets at least 44px, lay out narrow
  screens in one column and stack the summary actions vertically; all new copy is translated in
  the five interface languages.

- **Live updates use only the stream bus** — the deprecated per-feature SSE endpoints
  (`/api/agent/{id}/events`, `/api/terminal/{id}/events`, file `type=watch` and GET
  `/api/auth/login/{provider}`) and the `?stream=legacy` rollback switch are gone. Hidden tabs
  only detach terminal and file channels on the bus while keeping the agent channel, and an
  agent session stays alive through its channel subscription instead of periodic lease requests.
- **Sub-agent waits read the same and wait longer** — a foreground `Agent` call and a waiting
  `get_subagent_result` card now share one title, “Waiting for sub-agent to complete”, with the raw
  tool name in the tooltip, so a timeout cannot read as a failed launch; the default wait budget is
  now two hours instead of 30 minutes.
- **Long-running turns fold without losing the live step** — process details now offer a peek state
  that caps the newest steps to a bounded height, grouped in a faint bordered block with quiet pill
  controls in the header and footer that strengthen on hover, while the summary line leads with the
  step currently running even when the turn is fully collapsed. The header chevron keeps its two-state collapse/expand toggle and
  reopening returns to the last open form, so completed turns still open as one line and a long run
  can be folded down without losing sight of what it is doing.
- **Process fold choices survive a page reload** — a turn's collapsed, expanded or peek state is
  kept in the browser per session for up to the 2000 most recent turns, survives a live turn
  gaining its persisted id without resetting, and is restored before the first paint instead of
  flashing expanded and then collapsing. Folding while following the tail keeps the bottom
  anchored.
- **Short process runs hide the peek control** — turns with three or fewer message steps no
  longer show the "Recent steps only" pills, since every step already fits on screen.
- **Collapsing a turn keeps its header in place** — clicking a process header no longer jumps it
  down to the answer on short turns whose final answer was also on screen.
- **Selected session row stands out** — the selected session row carries a soft accent wash and a
  full-height left accent edge that follows its rounded corners, replacing the short detached
  mark that was easy to miss.
- **Turn outline opens on demand** — the chat history rail no longer pops a wide panel when the
  pointer crosses it. A compact outline toggles from the rail's top button, replaces the rail
  inline as a real side column so the chat shrinks rather than being covered, stays open until
  closed with Esc or its close button, highlights the current turn, and shows each turn's prompt,
  tool count and answer outline.
- **File tabs switch instantly** — the artifacts list and open file viewers stay mounted together
  (up to eight recent viewers), source text and diff answers are cached, and hidden tabs no
  longer refetch an unchanged file. Checkpoint diff/status answers are cached server-side and
  hovered turn chips warm their diff, while the syntax highlighter starts idle so the first file
  opens faster.
- **Long sessions open faster** — session reads parse large transcripts in parallel, build the
  branch tree from navigation-only entries instead of copying message bodies, walk settings by
  parent links, and project the latest window without cloning the raw branch first.

### Fixed

- **Custom providers keep only their configured models** — a provider that
  defines its own endpoint and model list in `models.json` no longer gets padded
  by every model a catalog refresh fetched for the same provider, so a
  command-code setup with two models shows and offers two models instead of 118.
- **Provider details save without opening the advanced editor** — toggling
  compatibility or editing another `models.json` field from a provider or model
  detail now shows the same Save and Discard bar as the advanced editor, so a
  checked compatibility option is clearly saved.
- **Immediate waiting feedback inside the turn box** — a live turn's bordered process group is now
  present from the waiting state onward, with a spinner, its current phase (waiting for the model,
  responding, compaction or queued messages) and a ticking elapsed time in the header; process
  steps then stay inside the same border instead of appearing bare and later being wrapped by a
  suddenly appearing box, while the answer streams below it in its final place.
- **A collapsed thinking block opens on any click** — a lingering text selection elsewhere on the
  page or a double-click no longer keeps a collapsed thinking card from expanding; only an expanded
  card preserves a selection inside its text when collapsing.
- **A long turn keeps its fold while older history loads** — a page starting inside a long turn
  now keeps that turn's stable anchor identity, so prepending earlier steps no longer remounts
  the process group or re-expands a turn the reader had collapsed or peeked into “recent steps”;
  scroll anchoring also holds the reading row when older steps land inside an existing process
  group.
- **Turn artifacts show without an answer, and errors show once** — a turn's changed files now
  render even when the turn ended without a final answer, instead of disappearing with the
  answer slot; a finalized reply that carries a provider error or truncation notice no longer
  repeats that notice inside its process details as well as under it.
- **Fold anchoring is consistent after a turn settles** — only a live turn the
  reader is actively following keeps the tail anchored while streaming; a
  completed last turn now expands/peeks with the same header or clicked-control
  anchor as every turn above it.
- **Short conversations stay near the composer** — a transcript with only a few
  rows (a new chat, a short session, or a turn whose process group was collapsed
  or peeked) used to sit at the top with a large blank gap above the input;
  short transcripts now pack against the composer while longer ones still scroll
  from the top.
- **No more jumping phase row above the composer** — the standalone “running
  tool / waiting for model” line disappeared whenever streaming text started and
  reappeared between steps, shifting the composer and duplicating the live step
  already shown in the process group header; it has been removed.
- **The streaming answer stays outside the process box** — thinking and tool
  steps arriving while a turn runs stay inside the live fold group, while the
  answer streams below its border from the first token instead of sitting inside
  the process details and jumping out when the turn settles. The peek view still
  follows new steps until the reader scrolls up.
- **Context usage updates after compaction** — manual and automatic compaction
  now re-read the session's context usage, so the gauge reflects the compacted
  context instead of keeping the pre-compaction percentage.
- **Recent-steps view follows new progress** — the bounded peek view now keeps
  its tail in view when a new step arrives while the reader is following it, and
  stops following after the reader scrolls up inside it.
- **Turn artifacts stay under the answer** — changed-file chips no longer repeat inside the
  process blocks split out of the same answer entry; they render only under the turn's final
  answer.
- **Collapsing to peek keeps the clicked control in view** — clicking “只看最近几步” at the
  bottom of a long turn scrolls with the shrunken box so the box no longer lands a screen above
  the viewport.
- **Sidebar and model loading stop doing redundant work** — the session list no
  longer re-reads every subagent transcript on each request (hundreds of sessions
  and subagents load in milliseconds instead of seconds), the first-message
  preview is capped so the catalogue stays small, and development StrictMode
  re-runs reuse the initial session and model requests instead of duplicating
  them or showing a cancelled `/api/models` request.
- **Scroll-to-bottom button stays in the chat view** — switching to the terminal, Git, Code or
  other views no longer leaves the floating down-arrow button hovering over the active view; it
  only appears while the chat view is active.
- **Timed-out sub-agent waits keep one state** — a wait that ran out its budget now keeps its
  warning edge along with its timeout border and pill after the child completes, instead of
  showing a green edge beside “Wait timed out”.
- **Composer aligns with the transcript again** — the input box and the new-session hero no longer
  reserve extra right-side space for the old floating history rail, so both sides of the chat
  column line up.
- **Files and images drop into the composer on macOS and WebKit** — dragging files or folders from
  Finder or a WebKit window now shows the drop overlay, attaches images and uploads other files.
  Hovering file drags are recognized even when WebKit exposes no item entries, WebKitGTK file-URI
  drops resolve local paths through loopback-only routes, and the desktop shell lets HTML5 drops
  reach the page instead of consuming them natively.
- **Compaction no longer brings back the message just sent** — a long compaction no longer blocks
  the prompt/stop commands or event delivery on the stream connection, and its completion refreshes
  the history without unmounting the composer, so draft text is not restored into the input box
  while the queued message starts running.
- **Dock view chooser fits narrow sidebars** — the empty right-dock picker now lays its view
  buttons out in a centered two-column grid instead of clipping the last option when the dock is
  narrow.
- **Artifacts include script edits and newly created sessions** — the session's file list
  now merges successful write/edit/apply_patch calls with every turn checkpoint's changed
  files, so edits made through bash or scripts appear too. Newly promoted sessions are
  scanned, deletes stay in history as missing files, and one server request replaces paging
  the transcript and per-row metadata requests.
- **A slow prompt no longer looks lost** — the composer waits for the server to accept a prompt
  instead of giving up after 15 seconds while the session starts or its turn checkpoints
  initialize, so a message that will be saved no longer sits with no answer and returns to the
  input box after a reload.
- **A finished answer always shows its changed files** — the server now publishes each turn's
  changed-file list as soon as the turn commits and includes it in the session read, so the
  list under the answer appears without waiting for the sidebar's running indicator or polling.
- **Finished sessions settle back to idle in the sidebar** — a settled run clears stale
  compaction state, queued prompts waiting behind compaction no longer count as an active run,
  and the sessions status channel always re-syncs from a fresh snapshot when a tab joins or the
  stream reconnects instead of replaying from a cursor that may have skipped a transition.
- **Interrupted runs no longer look like completed tool calls** — a server shutdown asks running
  pi sessions to abort and waits briefly for their tool results before killing the child, and a
  later session read repairs calls left without results by appending marked error tool results.
  The chat draws such calls as interrupted errors with a visible notice instead of green done
  cards, so a restart mid-tool cannot silently end a turn with no result.
- **A running Agent card opens its sub-agent transcript again** — while a
  foreground `Agent` call is still waiting, its card links to the active child
  session from the family catalog, shows that child's running/queued status
  instead of an unclickable "Waiting for sub-agent…" pill, and offers the View
  session button before the tool result arrives.
- **Timed-out sub-agent waits no longer look like running calls** — a returned
  `Agent` or `get_subagent_result` wait that ran out its budget shows a warning
  "Wait timed out" pill and settled card, while a returned card whose child is
  still active labels its status as the child's; only the call actually
  executing shows as running.
- **Running sub-agent transcripts refresh on their own again** — the transcript
  and trace dialog now keeps polling while the sub-agent is active either in the
  server's running set or in the session's persisted `starting` / `queued` /
  `running` status, and refreshes the header status too, so a standard PI child
  updates without pressing the refresh button.
- **The Agents button shows running sub-agents again** — while sub-agents are
  starting, queued or running, the top-bar Agents badge shows that running count
  ringed by a spinner instead of falling back to the family's total count. A
  standard PI sub-agent child is recognized through its live lock marker, so its
  running status is not downgraded to interrupted.
- **Session usage includes sub-agents without double-counting time** — the top bar usage
  button, Session Info panel, composer context/cache gauges and Agents panel now share one
  family usage reading: tokens, cost and tool counts sum the root session and every sub-agent,
  while active time is the union of recorded active intervals so concurrent sub-agents no longer
  turn 12 hours into 24. Context, model and message counts stay scoped to the current session,
  live `get_state`/`get_session_stats` carry real active time instead of `0`, `/session` no longer
  shows a stale snapshot time, and per-session summaries are cached per file fingerprint.

- **Running indicators share one quiet ring** — sidebar running rows, Agent
  status marks, tool cards and the Agents button badge now draw the same light
  circular track with a small rotating accent arc, and stop under reduced motion.
- **Running spinners are easier to see** — the inline running spinners in sidebar
  rows, group summaries, Agent rows and tool cards are larger and use the
  palette's stronger accent color, while keeping the same light ring and short arc.
- **Trace timing shows local time** — the trace detail panel's timestamp row now
  renders the event's local wall time with its UTC offset instead of a UTC string,
  matching the started and finished clocks beside it.
- **No model now leads straight to Models** — when no model is available, an empty
  new session hides its composer until the model list answers and then shows a
  model setup prompt with one button that opens Settings › Models; the no-project
  page shows the same prompt. Closing Settings refreshes the list, and the first
  available model restores the composer or the select-project prompt. Loading,
  model errors and a missing project folder are never mistaken for having no model.

### 中文

**新增**

- **引导式模型服务设置**：设置 › 模型现在默认显示已连接服务概览，列出每项服务的接入类型、可用
  状态、已启用/总模型数、默认模型归属和启用开关，原树形编辑器仍保留在「高级编辑」入口中一步
  可达。「添加模型服务」统一流程提供推荐、本地和自定义三条路径，按界面语言或显式选择进行区域
  排序（不读取 IP 或网络位置），卡片直接提供登录/API key 按钮，并可搜索全部服务商（包括已连接
  服务）；切换地区不会隐藏任何服务商。
- **连接即用**：保存凭据或端点后会自动获取模型、仅在当前适用范围会隐藏该服务全部模型时启用它，
  并仅在不存在默认模型时自动选一个默认模型，随后显示含「开始使用」和「查看模型」的完成摘要。
  模型列表获取失败时已保存的凭据仍保持连接，可重试或手动添加模型。
- **本地运行时探测与自定义端点引导**：本地分段会一次性检测固定回环地址上的常见运行时
  （Ollama、LM Studio、llama.cpp/LocalAI、vLLM、SGLang），发现的运行时无需 API key 即可一键
  连接，也支持手动输入地址并提示非回环或明文 HTTP 风险。自定义端点默认只展示基础字段，把自定义
  headers、兼容选项、上下文覆盖、采样参数和手动模型折叠到高级设置，连接前先自动获取模型，取不到
  时也可手动添加。不会自动安装、启动、下载或扫描局域网，探测也不携带任何凭据。
- **Web 预览自动发现本机 HTTP 端口**：预览工作区可见时会扫描当前项目关联进程（任务运行、终端
  PTY，以及平台可读 cwd 时工作目录位于项目内的同用户进程）拥有的 TCP 监听端口，规范化通配符
  绑定、排除 pi-star 自身端口并做短超时探测，只列出真正响应 HTTP 的服务。发现的服务会出现在
  预览目标选择列表中，一键即可打开，并与终端/任务打印的 URL 自动去重合并；端口关闭后自动消失。
  无关服务和非 HTTP 端口不会被列出，手动输入和已打印 URL 的发现方式保持不变。
- **只读日志预览**：Preview 新增 `log` 标签，可查看项目任务运行输出与 `*.log` 文件，空白标签会
  列出当前项目的任务运行和发现的日志文件，也支持手动输入相对路径。读取按游标有界增量进行，
  支持 ANSI 剥离展示、大小写不敏感搜索与高亮、ERROR/WARN/INFO/DEBUG/其它级别筛选、跟随/暂停/
  恢复、清空视图，并对截断、轮转、文件删除和任务过期给出清晰提示。任务日志复用现有运行输出环，
  文件日志不会整文件载入或修改文件，日志内容也不会写入工作区状态或 localStorage。
- **无模型引导直达添加流程**：没有可用模型时，引导页的「配置模型」按钮会打开设置 › 模型的
  「添加模型服务」视图（有可用推荐时默认推荐，否则默认本地），普通入口打开模型设置仍进入概览；
  引导页本身不请求服务商认证列表，关闭设置后会刷新并恢复输入框或项目提示。
- **会话亲和性请求头开关**：自定义兼容服务商可在高级设置或服务商详情中开启会话亲和性请求头，
  自动写入 `compat.sendSessionAffinityHeaders: true`，供 Command Code 等需要按会话携带 ID 的
  网关使用；重新连接同一端点时也会补全缺失的兼容性字段，同时保留已有配置。


- **模型列表会在后台按需更新**：每个提供商记录上次成功获取的时间，并按本地、自定义、网关或官方类型采用不同有效期；应用启动、窗口重新聚焦、网络恢复、打开模型选择器，以及保存凭据或修改配置后，都会在后台刷新已过期的列表，有新模型时自动重新加载界面。刷新会保留提供商自己发布的名称、上下文/输出上限、模态、推理等级和价格；刷新期间继续展示上一份可用列表，获取失败会退避而不是用 models.dev 目录覆盖它（该目录仅作为没有模型列表接口的提供商的兜底）。
- **只读数据文件预览**：CSV、TSV、JSON、JSONL/NDJSON、JSONC 与 JSON5 文件可以在 Preview 工作区的数据标签以及文件浏览器中查看，支持连续滚动的虚拟表格、排序、搜索、列筛选、列隐藏、列宽调节和已加载行的复制/CSV/JSON 导出。JSON 文档新增 JSON Hero 风格的结构树（类型徽标、数量、键盘/筛选/展开操作和选中节点 JSON 预览）、分栏列视图、带行号的源代码视图，以及数组、对象和标量的表格视图。表格数据按打开文件在服务端有界缓存；缺失字段、null、空字符串、截断值与畸形 JSONL 行都有清晰区分。
- **未推送提交一目了然**：历史视图会在尚未到达远端 origin 的每个提交上显示醒目的“未推送”
  标记，包括从未推送过的新分支。
- **pi-star 独立数据目录**：pi-star 自己的侧边栏状态、工作区布局和会话索引缓存改放到独立
  数据目录（`--data-dir`、`PI_STAR_DATA_DIR` 或平台数据目录），不再写入 pi 的 `~/.pi/agent`；
  `trust.json` 等与 pi 共享的协议文件继续留在 pi 目录。升级后首次启动会迁移已有会话 UI 状态；
  桌面壳仍用 `net.quadhub.pi-star` 保存 `desktop.toml` 与日志。
- **工作台布局跨浏览器跟随项目**：终端标签、分屏及其目录、代码/Git/预览标签、右侧 dock 与
  最近运行任务改为按项目保存在服务端（`state/workspaces/<hash>.json`，按 section 维护独立
  revision，互不冲突）。`localStorage` 只作首屏缓存并在首次启动时迁移旧数据；清空浏览器或换
  一个浏览器访问同一服务都能恢复同一份工作台。
- **项目颜色与项目设置弹层**：每个项目可从跟随主题的 15 色加默认色中挑选标识色，调色板参考
  终端配色以 8×2 网格显示大尺寸实心色块并在选中项上打勾；项目名称会在侧栏分组、按日期列表、
  项目上下文栏、项目选择器和搜索结果中着色。项目菜单提供快捷调色板，并新增“项目设置”弹层
  编辑显示名称与颜色。项目名称从侧栏会话状态迁到独立的 `state/project-settings.json`
  （`GET`/`PATCH /api/project-settings`），首次启动自动迁移；调色板在所有主题上满足 WCAG AA
  对比度。
- **没有模型时直接引导到模型设置**：没有可用模型时，空新会话页会在模型列表返回前隐藏
  输入框，确认无模型后显示配置提示和「配置模型」按钮，点击打开 Settings › Models；无项目页
  显示同一提示。关闭 Settings 会刷新模型列表，出现可用模型后恢复输入框或选择项目提示。
  加载中、模型错误和项目目录缺失不会被误判为没有模型。

- **统一的快捷键系统与查找入口**：新增统一命令注册表、桌面原生键位（`⌘N`/`Ctrl+N` 新建会话、
  `⌘P` 快速打开、`⇧⌘P` 命令面板、`⌘,` 设置、`⌘1…6` 主视图、`F6` 焦点区域、`⌘W` 关闭标签等）、
  macOS 原生菜单、命令面板、`⌘/` 快捷键帮助、可在 Settings › Shortcuts 中修改并检测冲突的
  键位设置，以及菜单/tooltip 的平台键帽提示。保持终端/输入框/输入法边界，Windows/Linux 的
  shell/readline 常用键在终端内透传，Composer 按键决策与 pi-web 的纯函数规则一致。

**变更**

- **概览卡片去掉多余的启用全部开关**：已连接服务卡片不再显示每张卡的「启用全部」开关，但保留「可用 / 已停用 / Key 无法解析」状态标签（启用 0 个模型即显示已停用），同时保留数量、默认模型和「管理」。
- **`/api/models` 首次读取后保持快速响应**：服务端快照改为在 `settings.json`、`models.json`、`auth.json` 或 `models-store.json` 变化前一直缓存，不再每 5 秒重读；作用域与全部模型共用一次解析，普通 JSON 文件跳过 JSONC 去注释流程。
- **家族用量改为事件驱动**：运行会话期间不再每 3 秒轮询 `/api/sessions/stats`；无子 Agent 的会话直接使用实时会话摘要，有子 Agent 的家族在会话内容推进、子 Agent 启动/结束或标签页返回时刷新。
- **打开模型设置不再触发刷新**：模型面板打开时直接显示缓存的 models.json 和上次模型快照，不再发起模型列表刷新，也不再等待服务商请求；其他时机触发的后台刷新完成后仍会原地更新面板。
- **OpenCode Go 加入推荐服务**：服务商目录在两个地区的「推荐」区块中都会列出 OpenCode Go，推荐区块上限调整为 8 张卡片，不会挤掉原有推荐项。
- **用量打开即刷新与 Kimi 图标修正**：打开支持用量统计的已连接服务商时会自动刷新当前用量，刷新期间继续显示缓存数据；Kimi 标志改为黑色品牌底，白色图形在浅色主题下也清晰可见。
- **快捷键设置铺满对话框宽度**：快捷键列表不再限制在 820px 宽，右侧不再留出大片空白。
- **选中会话样式与设置侧边栏一致**：当前会话行保持圆角卡片样式，但加强浅强调底色与边框辨识度，不再使用左侧强调色条，并保持原有圆角不变。
- **设置对话框视觉统一**：主按钮统一改为浅强调色填充样式，不再使用整块纯蓝；所有分栏侧边栏的行参考「常规」页侧边栏的圆角卡片样式但去掉图标、保持更紧凑的高度，并统一分组间距、相同的边框/底色选中态和底部操作区。
- **已连接服务卡片保持紧凑宽度**：模型概览改用自适应多列网格，卡片保持紧凑宽度而不再两列铺满；「高级编辑」入口移到「已连接服务」标题右侧，设置顶部当前标签的下划线铺满整个标签宽度，默认模型单独放在模型数量下方并占满卡片宽度，推荐地区选为自动时不再重复显示解析后的地区文字。添加服务的分段标签与搜索框固定在顶部同一行且不参与滚动，默认按推荐 / 常用 / 全部三个带标题区块展示（已连接服务留在各自区块中，仅显示「已连接 · 管理」状态，不再单列「已连接」区块），未连接服务的操作按钮统一为更柔和的强调样式、单按钮和双按钮卡片一致且不再满屏纯蓝，卡片更窄；「全部」区块默认最多预览 3 个服务加一个「显示全部」，点击后展示其余全部且已显示卡片不会移动或重排。
- **模型设置界面在所有主题和屏幕上都更易用**：新的设置界面使用各主题的配色 token，状态同时配有
  文字而不只靠颜色；键盘焦点会进入添加视图并在返回时回到触发按钮，Escape 每次只后退一级；
  忙碌、状态和错误变化会通过无障碍区域播报；加载时显示占位骨架；触屏目标不小于 44px，窄屏改为
  单列，完成页动作纵向排列；所有新增文案均已提供五套界面语言翻译。

- **实时更新只走流总线**：已弃用的逐功能 SSE 端点（`/api/agent/{id}/events`、
  `/api/terminal/{id}/events`、文件 `type=watch` 以及 GET `/api/auth/login/{provider}`）与
  `?stream=legacy` 回滚开关已移除。隐藏标签页只会在总线上退订终端与文件频道并保留 Agent
  频道；Agent 会话通过频道订阅保持存活，不再依赖周期性的 lease 请求。
- **子代理等待文案统一且等待更久**：前台 `Agent` 与等待中的 `get_subagent_result` 卡片统一显示
  “等待子代理完成”，原始工具名保留在悬停提示里，超时不再像启动失败；默认等待上限从 30 分钟
  提高到 2 小时。
- **长回合收起后仍能看到当前步骤**：处理详情新增“只看最近进度”的高度受限视图，只展示最新的若干
  进度，并用一圈浅色边框把标题栏、步骤和底部控件收成一个整体；标题栏和底部的胶囊切换按钮默认
  较淡、悬停时加深。摘要行在运行中会优先显示当前正在执行的步骤，完全收起也能看到进度。标题栏箭头仍是折叠／展开二态开关，再次展开会回到上次的展开形态
  （只看最近收起的回合重新展开仍是只看最近），已完成回合依旧默认一行展示。
- **处理步骤的收起状态在刷新后保留**：每个回合的收起、展开或“只看最近”形态会按会话保存在浏览器中，
  覆盖最近 2000 个回合；运行中的回合落盘获得正式 id 时不会丢失选择，刷新后也会直接以最终状态渲染，
  不再先展开再折叠；在底部跟随状态下折叠会保持底部锚定。
- **步骤较少的回合不再显示“只看最近”按钮**：三条消息及以内的回合全部内容本来就能完整显示，
  因此不再展示标题栏和底部的“只看最近几步”按钮。
- **折叠回合时标题保持原位**：点击处理详情标题栏收起时，不再因为最终回答也在视野内而把标题
  向下推到回答上方。
- **选中的会话行更醒目**：选中的会话行带有柔和的强调色底色和沿圆角左边缘贯穿整行的强调边，
  替代了此前容易忽略的短小标记。
- **轮次目录改为按需展开**：聊天历史轨不再在鼠标掠过时弹出宽面板。目录改由轨道顶部的按钮
  开关，展开时以内联栏替换历史轨并让聊天区相应收窄，而不是浮在聊天上方；面板保持打开直到
  按 Esc 或关闭按钮，同时标出当前轮次、显示每轮提问、工具次数和回答大纲。
- **文件标签切换即时完成**：产出物列表和已打开的文件查看器同时保持挂载（保留最近八个查看
  器），缓存文件内容和 diff 结果，隐藏标签不再重新请求未变化的文件；检查点 diff/status
  由服务端缓存，鼠标悬停轮次变更文件时预取 diff，语法高亮 worker 在空闲时预热，首次打开
  文件更快。
- **超长会话打开更快**：会话读取会并行解析大文件，分支树只保存导航所需字段而不是复制消息
  正文，设置沿父链回查，并直接投影最新窗口而不先克隆整条分支。

**修复**

- **自定义 Provider 只显示已配置的模型**：在 `models.json` 中自行定义端点和模型列表的
  Provider 不再被目录刷新抓取到的同 Provider 其他模型撑大，command-code 配置了两个模型
  后会显示并使用这两个模型，不再是 118 个。
- **非高级编辑模式下也能保存 Provider 详情**：在 Provider 或模型详情中勾选兼容性或修改其他
  `models.json` 字段时，现在会显示与高级编辑相同的保存/放弃操作栏，勾选后能明确保存。
- **发送后立即在回合框内显示等待反馈**：进行中回合的带边框处理过程组从等待阶段起就一直存在，
  标题栏显示 spinner、当前阶段（等待模型、正在响应、压缩上下文或排队消息）和持续走动的耗时；
  后续过程步骤都在同一个边框内出现，不再先裸显示、等第一步到达后才突然套上外边框，而回答从
  第一个 token 起就在框外按最终位置流式显示。
- **流式回答从一开始就在过程框外**：运行中的思考和工具步骤继续留在实时折叠组内，回答则从
  第一个 token 起显示在过程框下方，不再先出现在过程详情里、等回合结束后才跳到框外。
- **压缩完成后更新上下文占比**：手动与自动压缩结束后都会重新读取会话上下文用量，占比会反映
  压缩后的上下文，不再停留在压缩前的数值。
- **收起状态的思考过程点击即可展开**：页面其他位置残留的文本选区或双击不再阻止收起的思考卡片展开；
  只有展开后的卡片在折叠时会保留卡片内文本选区。
- **长回合加载更早历史时保持折叠状态**：从长回合中间开始的分页现在使用该回合稳定的锚点身份，
  加载更早步骤时不再重建过程组，也不会把读者已折叠或“只看最近”的回合重新展开；更早步骤插入
  已有过程组时，滚动锚点也会保持当前阅读位置。
- **无回答时也显示改动文件，错误提示不再重复**：即使回合没有最终回答，该轮改动的文件也会显示，
  不再随回答位置一起消失；带服务商错误或截断提示的回复及其处理详情也不再重复显示同一条提示。
- **只看最近视图随新进度滚动**：读者停留在尾部时，新增步骤会让受限视图继续贴住最新内容；
  读者在视图内向上滚动后则暂停自动跟随。
- **轮次产出物只显示在回答下方**：同一回答条目拆分到处理详情里的过程块不再重复显示改动文件
  标签，产出物只出现在该轮最终回答下方。
- **收起为只看最近时保持点击位置**：在长回合底部点击“只看最近几步”后，视图会随收起的区域
  调整滚动，过程框不再落到视口上方约一屏的位置。
- **侧边栏和模型列表不再重复加载**：会话列表不再每次请求都重新解析每个子代理会话（数百个会话与
  子代理时从数秒降到毫秒级），首条消息预览限制长度以控制响应体积；开发模式下 StrictMode 重复
  执行 effect 时会复用首次会话与模型请求，不再重复请求或显示被取消的 `/api/models` 错误。
- **回到底部按钮只在对话视图显示**：切换到终端、Git、代码等其他视图后，悬浮的向下箭头不再
  残留在当前视图上，只有对话视图处于活动状态时才会出现。
- **等待超时的 subagent 卡片状态一致**：等待超时后即使子会话后来完成，卡片左侧边条也保持警告色，
  与超时边框和“等待超时”标签一致，不再出现绿色边条配超时状态。
- **轨迹计时显示本地时间**：轨迹详情面板的时间戳改为带时区偏移的本地时间，不再显示 UTC
  字符串，与旁边的开始时间和结束时间一致。
- **输入框重新与聊天内容对齐**：输入框和新建会话首屏不再为旧的历史轨浮层预留右侧额外空隙，
  聊天栏左右两侧恢复对称对齐。
- **macOS 与 WebKit 下文件、图片可以拖入输入框**：从 Finder 或 WebKit 窗口拖入文件或文件夹
  时会显示拖放遮罩，图片作为附件加入、其他文件正常上传。WebKit 在文件悬停阶段不提供条目时
  也能识别文件拖拽，WebKitGTK 仅提供本地 file:// URI 的拖拽会通过仅限本机的路径接口还原为
  文件，桌面壳也不再由原生拖放拦截页面拖放。
- **压缩后不再把刚发送的文字放回输入框**：长时间的压缩不再阻塞流连接上的发送、停止命令和事件
  推送，压缩完成刷新历史时也不会用加载页卸载输入框，避免排队消息开始执行后输入框又出现刚才
  发送的文字。
- **侧栏视图选择器适配窄宽度**：右侧停靠栏为空时，视图按钮改为居中的两列网格，不再在侧栏较窄时
  裁掉最后一个选项。
- **产出物包含脚本修改与新会话**：会话文件列表现在合并成功的 write/edit/apply_patch
  调用与每轮检查点的变更文件，因此通过 bash 或脚本做的修改也会出现；新建并提升的会话会
  正常扫描，删除过的文件保留为缺失状态，并且一次服务端请求替代了逐页读取会话和逐行元数据请求。
- **慢速发送不再看起来丢失**：输入框会等待服务器接受消息，而不是在会话启动或回合检查点初始化
  超过 15 秒时提前超时，因此即将保存的消息不会再停留在没有回复的状态，刷新后又回到输入框。
- **回答结束后一定显示改动文件**：服务器在回合提交后立即推送该回合的改动文件列表，并将它
  写入会话读取结果，回答下方的文件列表不再依赖侧栏运行状态或轮询，结束后即可显示。
- **结束的会话会回到空闲状态**：回合 settle 时清除残留的压缩状态，排在压缩后面的输入
  不再被当作正在运行；页面隐藏或流重连后，状态通道总是重新获取完整快照，不会因为跳过
  游标而漏掉状态变化。
- **被中断的运行不再显示为已完成工具调用**：服务关闭时会请求运行中的 pi 会话中止，并短暂
  等待工具结果落盘后再终止子进程；之后读取会话时会为末尾缺少结果的工具调用补写带标记的错误结果。
  聊天界面把这类调用显示为中断错误和明确提示，而不是绿色完成卡片，服务重启不会再静默地
  结束一轮任务。
- **运行中的 Agent 卡片可以直接打开子 Agent 对话**：前台 `Agent` 调用仍在等待时，
  卡片会从会话家族的实时目录匹配到正在运行的子会话，显示该子会话的正在启动/排队/运行状态，
  并在工具结果返回前就提供“查看会话”按钮，不再只能显示无法点击的“正在等待子代理…”。
- **等待超时的子 Agent 调用不再看起来像仍在运行**：已返回的 `Agent` 或
  `get_subagent_result` 等待调用若耗尽等待预算，卡片会显示警示色的“等待超时”标签并恢复为
  已结束状态；已返回但子会话仍在运行时会注明这是子代理的状态，只有真正执行中的调用才显示
  “运行中”。
- **运行中的子 Agent 对话会自动刷新**：对话与 Trace 对话框在子 Agent 处于服务端运行集合
  中，或会话自身记录为正在启动、排队中、运行中时都会持续轮询内容，并同步刷新标题栏状态，
  标准 PI 引擎的子 Agent 不再需要手动点击刷新。
- **Agents 按钮重新显示运行中的子 Agent**：当子 Agent 处于正在启动、排队中或运行中时，
  顶栏 Agents 徽章会显示正在运行的数量并在外面套上旋转圆环，而不是退回显示家族总数；
  标准 PI 引擎的子 Agent 进程通过运行锁标记识别，状态不再被误判为已中断。
- **会话用量计入子 Agent 且不再重复计算时间**：右上角用量按钮、会话信息面板、输入框下方的
  上下文/缓存指标与 Agents 面板共享同一份家族用量：Token、费用与工具调用按根会话与全部子 Agent
  求和，活跃时长改为活跃区间并集，并发的子 Agent 不再把 12 小时算成 24 小时。上下文、模型与
  消息数量仍只属于当前会话；实时 `get_state`/`get_session_stats` 返回真实活跃时长而不是 `0`，
  `/session` 不再显示旧快照时间；会话摘要按文件指纹缓存，避免多子 Agent 轮询时重复解析日志。

- **运行状态指示统一为浅色圆环加小弧**：侧边栏运行行、Agent 状态、工具卡片与 Agents
  按钮徽标统一使用浅色圆形轨道和小段旋转强调弧，在减少动态效果偏好下保持静止。
- **运行中的 spinner 更清楚了**：侧边栏会话行、分组汇总、Agent 行和工具卡片里的行内
  spinner 更大，并使用每套主题里对比更高的强调色，仍保持浅色圆环加小段弧线的形状。

## [0.9.0] - 2026-12-16

### Changed

- **Turn changes leave out build output** — per-turn change lists and diffs use fodelta's strict
  snapshot view when the bundled fodelta supports it, so ignored files stay hidden even when an
  older snapshot tracked them, and common build/cache directories are skipped when a project has
  no ignore rule. Browsing old turns is filtered the same way, and a turn whose only changes were
  ignored shows no file chips instead of falling back to the raw written-file list.
- **Sidebar menus stay in the current window** — the session and project menus no longer offer
  “Open in new tab”. pi-star is primarily a local desktop app; sessions open in place, while
  Ctrl/Cmd-click and middle-click on a session link keep the browser's own new-window behaviour.
- **Commit line totals in the file list header** — History now repeats a commit's or selected
  range's `+n -n` totals at the right of its “changed files” header, matching the summary above.
- **Crowded artifacts tabs stay reachable** — the artifacts tab strip now scrolls with chevrons,
  the wheel and active-tab auto-scroll when tabs overflow. “Open in Code” moved from the pane header
  into the file viewer toolbar with a code-window icon, so it no longer reads as a tab control.
- **Scrolling up stays where you are** — paging older history keeps the visible row anchored instead
  of the distance from the bottom, while new streamed output no longer pulls the view back down as
  soon as the reader scrolls upward. The scroll-to-latest button reattaches live follow before its
  smooth scroll, and fast scrolling lays out rows already entering the viewport before the next paint.
  Sending a message appends it in normal flow and follows the tail instead of jumping the prompt to
  the top and inserting a large blank spacer below it.
- **A finished turn keeps its progress in place** — the steps watched during a live run no longer
  collapse all at once when the answer arrives, so the transcript no longer changes height and jumps
  under the reader. Completed turns opened later still start folded, and manually toggling process
  details keeps the visible answer or header anchored instead of moving the page.
- **The agent engine stays fixed while the session runs** — QuickPI or standard PI can only be
  switched when the session is completely idle: steer/follow-up messages, queued prompts, a bash
  command and compaction all keep the current engine, and the selector is locked while they run.
  An idle pick switches immediately for the next message, a fresh composer creates its session with
  the chosen engine, and stale state reads no longer undo a newer switch.

### Fixed

- **An accepted QuickPI prompt is saved before the command answers** — the user
  message is persisted and announced on the stream, so a failed start returns a
  refusal that restores the composer text, and a new-session remount no longer
  loses a message that was just sent.
- **Completed tool cards leave no stale copy** — a canonical tool result replaces its live running
  copy, a replayed result for the same call updates the existing card instead of adding a duplicate,
  and replacing or paging the transcript clears early copies already present in the snapshot.
- **Completed subagents still show their conversation** — a finished subagent's status/result
  entries no longer detach from its message branch, so opening its transcript after completion shows
  the conversation instead of an empty view while the trace has content. Older affected sessions are
  read back from their message branch, and resuming one repairs its entry chain first.
- **Messages sent during compaction wait in the queue** — a message sent while compaction is running
  now appears in the composer's queued rows instead of the transcript, and is sent in order once
  compaction ends. Compaction failures and completion are reported on both engines, and Recall or
  Stop returns parked messages (including images) to the composer instead of losing or bouncing them.
- **QuickPI models use their own wire API** — a provider that serves models through more than one API
  shape no longer sends an OpenAI-compatible model to the Anthropic endpoint, which returned an empty
  response. Requests to OpenCode also carry the session header it requires, so those models work in
  QuickPI.
- **New sessions no longer look empty** — a session without a user message yet stays pending instead
  of showing “(no messages)”, and a cached empty row refreshes when the first message arrives instead
  of hiding the real title.
- **The commit file list resizes live** — dragging its divider updates the list while the pointer
  moves instead of only after the drag ends.

### 中文

**变更**

- **每轮改动不再包含构建产物**：内置 fodelta 支持时，每轮改动列表与 diff 使用其严格快照视图，
  被忽略文件即使曾被旧快照跟踪也不再显示；项目没有忽略规则时也会跳过常见构建/缓存目录。浏览旧
  轮次同样过滤，只有被忽略产物变化的轮次不再回退显示原始写入文件列表。
- **侧边栏菜单不再跳转新标签页**：会话与项目组菜单移除“在新标签页打开”。pi-star 以本地桌面应用
  为主，会话在当前窗口打开；会话链接上的 Ctrl/Cmd 点击和中键仍保留浏览器自身的新窗口行为。
- **提交文件列表显示行数汇总**：历史视图中，提交或所选提交范围的文件列表标题右侧也会显示
  与上方一致的 `+n -n` 行数汇总。
- **产出物标签页拥挤时仍可切换**：产出物标签栏在溢出时提供左右滚动按钮、滚轮横向滚动和当前
  标签自动滚入视野。“在代码视图中打开”从面板标题栏移到文件查看器工具栏，并换成代码窗口
  图标，避免被误认为标签控制。
- **向上滚动时保持阅读位置**：加载更早历史时以当前可见行为锚点，而不是按距底部距离恢复；
  读者向上滚动后，新流式输出不会再立刻把视图拉回底部。回到底部按钮先恢复实时跟随再平滑滚动，
  快速滚动也会在下一帧绘制前先布局即将进入视口的行。发送消息会按正常顺序追加并跟随底部，
  不再把输入消息跳到顶部或在下方插入大片空白。
- **回合结束后过程内容留在原位**：实时运行时看到的过程步骤不会在答案到达时一次性全部折叠，
  页面高度不再突然变化、把阅读位置顶走。之后打开的已完成回合仍默认收起；手动展开或收起
  处理详情时，会以可见的回答或标题行为锚点，避免整页跳动。
- **会话运行时引擎保持不变**：QuickPI 或标准 PI 只能在会话完全空闲时切换；steer / follow-up、
  排队消息、bash 命令和压缩运行期间都继续使用当前引擎，选择器同时锁定。空闲时选择会立即切换并
  用于下一条消息，新建输入框会按所选引擎创建会话，旧的会话状态读取也不会再把新选择改回去。

**修复**

- **QuickPI 接受的消息先落盘再应答**：用户消息会先写入会话并通过事件流广播，
  启动失败时返回拒绝并恢复输入框文本，新会话切换视图时也不会再丢失刚发送的消息。
- **已完成的工具卡片不再残留旧副本**：正式工具结果会替换运行中的临时副本，同一次调用的
  重放结果只更新原卡片而不新增重复卡片，替换或分页加载记录时也会清理快照中已有的临时副本。
- **已完成的 subagent 仍能查看对话**：subagent 的状态与结果条目不再脱离消息分支，完成后
  打开对话会显示完整记录，而不是轨迹有内容但对话为空。受影响的旧会话也会从消息分支读回，
  继续运行前会先修复条目链。
- **压缩期间发送的消息会排队等待**：压缩进行时发送的消息现在会显示在输入框上方的排队列表，
  不会再先出现在对话里再被退回；压缩结束后会按顺序发送。两个引擎都会正确报告压缩状态与
  失败结果，召回或停止时也会把排队消息连同图片退回输入框。
- **QuickPI 按模型使用对应的 API**：同一提供商下的不同 API 模型不再被发到错误的接口（此前会
  返回空响应或 404），发往 OpenCode 的请求也会携带其必需的会话头，这些模型可以正常使用。
- **新会话不再显示为空**：还没有用户消息的会话保持等待状态，不再显示“(无消息)”，已缓存的空行
  会在第一条消息到达后刷新，不会盖住真实标题。
- **提交文件列表拖动时实时缩放**：拖动分隔条时文件列表立即跟随调整，不必等到松开鼠标。

## [0.8.0] - 2026-12-15

### Added

- **Preview workspace** — the main view's sixth tab holds a project-scoped strip of tabs for looking
  at a running app without leaving the window: a web page in a frame, its own console, and a
  read-only SQLite database. Switching tabs keeps the page loaded, an address that is already open
  focuses its tab, and the `+` menu starts a web preview or a SQLite tab.
- **Web previews that work on pages refusing to be embedded** — the server probes a dev server and,
  when a page forbids framing, serves it through a loopback proxy with its own origin per target, so
  root-relative URLs, cookies and the HMR connection keep working. The toolbar shows whether a tab is
  direct or proxied, can pin either mode, offers four device sizes, and opens a console drawer with
  the page's own logs.
- **Preview in the right dock** — the dock's view picker gains Preview beside Code, Diff and
  Terminal, so a page or SQLite database can sit beside the chat while the main view keeps its own
  tabs. Each dock preview pane owns its own workspace, independent of the main view's.
- **Read-only SQLite browsing** — the preview lists a project's SQLite files, shows tables, columns,
  indexes and foreign keys, filters the object tree, searches a table across every column, pages and
  sorts rows with resizable or hideable columns, and inspects cells as pretty-printed JSON, image
  BLOBs or hex. The Query page has a SQL editor with schema completion, recent statements and
  `EXPLAIN QUERY PLAN`; writes are refused before they reach SQLite, results are bounded by rows, cell
  size and time, and `NULL`, an empty string and `0` stay visibly different.
- **Write access stays opt-in** — the SQLite Query page is read-only until the reader confirms
  unlocking writing for the current file; it can be locked again at any time and is never remembered.
  Query history, SQL formatting and a database-changed reload banner round out the tab.
- **Zoom and pan in the image viewer** — clicking an image in the chat opens a viewer that zooms
  around the pointer with the mouse wheel or a trackpad pinch, also offering toolbar buttons,
  double-click, `+`/`-`/`0` shortcuts and two-finger pinch. Dragging or the arrow keys pan a zoomed
  image without letting it leave the window's edges, and one click or a double-click returns to fit.

### Changed

- **Bundled pi 1.10.0** — the desktop app's agent runtime moves from pi 1.9.1 to pi 1.10.0, with its
  regenerated model catalog (43 providers, 1693 chat models). Session format, RPC surface and the
  extension API this app uses are unchanged; a duplicated `AGENTS.md` reached through a symlink no
  longer enters the QuickPI prompt twice.
- **Composer keys follow the Send key you chose** — on a phone, Enter breaks the line and
  Ctrl/Cmd+Enter sends until Enter is chosen on that browser, after which Enter sends there too. A
  `/` or `#` menu with no matches leaves the arrow keys to the caret, and ordered list items renumber
  when one is inserted or deleted.
- **`@` completes explicit paths** — `./`, `../`, `~/`, absolute and Windows paths list their folder
  while typing, folders first, matching names by prefix, substring or letters in order and capping
  at 200 with a `200+` label.
- **Sampling parameters are editable** — Settings › Models edits a model's `samplingParams` and
  `samplingParamsByThinkingLevel` as JSON, and refuses a shape pi would drop. A fresh composer shows
  the reasoning level clamped to what the model supports, and a session started behind it keeps the
  picked level across a model switch.
- **Reading position and column alignment** — loading older history keeps the row you are reading in
  place, and the composer and scroll-to-bottom button follow the transcript's scrollbar gutter.
- **Quote with `Q`** — while the selected-text popover offers it, `Q` quotes the selection (outside
  fields and without modifiers).
- **A fork links back to its origin** — Session info shows `Forked from` and opens the origin session.
- **Extension panels** — Close sends Esc, and an expanded widget no longer repeats its key above its
  lines.

### Fixed

- Markdown: bracket display math renders inside blockquotes, a reply opening with `---` keeps its
  text (only a real YAML mapping is preview metadata), map notation is not read as a Windows path,
  and SVG fence previews are capped at a Mermaid preview's height. Emoji are never cut in half in
  titles, previews, toasts, branch labels or shortened errors. Relative times round up to the next
  unit ("1 day ago"), and a single conflicting upload says "1 file already exists".
- In the right dock, closing a pane never hides the dock: closing the only pane's view removes it in
  one step instead of leaving an empty "New pane" strip above an apparently unchanged picker.
- A running tool card stays neutral until its result is final; a truncation notice's Compact context
  button compacts again; thinking text, queued messages, session rows, search results and toasts take
  their own RTL direction.
- Worktrees can only be managed from a repository or worktree root, so a subdirectory workspace
  cannot widen the file allow-list; the worktree folder suffix is configurable with
  `PI_STAR_WORKTREE_BASE_SUFFIX`. Removing a plugin the scope does not configure answers 404.
- Terminal paste on touch screens: the portrait extra keys gain a two-row PASTE button that reads the
  clipboard, and a one-finger press moves the terminal's hidden input under the finger so the system
  Paste menu can find it; a pasted password no longer lingers in that input.
- Skills toggling edits only skills the resource loader loads for the session folder, so a skill
  linked in from any folder can be toggled; a read-only skill file reports that it is read-only in
  the page language.
- A dropped event stream reconnects and reads what it missed (tool results, assistant messages and a
  run that settled while the stream was down), and a session read started before a run ended re-reads
  instead of showing the run unfinished.
- Settings, the debug panel and the project trust dialog load only when opened, so the first screen
  opens faster.

### 中文

**新增**

- **预览工作区**：主视图新增第六个标签，里面是按项目保存的标签条，把「运行结果」留在窗口里：网页、它自己的控制台，以及只读的 SQLite 数据库。切换标签不会卸载页面；打开一个已经打开的地址会聚焦那个标签，而不是复制一份。`+` 菜单可以新建网页预览或 SQLite 标签。
- **拒绝被嵌入的网页也能预览**：服务端先探测开发服务器，页面禁止被框住时，改由每个目标独立的本地代理提供，各自拥有独立 origin，根相对 URL、cookie 和 HMR 连接都能正常工作。工具栏会显示当前是直连还是代理、可以固定其中一种、提供四种设备尺寸，并能打开页面自己的 console 抽屉。
- **右侧停靠栏可放预览**：停靠栏的视图选择器在代码、变更、终端之外新增「预览」，可以把网页或 SQLite 数据库放在对话旁边，主视图仍保留自己的标签。每个停靠栏预览窗格拥有独立工作区，不与主视图共享。
- **只读 SQLite 浏览**：预览会列出项目里的 SQLite 文件，展示表、列、索引和外键，可筛选对象树、按任意列搜索表格、分页并排序、调整或隐藏列，并以格式化 JSON、图片 BLOB 或十六进制查看单元格。查询页提供带表结构补全的 SQL 编辑器、最近查询和 `EXPLAIN QUERY PLAN`；写语句在到达 SQLite 之前就被拒绝，结果按行数、单元格大小和时间设限，`NULL`、空串和 `0` 在界面上保持可区分。
- **写入仍需手动解锁**：SQLite 查询页默认只读，只有确认解锁当前文件的写入权限后才能执行写语句；可以随时重新锁定，解锁状态不会记住。查询历史、SQL 格式化和数据库文件变化后的重新加载提示也一并补齐。
- **图片查看器可以缩放和平移**：在对话里点开图片后，可以用鼠标滚轮或触控板双指在指针位置缩放，也可以用工具栏按钮、双击、`+`/`-`/`0` 快捷键和双指捏合。放大后可拖动或用方向键平移，图片不会被拖出窗口边缘，点「适应窗口」或双击即可还原。

**变更**

- **内置 pi 1.10.0**：桌面版内置的 agent 运行时从 pi 1.9.1 升级到 pi 1.10.0，并重新生成模型目录（43 个 provider、1693 个对话模型）。本应用用到的会话格式、RPC 接口与扩展 API 均未变化；通过符号链接重复出现的 `AGENTS.md` 不再重复进入 QuickPI 的提示。
- **输入框按键跟随发送键设置**：手机上默认 Enter 换行、Ctrl/Cmd+Enter 发送；在该浏览器里把发送键选为 Enter 后，Enter 也会发送。`/` 或 `#` 菜单没有匹配项时把方向键交还光标，有序列表项插入或删除时自动重排编号。
- **`@` 支持显式路径补全**：`./`、`../`、`~/`、绝对路径和 Windows 路径在输入时列出所在目录，文件夹优先，名称按前缀、子串或顺序字母匹配，最多 200 条并显示 `200+`。
- **可编辑采样参数**：Settings › Models 可以用 JSON 编辑模型的 `samplingParams` 与 `samplingParamsByThinkingLevel`，并拒绝 pi 会丢弃的形状。新输入框按模型支持的范围显示思考等级；在输入框背后已启动的会话切换模型时保留所选等级。
- **阅读位置与列对齐**：加载更早的历史时保持当前阅读行不动；输入框和回到底部按钮会跟随消息区的滚动条槽宽度对齐。
- **`Q` 引用**：选中文本的浮层出现时按 `Q` 直接引用（输入框内或带修饰键时不触发）。
- **分叉可回到原会话**：Session info 显示「分叉自」并可点击打开原会话。
- **扩展面板**：关闭按钮发送 Esc；展开的 widget 不再在内容上方重复键名。

**修复**

- Markdown：引用块里的方括号展示公式可渲染，以 `---` 开头的回复保留正文（只有真正的 YAML 映射才算预览元数据），地图标记不再误判为 Windows 路径，SVG 代码块预览高度与 Mermaid 预览一致。标题、预览、提示、分支标签和缩略错误信息不会再把 emoji 截成半个。相对时间会向上取整（「1 天前」），单个冲突上传显示「1 file already exists」。
- 右侧停靠栏关闭窗格不会收起停靠栏：只有一个窗格时，关闭它的视图会直接移除窗格，不再留下一条「新窗格」小横条和看起来没变化的视图选择器。
- 运行中的工具卡片在结果确定前保持中性色；截断提示里的「压缩上下文」按钮可以再次压缩；思考文本、排队消息、会话行、搜索结果和提示条各自按 RTL 方向排版。
- 工作树只能在仓库或工作树根目录管理，子目录工作区无法扩大文件白名单；工作树目录后缀可通过 `PI_STAR_WORKTREE_BASE_SUFFIX` 配置。移除当前范围未配置的插件返回 404。
- 触屏终端粘贴：竖屏扩展按键增加两行高的 PASTE 键读取剪贴板；单指按压会把终端的隐藏输入框移到手指下，系统粘贴菜单即可使用；粘贴过的密码也不会留在输入框里。
- 技能开关只允许修改资源加载器为当前会话目录加载出的技能文件，因此从任意目录链接进来的技能都能开关；只读的技能文件会用当前语言提示不可写。
- 事件流断开重连后会补读错过的内容（错过的工具结果、助手消息以及流断开期间已经结束的运行）；在运行结束前发出的会话读取会重新读取，而不是显示运行尚未结束。
- 设置面板、调试面板和项目信任对话框只在打开时加载，首屏打开更快。

## [0.7.1] - 2026-12-14

### Added

- **Code mode on the QuickPI engine** — QuickPI registers its own `codemode` tool: the model writes JavaScript that runs in an embedded QuickJS VM (no Node, no pi), calls the session's active tools, and only the script's output reaches the model. It supports `tools.*`, `text()`, `image()`, `console.*`, `exit()`, `store()`/`load()` within a run, `ALL_TOOLS`, and pi's `// @options: {"max_output_tokens":…,"timeout_ms":…}` line, with the same `Script completed`/`Script failed` result the interface renders as a code-mode card. A loadout that names `codemode` (`defaultTools` `+codemode`) activates it like on the standard engine. Not there yet: `codemode.mode=only`, persisting `store()` between runs, and the `api()`/`searchTools()`/`describeTool()` discovery helpers.

### Changed

- **A QuickPI subagent that asks for Code mode still starts** — a profile's `codemode: on` used to refuse the run on this engine; it is ignored now and the child starts, with the tool only when its own tool list names `codemode`. A profile field an engine cannot honour should not fail the run. Profiles that load pi extensions are still refused, since running them without their extensions would change what they do.
- **The "default" work mode is now "pi native"** — the preset pins pi's own four built-in tools, not the ones Settings enables, so the name now says which set it is instead of reading as "the defaults you configured". The mode's behaviour is unchanged; only the menu label and its translations moved.
- **A sub-agent's card shows where its run stands** — a tool call still running shows a spinner on a neutral card instead of the finished green one, and a call waiting on a child (`Agent`, `get_subagent_result`) says "Waiting for sub-agent…"; once the child exists its card carries its state — Running, Completed, Failed — as a filled pill, with a stripe down the card's edge in the same colour; the state is taken from the Agents panel's live catalog, so a background `Agent` card turns from Running to Completed when the child does. The card is labelled with the run's description, and its transcript button is wider and named ("View session") instead of a bare 32px icon.
- **The Agents panel's transcript button wears a window glyph** — pi-star opens a sub-agent's transcript in a dialog over the chat, not in a side tab, so the panel no longer offers a side-panel icon; the Korean and Russian tooltips drop their "side panel" wording too.

### Fixed

- **A work mode keeps the session's own tools** — choosing Full, pi native or Read only handed pi an allowlist, which dropped every tool it did not name: the built-in subagent's `Agent` (so asking for a subagent did nothing even with the switch on), `codemode` and `tool_search`. A mode now replaces only the coding tools; the tools pi activates on registration stay active, and Chat only is the one selection with no tools. The selection is applied through the host extension once the session starts, so clearing it also comes back to the defaults in a running session.
- **A sub-agent pi-web created shows under its parent** — a session pi-web wrote stores `pi-web:subagent`, `-subagent-status`, `-subagent-result` and `-subagent-notification` entries, and only the renamed `pi-star:` spelling was read: those children listed as separate root sessions, the Agents panel stayed empty, and the parent's `Agent` call carried no link to the child. Both spellings are read now, the result's `pi-web-subagent` details kind opens its transcript, and a `pi-web:tool-selection` entry keeps the session's tool selection. The relation also reaches the interface with camelCase fields (`parentSessionId`) — it was serialized snake_case, so no subagent ever resolved to a family, which is why the Agents panel listed none even for pi-star's own children. Only pi-star's own spelling is written, and the cached session index is rebuilt once so an unchanged file is not served with the old relation or status.
- **Reasoning's Auto is only offered where it means something** — a started session records a concrete level, yet the menu still showed "Auto · use pi's default", and picking it only cleared a local override, so the level stayed. The row now belongs to a fresh composer, where it means "no pin, use pi's default at start" (a session already created behind that composer still gets the default, #1986). An existing session's menu lists the level its file recorded, so every option it shows applies.
- **A long changed-file list folds again** — a turn that changed more than 12 files shows "+N more" to reveal the rest; the same control now reads Collapse and folds the list back, instead of expanding with no way back.
- **A thinking block folds on a click** — once expanded, only its 14px bulb collapsed it, so clicking the reasoning text did nothing. A click anywhere on the card now folds it; a drag that selects text keeps it open, and a fold waits out a double-click so selecting a word does not lose the text first.
- **A flaky notarization** — `notarytool` can upload a DMG, then fail while polling Apple's status with a network timeout; the release job treated that as a bad signature and stopped. A submission is retried when the failure is transient, and a real rejection still fails the first time.

### 中文

**新增**

- **QuickPI 引擎支持 Code mode**：QuickPI 现在注册自己的 `codemode` 工具，模型写的 JavaScript 在一个内嵌的 QuickJS VM 里运行（不经过 Node、不经过 pi），调用会话当前启用的工具，只有脚本的输出回到模型。支持 `tools.*`、`text()`、`image()`、`console.*`、`exit()`、单次运行内的 `store()`/`load()`、`ALL_TOOLS`，以及 pi 的 `// @options: {"max_output_tokens":…,"timeout_ms":…}` 行；结果同样是界面认的「Script completed / Script failed」代码模式卡片。工具选择里写了 `codemode`（`defaultTools` 的 `+codemode`）就会像标准引擎一样启用。暂未支持：`codemode.mode=only`、跨运行的 `store()` 持久化，以及 `api()`/`searchTools()`/`describeTool()` 发现辅助。

**变更**

- **要求 Code mode 的 QuickPI 子代理仍会启动**：此前 profile 写 `codemode: on` 在这个引擎上会被直接拒绝启动；现在直接忽略，子代理照常启动，只有它自己的工具列表写了 `codemode` 才会带上这个工具——引擎做不到的 profile 字段不该让整次运行失败。要求加载 pi 扩展的 profile 仍会拒绝，因为不带扩展运行会改变它的行为。
- **工作模式的「默认」改名为「pi 原生」**：这个模式固定的是 pi 自带的 4 个内置工具，而不是设置里启用的那组，改名后就不会再和「自定义（由设置决定）」混着理解；模式本身的行为没有变，只改了菜单标签和它的各语言译名。
- **子代理卡片会显示它跑到哪一步**：仍在运行的调用带转圈图标、卡片不再用「已完成」的绿色，等待子代理的调用（`Agent`、`get_subagent_result`）写明「正在等待子代理…」；子代理存在后，卡片用填充色药丸显示状态——运行中、已完成、失败——卡片左缘还有同色竖条；状态取自 Agents 面板的实时目录，所以后台 `Agent` 卡片会在子代理结束时从「运行中」变成「已完成」。卡片用这次运行的描述作为标题，查看子会话的按钮也加宽并带上文字（「查看会话」），不再只是一个 32px 图标。
- **Agents 面板的会话按钮换成窗口图标**：pi-star 用一个覆盖在对话之上的对话框打开子代理会话，而不是侧边标签页，所以这里不再使用侧栏图标；韩语和俄语的提示也不再写「侧边面板」。

**修复**

- **工作模式不再关掉会话自带的工具**：选择「全部」「pi 原生」或「只读」时，此前会把这份清单当成 pi 的 `--tools` 白名单，清单之外的工具在注册阶段就被过滤——内置子代理的 `Agent`（开关开着也调不动）、`codemode` 和 `tool_search` 都在其中。现在工作模式只替换编码工具，pi 在注册时激活的工具保持可用，「仅聊天」才是唯一不带工具的选择；选择改为会话启动后经宿主扩展下发，所以运行中的会话清回默认也能立即生效。
- **pi-web 创建的子代理会回到父会话下面**：pi-web 写的会话里存的是 `pi-web:subagent`、`-subagent-status`、`-subagent-result` 和 `-subagent-notification` 条目，而此前只认改名后的 `pi-star:` 前缀，于是这些子会话被当成独立的根会话列在侧栏里，Agents 面板是空的，父会话里那次 `Agent` 调用的结果也没有指向子会话的链接。现在两种写法都会读取，结果的 `pi-web-subagent` details 也能打开子会话，`pi-web:tool-selection` 也能保住会话的工具选择；关系对象也改成以 camelCase 字段（`parentSessionId`）传给界面——此前序列化成 snake_case，导致任何子代理都归不到 family，这正是 Agents 面板连 pi-star 自己创建的子代理都不显示的原因。写入仍然只用 pi-star 自己的前缀；会话索引缓存会重建一次，未改动的文件也不会继续沿用旧的 relation 或状态。
- **推理级别的「自动」只在有意义的地方出现**：已开始的会话文件里记录的是具体级别，菜单却仍列出「自动 · 使用 pi 默认设置」，点了也只是清掉本地覆盖，级别保持原样。现在这一项只出现在还没开始的新会话里（含义是「先不 pin，启动时用 pi 默认值」；若会话已在输入框后面创建，则把默认值设置进去，#1986）；已有会话的菜单只列出文件里记录的级别，可见的选项点了都会生效。
- **较长的文件变更列表可以再次收起**：一轮改动超过 12 个文件时显示的「另有 N 个」用来展开其余文件；同一个控件现在会变成「收起」，可以把列表折回去，而不是只能展开不能收回。
- **思考块点击即可折叠**：展开后此前只有 14px 的灯泡图标能收起，点正文没有反应。现在点卡片任意位置都能折叠；拖选文字不会收起，折叠还会等过一个双击间隔，所以双击选词时正文不会先消失。
- **偶发的公证失败**：`notarytool` 可能已经上传了 DMG，却在轮询 Apple 状态时因网络超时失败，发布任务会把它当成签名有问题而中止。现在这类瞬时失败会重试，真正的拒绝仍旧第一次就失败。

## [0.7.0] - 2026-12-13

### Added

- **Per-turn file changes** — each finished answer lists the files that turn changed, including edits made by tools other than write/edit; selecting one opens its turn diff in the artifacts pane, with additions, deletions, renames and before/after images.
- **Bundled fodelta** — the desktop installers ship the directory-scoped checkpoint tool, so turn changes work without Git and without modifying the project's Git history or files.
- **Bundled `just`** — every installer carries the `just` the project-tasks menu and the `task` tool run justfile recipes with, next to fd, ripgrep and fodelta in `pi-runtime/bin`. A machine without `just` (macOS and Windows ship none) runs a repository's `justfile` tasks, and a distribution's older `just` cannot fail on a recipe the menu already listed.
- **`node` on the panel's PATH** — `pi-runtime/bin/node` (and `node.cmd`) forwards to the bundled Node, which lives one directory above and so was not reachable by name: a terminal panel on a machine without Node can now run it.
- **Korean and Russian interface** — the interface now speaks 한국어 and Русский as well: the language list offers both, the browser's own language picks one on first run, and a saved choice survives a reload. Their wording comes from Pi Web's translations where the two products share a string, and from this release where they do not.
- **Python in the desktop installers** — a CPython 3.13 (pip and venv included) ships inside every installer, so an MCP server or a skill that runs `python -m …` works on a machine that has no Python at all: the bundled one is on `PATH` for the agent's tools and reaches `PI_STAR_PYTHON` as an absolute path. Linux and macOS keep their own `python3` first on `PATH`; Windows puts the bundled one in front of the Store alias that would otherwise open the Store.
- **Deleting a finished sub-agent** — a settled row in the Agents panel has Delete, with the sidebar's confirmation; a run still in progress has none, since its session file is what the run writes. The chat showing it goes back to the parent and its transcript tab closes.
- **Stopping a sub-agent** — the model has `stop_subagent`, so it can end a queued or running child it started instead of waiting it out: the child stops the way its own Stop does, no completion report follows, and the session stays for `resume`.
- **Resuming a sub-agent** — `Agent` takes `resume`, continuing a settled child on its own session, profile, model and context with a new task. Two resumes of one child cannot both prompt it: the first claims it and the second is told it is already running.
- **Multi-commit diffs** — hold Shift in History to select a run of commits and read their combined change: the file list and every patch span from the oldest selected commit's parent to the newest selected commit, so a range that starts at the root shows the whole tree as added.

- **Run project tasks** — the terminal toolbar's Run button lists what the project already declares: `package.json` scripts (through the project's own package manager), Makefile targets, justfile recipes, `.vscode/tasks.json`, Cargo, Deno and Taskfile. It scans the checkout the project belongs to and three folders below it, each task running in its manifest's directory, so a workspace of several repositories and a repository of several packages both read correctly. There is no task file of Pi's own, and a search field, a recent list and a project picker keep the list short: the picker lists every checkout the scan found, so a folder that holds several repositories shows one project at a time (the pick also narrows the scan itself). The agent reads the same list as a `task` tool: it can start a task in the background, tail its output, stop it, and running it again restarts it; it takes the same project picker as a `project` argument.

### Changed

- **The agent's `task` tool is parked** — on the standard (pi) backend the agent no longer gets `task`, so a turn cannot start a project's commands by itself; the terminal's Run menu is untouched, and the client (`agent-extension/tasks.js`) stays with its tests, one registration away from returning. The built-in harness still registers its own.
- **One glyph for a changed file** — a modified, added, deleted, renamed or conflicted file now looks the same everywhere it is listed: the transcript's changed files, the file explorer's Git decorations, the Diff view's changes and history lists. The `M`/`A`/`D` letters are gone in favour of GitHub Desktop's rounded-square glyph (dot, plus, minus, arrow, exclamation) and one colour per kind, so a file reads as changed before the letters are decoded.
- **A panel keeps the bundled tools** — a login shell is free to reorder `PATH` and some distributions rebuild it outright, which would have taken `rg`, `fd`, `fodelta`, `just` and `pi` out of the terminal panel. The panel's bash now appends `pi-runtime/bin` only when the profile dropped it, so the user's own tools keep their order and the bundled ones stay reachable.
- **Bundled pi 1.9.1** — the agent runtime inside the desktop app moves to pi 1.9.1, with its newer model catalog and upstream fixes: Google AI Ultra plan models, more Bedrock and Baseten entries, and the retired OpenRouter/OpenCode rows gone. The session format, RPC surface and extension API this app uses are unchanged, and the prompt now names the model it is sent to in both engines.
- **A clearer end to a turn** — the files a turn changed now sit under a `Files changed` heading with their count and, when available, an `Artifacts` shortcut, so the output of a finished answer is easy to spot and reopen; the chips themselves behave as before.
- **One toolbar icon size** — the chat top bar's action and view icons now share one optical size and stroke, and the cache and context figures use standard Lucide-style marks instead of the small hand-drawn ones, so the left and right ends of the bar read as one row.
- **A shorter sidebar footer** — the Skills button is gone from the bottom of the sidebar; Skills keeps its own tab in Settings, beside Models, Agents, Plugins and MCP.
- **A sub-agent runs on its parent's model** — a child whose profile and call name no model now runs on the model and thinking level its parent is using, and a `provider/model:level` reference carries that level. Before, it fell back to the configured default, so a session switched to another model delegated to a different one.
- **A read-only session cannot delegate a write** — a session whose tools can only read refuses a sub-agent whose profile gives it `bash`, `powershell`, `edit` or `write`, so the restriction cannot be handed off; `explore` and `plan` still run, and so does any child of a session that may write.
- **Kept file tabs** — the three files shown most recently in the code view and the artifacts pane keep their viewer mounted while another tab is on screen, so going back is instant and a large file is not read again. Files that play (audio and video) are never kept, and a hidden viewer stops watching its file until it is shown again.
- **One bar height** — every bar in the window (the chat's top bar, the session sidebar's header, file tabs, the Git tabs and their diff tabs, the terminal's toolbar and the right panel's header) is now the same height, 36px on a desktop and 44px on a touch screen, and that height includes its separating line. Bars beside each other end on the same pixel, at any window size and in both touch layouts.
- **Fewer dividers** — a vertical line now marks where one block ends and the next begins instead of surrounding every button: the lines between neighbouring buttons in the top bar, in the session sidebar's header, in the right panel's header are gone, and so is the line under the file count above a list of changes.
- **Readable status colours** — errors, warnings and successes take one of three theme colours instead of a hard-coded red, amber or green, so a message, a mark or a diff count reads on every theme: light, dark, both contrast themes and zenburn. The old red fell under 3:1 on the light palettes.
- **The title is a dropdown, not an action** — the top bar reads `project › title ▾` and pressing it opens the session's own panel instead of spending a model call: the name can be typed, a generated title arrives as a suggestion that Apply stores, Undo puts the previous one back, and the system prompt and tool definitions the agent is sent sit below it in the same panel, where the separate Context button used to be. The title has no icon of its own (a value with a caret, and a tag once the bar gives up its labels), its slot is a constant width so a rename never moves the bar, and a long name ends in an ellipsis with the whole of it in the tooltip.

- **One rule for the bar's panels** — every panel that opens from the chat's top bar (the session, its stats, Agents, the branch tree, Debug) now lives in one stack: pressing another button replaces the panel instead of opening a second one over it, Esc or a press in the chat closes it, and closing gives the focus back to the button. They share one frame and hang from the bar's own lower edge with no gap and square corners: the same border, shadow, and always a header with the panel's name and a close button (a panel's own toolbar, such as Debug's verdict and Copy JSON, sits below it). Two widths, by content: their own (session 720, Agents and branches 420) or across the bar (stats and Debug). No panel draws a second, rounded frame inside the shell (Agents carried one from the old layer, and named itself twice), the branch tree is no longer the bar's full width, the session panel can no longer be covered by another, and none of the triggers draws a chevron any more — the accent line already says the panel is open.

### Fixed

- **A turn's diff opens on the diff** — the artifacts pane showed the whole file first and swapped to its changes a moment later, and the wait behind that swap was long: every checkpoint request parsed the session file from end to end, and a file's diff asked fodelta to walk the store twice (once for the change kind, once for the patch). The records are now read without materializing the transcript, the kind comes from the patch's own header, and a tab opened for a diff shows its loading state until the patch is there instead of the file it is a diff of.
- **Coming back to a session that is still answering** — leaving a running session and returning showed the turn's steps open and its answer gone, and the answer then arrived whole several seconds later. The streaming state lived in the chat view that the switch unmounts, so the chunks that followed had no message to attach to; the view now starts from the text the session had already written and the last chunks continue it, and a process fold the reader had closed stays closed.
- **A finished turn's changed files while a follow-up runs** — with a message queued behind the running one, the turn that had just ended showed only the files its `write`/`edit` calls named, and its real list appeared only once the follow-up finished too. The checkpoint the list reads from is committed after the turn settles, and the chat stopped re-reading for it as soon as the next run started; it now keeps re-reading for a few seconds past that, so the turn's files appear while the follow-up is still going.
- **The cache figure's mark** — the share of tokens the provider served from its cache no longer wears a rotate arrow, which read as "refresh" beside a number that measures reuse; it is a database now, the same 24-unit stroke as the context gauge next to it.
- **A diff row that opened nothing is gone** — a run of unchanged lines was drawn, and offered, even when the patch already showed everything the file had: a hunk that ends on a full run of context may or may not reach the end of the file, so the last row of a diff stayed an unfold arrow that printed no line. A row that hides nothing is no longer drawn, and one the widest patch cannot reach keeps its count and loses its arrow instead of pretending to open.
- **The version line reports what is running** — Settings reads pi-star's version and the pi it finds on disk from the server (`/api/health`) instead of the constants injected when the bundle or dev server was built, so a dev server started before a release, or a runtime restaged under a running binary, no longer shows the numbers it booted with.
- **Settings opens on General** — the sidebar's Settings button now opens the General section instead of whichever section was looked at last; Models and a shortcut such as `/mcp` still open their own section.
- **Translated queued-message badges** — a queued message's badge now reads Steer or Follow-up in the interface's language instead of always showing the internal English word.
- **Image notes stay out of the transcript** — the generated lines that tell the model how a resized or converted image maps to its original (`[Image: original …]`) no longer show under the user's message, and editing or copying the message leaves them out; the image itself is shown instead, while the model still receives the notes.
- **One tab per file on Windows** — a file opened from the changed-files list and from the tree no longer becomes two tabs written with different separators, and a rename or move in the tree now carries both.
- **The TUI's cursor marker** — an extension widget's text no longer shows the marker pi's terminal uses for the cursor cell.
- **A queued sub-agent's state** — the Agents panel and a sub-agent's report now say "Queued" instead of showing the message's internal key, and the trace rail's tooltip says how many events a slot holds.
- **An HTML preview loads the file's own assets** — scripts, stylesheets, images and fonts in a previewed HTML file now resolve against that file's directory instead of the app's address, so relative and `/`-absolute URLs reach the project and a module script loads inside the preview's sandbox. A built site previews the way it opens locally; a page that still needs its dev server to transform JSX or TypeScript needs that server, as it would in a browser.
- **Toolbar text gives way in order** — when the chat column narrows, the action labels on the left — title, context, Agents and the branch switcher — collapse to their icons before the centre Chat/Code/Git/terminal switch loses its labels, so the switch keeps its words while the bar still has room for them. Only the labels go: the Agents count badge stays. The decision follows the toolbar's own measured width, so an open dock or file panel narrows it correctly even in a wide window, and the compact buttons now line up with the icon buttons on the right.
- **The file viewer's diff is the diff view's** — the Changes tab of a file, in the artifacts pane and in the code view, now draws the same rows as the Git panel: two number columns with the `-`/`+` sign in a tinted gutter, `@@` headers and the runs of unchanged lines as banner rows, arrows that open such a run a step at a time, and Expand All beside the Diff Options. A press fills the lines from the widest patch the server cuts instead of re-cutting the hunk, and Split, Hide whitespace and the wrap choice are the ones the two panes already share.

### 中文

**新增**

- **运行项目任务**：终端工具栏的「运行」按钮列出项目**已经声明过**的命令——`package.json` 的 scripts（走项目自己的包管理器）、Makefile 目标、justfile 配方、`.vscode/tasks.json`、Cargo、Deno 和 Taskfile。扫描范围是项目所在的 checkout 以及向下三层目录，每条任务都在它自己的清单目录里执行，所以「一个工作区里多个仓库」和「一个仓库里多个包」都能正确读出来。不再新增任务文件；搜索框、最近运行和项目选择负责把列表收窄：选择器列出扫描到的每个仓库，所以「一个目录里多个仓库」可以一次只看一个项目（这个选择同时会收窄扫描本身）。Agent 读的是同一份列表（`task` 工具）：可以后台启动、读取输出、停止，再次启动就是重启；它也接受同一个项目选择（`project` 参数）。
- **每轮对话的文件变更**：每条完成的回答下方列出这一轮改动的文件，包括 write/edit 之外的工具所做的修改；点击后在 artifacts 面板查看该轮 diff，支持新增、删除、重命名和图片前后对比。
- **内置 fodelta**：桌面安装包带上目录级 checkpoint 工具，不依赖 Git，也不会修改项目的 Git 历史或文件。
- **桌面安装包内置 Python**：每个安装包里都带一份 CPython 3.13（含 pip 与 venv），所以在完全没有 Python 的机器上，`python -m …` 形式的 MCP 服务器或 skill 也能用：它出现在 agent 工具的 `PATH` 上，绝对路径也可从 `PI_STAR_PYTHON` 取。Linux 与 macOS 上机器自带的 `python3` 仍排在前面；Windows 上内置的排在应用商店别名之前，否则会弹出商店。
- **删除已结束的子代理**：Agents 面板里已结束的子代理行有「删除」，沿用侧栏的确认；仍在运行的行没有，因为运行的正是那个会话文件。正在查看它的对话会退回父会话，它的记录标签也会关掉。
- **停止子代理**：模型多了 `stop_subagent`，可以结束自己启动的排队中或运行中的子代理，而不必干等：子代理按它自己的「停止」结束，之后不会再补一条完成报告，会话保留以便 `resume` 继续。
- **继续子代理**：`Agent` 新增 `resume`，在已结束的子代理自己的会话、profile、模型和上下文上继续一个新任务。同一个子代理被并行 resume 两次时只有一次生效，另一次会被告知它已在运行。
- **多个提交的合并 diff**：在历史记录里按住 Shift 可以选择一段连续的提交，把它们作为一个整体查看：文件列表和每个补丁都从最旧所选提交的父提交一直到最新所选提交；如果这段从根提交开始，则整棵树都按新增显示。
- **韩语与俄语界面**：界面现在也支持 한국어 和 Русский：语言列表里可以选，首次运行会跟随浏览器语言，已保存的选择在重新加载后保留。两个产品共有的文案沿用 Pi Web 的翻译，其余为本次新增。

**变更**

- **内置 pi 1.9.1**：桌面版内置的 agent 运行时升级到 pi 1.9.1，带来更新的模型目录与上游修复：新增 Google AI Ultra 套餐模型、更多 Bedrock 与 Baseten 条目，已下线的 OpenRouter/OpenCode 条目移除。本应用用到的会话格式、RPC 接口与扩展 API 均未变动；两个引擎的提示现在都会点名所用的模型。
- **更明显的本轮产出**：每轮改动的文件现在放在「改动的文件」标题和数量下面，并带有「产出物」快捷入口，回答结束后更容易看到并打开；文件按钮本身的行为不变。
- **工具栏图标统一尺寸**：聊天顶栏的动作与视图图标现在共用同一视觉尺寸和线宽，缓存与上下文数字也改用标准 Lucide 风格的图标，不再用偏小、偏细的自绘图标；顶栏左右两端因此读起来是一整行。
- **更短的侧栏底部**：侧栏底部去掉了「技能」按钮；「技能」仍在设置里的分区标签中，与「模型」「子代理」「插件」「MCP」并列。
- **子代理跑在父会话的模型上**：profile 和调用都没指定模型时，子代理现在用父会话当前的模型和思考等级，`provider/model:level` 这种写法会把等级一起带上。此前它会退回配置里的默认模型，于是切到别的模型的会话会派给另一个模型。
- **只读会话不能派出写操作**：只能读的会话（工具只有读的）会拒绝工具能写的子代理，限制不会被转交出去；`explore`、`plan` 依然可用，能写的会话派任何子代理也照旧。
- **保留文件标签**：代码视图和文件面板里最近显示的三个文件，切走后视图仍然挂在后台，切回来是瞬间的，大文件不会重读一遍。音频、视频这类会播放的文件不保留；被隐藏的标签也不再监听文件变化，直到它重新显示。
- **统一 bar 高度**：窗口里的每一根 bar（对话顶栏、侧栏头部、文件标签、Git 标签和 diff 标签、终端工具栏、右侧面板头部）现在是同一个高度，桌面 36px、触屏 44px，且这个高度包含它自己的分隔线。并排的 bar 在任何窗口尺寸、两种触控布局下都收在同一像素上。
- **更少的竖线**：竖线只标出一个区块的结束和下一个区块的开始，不再围着每个按钮画：顶栏、侧栏头部、右侧面板头部里相邻按钮之间的线，以及变更列表上方文件计数下的横线，都已去掉。
- **状态色可读**：错误、警告、成功统一取三套主题色，不再写死红/橙/绿，因此在每一套主题（浅色、深色、两套高对比、zenburn）上都能读清；原来的红在浅色主题上不到 3:1。
- **标题是下拉，不是动作**：顶栏读作「项目 › 标题 ▾」，按下打开的是这个会话自己的面板，而不是直接花一次模型请求：名字可以手输，生成的标题先作为建议出现、按「使用」才写入，按「撤销」回到上一个；agent 实际收到的系统提示词与工具定义就在同一个面板下方，原来那个单独的「上下文」按钮因此去掉了。标题不再配图标（值是标题、加一个插入符，标签收起后换成标签图标），槽位固定宽度，改名不会让顶栏回流，名字太长时以省略号收尾、全文在 tooltip 和面板里。

- **顶栏面板统一成一套规则**：从顶栏打开的每个面板（会话、会话信息、Agents、分支树、Debug）现在共用一个栈——按另一个按钮是**替换**而不是叠一个上去，Esc 或点聊天区会关掉它，关闭后焦点回到按下的按钮。它们共用一套外框，都紧贴 bar 的下沿（没有缝隙、下缘是直角）：同样的边框、阴影，并且一律有标题栏（面板名 + 关闭按钮）；面板自己的工具行（如 Debug 的「正常 / 复制 JSON」）排在标题栏下面而不是取代它。宽度按内容分两种：自己的宽度（会话 720、Agents 与分支 420）或横跨整条 bar（会话信息与 Debug）。面板不会再在外框里套第二层带圆角的内框（Agents 面板带着旧层的边框，而且把自己画了两遍），分支树不再占满整条 bar，会话面板也不会再被别的面板盖住；触发按钮也不再画下拉箭头——顶部的强调线已经说明面板是开着的。

**修复**

- **版本行显示实际运行的版本**：设置页改为从服务端（`/api/health`）读取 pi-star 的版本和它实际在磁盘上找到的 pi，不再用打包或 dev server 启动时注入的常量，因此比发布更早启动的 dev server、或在运行中重新 staging 的 runtime，都不会再显示启动时的旧数字。
- **设置打开时进入「常规」**：侧栏的「设置」按钮现在固定打开「常规」，不再回到上次看过的分区；「模型」和 `/mcp` 之类的快捷入口仍打开各自的分区。
- **排队消息的标签已翻译**：排队消息前的标签现在按界面语言显示「引导」或「后续消息」，不再固定显示英文。
- **图片提示不再出现在对话里**：模型用来把缩放或转换后的图片对回原图的提示（`[Image: original …]`）不再显示在用户消息下面，编辑或复制消息时也不会带上；图片本身照常显示，模型仍会收到这些提示。
- **Windows 上一个文件一个标签**：从变更列表和从文件树打开同一个文件，不会因为分隔符不同变成两个标签；在树里重命名或移动后，两个都能跟上。
- **终端的游标标记**：扩展 widget 的文字里不再出现 pi 终端用来表示光标所在格的那个标记。
- **排队中的子代理状态**：Agents 面板和子代理报告现在显示「排队中」，不再露出文案的内部 key；轨迹侧边栏的提示会说明一个格子包含多少事件。
- **HTML 预览加载文件自己的资源**：预览 HTML 里的脚本、样式、图片和字体改为相对文件所在目录解析，而不是应用自己的地址，相对路径和 `/` 开头的绝对路径都能取到工程里的文件，模块脚本也能在预览的沙箱源里加载。构建好的站点预览效果与本地打开一致；仍要靠 dev server 转换 JSX/TypeScript 的页面，还是需要那个 dev server，浏览器里也一样。
- **工具栏文字按优先级让位**：聊天栏变窄时，左侧的操作按钮——标题、上下文、Agents 和分支切换——先收成图标，之后中间的 Chat/Code/Git/终端 切换才去掉文字，因此在还有空间时切换仍保留文字。只收文字：Agents 的数字徽标仍保留。判断依据是工具栏自身测得的宽度，所以窗口很宽但打开了侧栏或文件面板时也能正确收窄；收起后的按钮与右侧的图标按钮对齐。
- **文件查看器的 diff 与 diff 视图是同一套**：文件（artifacts 面板与代码视图）的「变更」页现在画的是和 Git 面板一样的行：两列行号，`-`/`+` 落在带底色的行号槽里，`@@` 与未改动的行是横幅行，箭头可以逐段展开一段未改动的行，Diff Options 旁边还有「全部展开」。按下时那些行用服务端能切出的最宽上下文补齐，而不是重新切分 hunk；并排视图、隐藏空白与换行也都是两个面板共用的那套选择。

## [0.6.0] - 2026-12-11

### Added

- **Expand all** — a button in the diff toolbar opens every unchanged run of the file at once and folds them back again, so a small change in a long file reads whole in one press.
- **Diff tabs** — the file a diff shows is now a tab in the diff's own header row, where its path used to be, and the files opened in Changes and History line up beside it: one file open still reads as its path and line totals did, and several shorten to their file names with the totals of the one on screen. Each tab keeps the runs it had opened and the line it was scrolled to, so going back to a file finds it as it was left. A single click opens a file in a slanted preview tab that the next single click takes the place of; a double click keeps it, and only then do two files stay open side by side. A tab closes with its × or a middle click, and the one beside it takes over.

### Changed

- **Bundled pi 1.8.0** — the agent runtime inside the desktop app moves to pi 1.8.0, so its newest model catalog and upstream fixes are in place without a separate install.

### Fixed

- **Reasoning levels** — a refreshed model catalog no longer hides what a model offers: when its published entry leaves out pi's own level map and compatibility flags, the bundled catalog's copies are kept, so OpenCode Go's DeepSeek V4.1 Flash offers low/high/max as it does in pi instead of the plain off…high ladder, and its requests keep DeepSeek's thinking format.
- **Changes pane** — the pane no longer reloads whenever the window merely regains focus, as it does when a screenshot tool or an overlay comes and goes; it refreshes when the tab is actually brought back to the front, and a refresh keeps the unchanged runs that were open, re-reading them from the file as it is now.
- **Manual compaction** — clicking Compact no longer reports a stream-timeout error while the compaction is still running and then shows that it succeeded; the compaction's own completion is now the only verdict.
- **Split diff gutter** — a wrapped line no longer cuts the number column into one-line bands, and the number and the `-`/`+` sign are one gutter column with one wash and one edge, the sign in text colour, instead of the sign sitting among the code.
- **Diff rows** — drawn as GitHub Desktop draws them: a changed line wears its full-width red or green band, the unchanged lines around it carry a faint wash so the diff reads as a block of code with its changes picked out, and the half of a row a side lacks stays solid gray.
- **Diff banners** — `@@` headers and the unchanged runs a diff leaves out are light blue banner rows, clear of both the code and the change bands: a lighter band under the header and a shade more blue in the gutter cell that carries the arrows, on the code's own divider. Every run is offered from the headers either side of it, its arrows in that cell at the height of a line, drawn with GitHub Desktop's own `foldUp`, `foldDown` and `fold` octicons: the file's head is one row with one arrow up, its tail one row with one arrow down, a run of twenty lines or fewer one row with a single two-way arrow that opens it whole, and a longer run two rows, a step down from the header above and a step up from the one below. The arrow lights up in the accent colour under the pointer, with its direction and count on the tooltip. The "N lines unchanged" text is gone. A press opens the lines next to its arrow — the twenty just above the header it belongs to, or the twenty just below the hunk above — not the far end of the run. They read as part of the hunk they belong to, as a wider `-U<n>` would have written them: under the header for a step up, at the end of the hunk above for a step down, with the header's own numbers grown to match, so nothing lands on the far side of the arrow that opened it. A run is filled in from a wider diff of the same file, so nothing is re-cut; a header that still hides a run keeps its arrow rather than being dropped, and one whose lines now run on is dropped. Both arrows of a header work on the run above it — the downward one taking the lines next to the hunk above, the upward one the lines next to the header — as GitHub Desktop's `Both` does, so a long run is opened from either end. Only a header with a long run of its own above carries the second arrow, so opening a short run in one press leaves nothing behind to press.

### 中文

**新增**

- **全部展开**：diff 工具栏上多了一个按钮，一次展开文件里所有未改动行、再点一次收回，长文件里的小改动可以一键看全。
- **Diff 标签页**：diff 里显示的文件现在就是它自己那一行标题里的一个标签，占的正是原来文件路径的位置，变更和历史里打开的文件并排在旁边：只开一个时还是原来的路径和增删行数，开了几个就缩成文件名、右边显示当前那个的增删行数。每个标签记住自己展开了哪些未改动行、滚动到哪一行，切回去还是原样。单击打开的是斜体的预览标签，下一次单击会把它顶掉；双击才会保留，两个文件才并排开着。标签可以用 × 或鼠标中键关掉，旁边的那个接过来。

**变更**

- **内置 pi 1.8.0**：桌面版内置的 agent 运行时升级到 pi 1.8.0，最新的模型目录和上游修复随之生效，无需另装。

**修复**

- **推理级别**：刷新过的模型目录不再丢掉模型真正支持的级别——目录条目没带 pi 自己的级别映射和兼容标志时，改用内置目录里的那份，OpenCode Go 的 DeepSeek V4.1 Flash 因此和 pi 一样只提供低/高/最高，请求也保留 DeepSeek 的思考格式。
- **变更面板**：窗口只是重新获得焦点时（截屏工具、系统浮层来了又走）不再重新加载整个面板，只有真的切回这个标签页才刷新；刷新时也会保留已经展开的未改动行，并按文件当前的样子重新读取。
- **手动压缩**：点击“压缩”后不会再先弹出事件流超时错误、几秒后又显示压缩成功；现在只以压缩本身的结果为准。
- **并排 diff 行号栏**：折行不再把行号栏切成一行高的窄条；行号和 `-`/`+` 号合成一列 gutter（同一底色、同一右边界），记号用正文色，不再夹在代码中间。
- **Diff 行样式**：按 GitHub Desktop 的画法——变更行整栏铺满红/绿底色，未变更行加一层淡底色，diff 看起来是一整块代码、改动被挑出来，某一侧缺失的半行保持实心灰。
- **Diff 横幅**：`@@` 头和被省略的未改动行都是浅蓝色横幅行，和代码、和红/绿色带都区分得开：`@@` 文字下方是一条更浅的蓝带，承载箭头的 gutter 单元格是更深一点的蓝，右边界与代码行的分隔线对齐。每段未改动行都由它上下两个 `@@` 头来展开，箭头画在 `@@` 那一行的 gutter 格里、每个方向一行，用的就是 GitHub Desktop 自己的 `foldUp`、`foldDown`、`fold` 三个 octicon：文件头一行、只有一个上箭头，文件尾一行、只有一个下箭头，20 行及以内的段一行、一个上下双向箭头点开即全部展开，更长的段两行——从上面那个 `@@` 头往下展开一段、从下面那个往上展开一段。鼠标移上去箭头会变成强调色、并提示展开方向和行数。不再显示“N 行未改动”文字。点一下展开的是箭头旁边的那几行——从 `@@` 头往上数、或从上一段改动往下数——不是那一段的头几行。它们按更宽 `-U<n>` 会写成的样子归到所属的 hunk 里：往上展开时排在 `@@` 头下面，往下展开时接在上一段改动的末尾，`@@` 头的行号数字也跟着变大，所以展开出来的内容永远落在按下那个箭头的那一侧。内容从同一文件的更宽 diff 原位补入、不重新切分；还有未改动行没展开的 `@@` 头保留箭头，已经连续的才会去掉。一个 `@@` 头的两个箭头都作用于**它上方**那段：下箭头取紧挨着上一段改动的那几行，上箭头取紧挨着这个头的那几行（就是 GitHub Desktop 的 `Both`），所以长段可以从两头往里开。只有上方那段本身够长、需要一段段展开的头才会带第二个箭头，一次点开的短段开完就什么都不剩。

## [0.5.0] - 2026-12-08

### Added

- **In-place file editing** — edit one existing text file (up to 4 MB) in the viewer with
  CodeMirror: line numbers, syntax highlighting, search and undo. Files outside the project open
  after a confirmation; symlinks and `.git` stay refused, mixed line endings are saved as the
  file's majority ending, and a save stays in the editor. A running agent is flagged rather than
  paused, and a file changed on disk is a 409 with Reload / Copy text.
- **Diff options** — the file viewer and Git history share a remembered Unified/Split choice and a
  "hide whitespace changes" switch; the layout no longer changes with the panel's width.
- **Settings for the agent** — global switches for the built-in tools (read, grep, find, ls, edit,
  write, bash) and a global HTTP, HTTPS or SOCKS5 proxy; new sessions use both in either engine.
- **Session management** — archive every live session in a project with Undo, see context and
  cache gauges beside the composer, open work-mode and per-model reasoning menus, and reveal the
  login password on the sign-in page.
- **Clearer project context** — the project and checkout move to the top bar, a searchable
  repository picker sits above Changes/History, and Git sidebars remember their width per project.

### Changed

- **Composer** — a long prompt grows to 30% of the viewport; Compact stays visible while an agent
  runs; the work mode can change mid-run; and the menus explain what each setting does and when it
  applies.
- **Reading** — Persian and Arabic replies take their own direction; tool cards show the home
  folder as `~`; and the collapsed usage keeps cache, cost and context while input/output tokens
  move to its tooltip and the session panel.
- **Every view names its project** — Trace, Files, Diff and Terminal share the top-bar project
  chip, while the Files tree is simply "Files".

### Fixed

- **Model menus** — reasoning levels list only what the selected model supports, and replies use
  the catalog's display name.
- **Links and uploads** — `#L42`, `#L10-L20` and `app.ts:42` open in the app; one upload can no
  longer overwrite `a.txt` with `A.txt`; and a typed folder path is not replaced by a late list.
- **Settings and files** — `mcp.json` with a BOM loads; quoted session titles no longer break the
  next `#` reference; and the Linux "Show in file manager" action selects the entry through the
  running file manager.
- **Touch and Git layout** — tablet sidebars use finger-sized rows, and Git list widths survive a
  narrow window.

### 中文

**新增**

- **文件就地编辑**：在文件查看器中直接编辑单个已有文本文件（上限 4 MB），使用 CodeMirror 的行号、语法高亮、搜索和撤销。工程外文件确认后可编辑；符号链接和 `.git` 仍拒绝，换行混用会统一保存为原文件的多数换行，保存后留在编辑器。有 Agent 运行时只提示、不暂停；磁盘上已变化的文件返回 409，提供重新载入或复制文本。
- **变更选项**：文件查看器与 Git 历史共用会记住的单栏/并排选择和“隐藏空白改动”开关，不再随面板宽度自动切换。
- **Agent 设置**：内置工具（read、grep、find、ls、edit、write、bash）的全局开关，以及 HTTP、HTTPS 或 SOCKS5 全局代理；两套引擎的新会话都会使用。
- **会话管理**：一次归档项目内所有活跃会话并支持撤销；输入框旁显示上下文与缓存读数；工作模式和按模型的推理级别菜单；登录页可显示密码。
- **更清楚的项目信息**：项目与检出移到顶栏；变更/历史上方增加可搜索的仓库选择；Git 侧栏按项目记住宽度。

**变更**

- **输入框**：长提示最多长到视口的 30%；Agent 运行时“压缩”不再消失；工作模式可在运行中修改；菜单会说明每项设置的作用和生效时间。
- **阅读体验**：波斯语、阿拉伯语按自身方向排版；工具卡把 home 目录显示为 `~`；收起的用量保留缓存、费用和上下文，输入/输出 token 放入悬停提示和会话面板。
- **每个视图都显示项目**：轨迹、文件、变更、终端共用顶栏的项目块，文件树标题简化为“文件”。

**修复**

- **模型菜单**：推理级别只列出当前模型支持的档位，回复使用模型目录中的显示名。
- **链接与上传**：`#L42`、`#L10-L20`、`app.ts:42` 可在应用内打开；同一次上传不会再用 `A.txt` 覆盖 `a.txt`；输入的目录路径不再被晚到的列表结果覆盖。
- **设置与文件**：带 BOM 的 `mcp.json` 能正常读取；引用会话标题里的反引号不再破坏下一个 `#` 引用；Linux“在文件管理器中显示”会通过正在运行的文件管理器选中条目。
- **触屏与 Git 布局**：平板侧栏使用适合手指的行高；Git 列表宽度在窄窗口中不会丢失。

## [0.4.1] - 2026-12-05

### Fixed

- **Windows CI and releases** — the Windows jobs now pass their path, Git and
  shell tests, and the release pipeline can stage and smoke-test the bundled
  `pi` launcher, so a Windows build no longer stops before publishing.
- **Windows paths** — file, project and Git results no longer depend on short,
  long or extended-length spellings; renames and untracked diffs list
  consistently.
- **Rust backend `bash`** — the QuickPI engine runs the `bash` command through
  the same detected shell as the bash tool, so it works on Windows instead of
  failing with a missing path.

### 中文

**新增**

- **全部展开**：diff 工具栏上多了一个按钮，一次展开文件里所有未改动行、再点一次收回，长文件里的小改动可以一键看全。

**修复**

- **Windows CI 与发布**：Windows 任务现在能通过路径、Git 和 shell 测试，发布流水线也能在 Windows 上准备并冒烟测试内置 `pi` 启动器，不再在发布前中断。
- **Windows 路径**：文件、项目和 Git 结果不再受短路径、长路径或扩展长度写法影响，改名与未跟踪文件的 diff 能稳定列出。
- **Rust 引擎的 `bash` 命令**：QuickPI 引擎改用与 bash 工具相同的 shell 探测，Windows 上不再因找不到路径而失败。

## [0.4.0] - 2026-12-05

### Added

- **Bundled model catalog** — a fresh install can list a provider's models as soon as it has a
  key, without a catalog download. A provider can refresh its own list from its `/models`, with
  the bundled catalog and `models.json` as fallbacks.
- **Bundled pi, Node, fd and ripgrep** — installers now ship the runtime's `pi` and Node plus
  `fd` and `rg`, so `pi`, `grep` and `find` work in the built-in terminal offline, with no
  first-use download or separate install.

### Changed

- **Windows terminal panel** — the panel now starts `cmd` with Git's tools on `PATH`: the prompt
  appears immediately, `git`, `bash`, `ls`, `grep`, `rg`, `fd` and `pi` are available, and
  `PI_STAR_TERMINAL_SHELL` selects another shell.

### Fixed

- **Chat scroll across views** — switching to Trace and opening a row no longer moves the
  conversation's reading position.
- **One Git sidebar** — Changes and History share one resizable sidebar, so the tabs and the list
  move together and the width survives switching tabs.
- **Shared pi config** — pi-star and the pi CLI can write the same config file at the same time
  without overwriting each other.
- **Provider authentication** — API keys are read per request and key templates resolve in the
  Rust engine, so reconnects and provider switches use the current credentials.
- **Model refresh** — a connected provider's models appear immediately, catalog downloads no
  longer time out on slow links, and a failed refresh explains what went wrong.
- **Windows paths and sessions** — Windows path spellings no longer leak into names or the UI,
  and sessions are found under the folder name pi writes.
- **Build and CI** — the UI declares and resolves its own build-time packages, POSIX-only tests
  stay off Windows, and a failed Windows check now fails the release instead of being hidden.
- **Agent event stream** — a session that cannot open its stream now reports why instead of
  failing silently.
- **Terminal output** — ANSI codes in tool output are stripped instead of shown as text.

### 中文

**新增**

- **内置模型目录**：新安装只要填好 key 就能直接看到并使用该提供商的模型，无需先下载目录；提供商也可以从自己的 `/models` 刷新列表，内置目录与 `models.json` 作为兜底。
- **内置 pi、Node、fd 与 ripgrep**：安装包自带运行时 `pi` 与 Node，以及 `fd`、`rg`，内建终端离线也能直接使用 `pi`、`grep`、`find`，无需首次下载或单独安装。

**变更**

- **Windows 终端面板**：默认启动 `cmd` 并把 Git 工具加入 `PATH`，提示符立即出现，`git`、`bash`、`ls`、`grep`、`rg`、`fd`、`pi` 均可直接使用；可用 `PI_STAR_TERMINAL_SHELL` 指定其他 shell。

**修复**

- **跨视图的对话滚动**：切到轨迹并打开一行后再回来，对话的阅读位置不再改变。
- **统一的 Git 侧边栏**：变更与历史共用一个可拖动侧边栏，标签与列表一起移动，切换页签也不丢宽度。
- **共享的 pi 配置**：pi-star 与 pi CLI 同时写同一份配置文件不会再互相覆盖。
- **提供商认证**：API key 按请求读取，key 模板在 Rust 引擎中解析，重连或切换提供商后使用当前凭证。
- **模型刷新**：连接提供商后模型立即可用，慢网络下目录下载不再超时，刷新失败时会说明原因。
- **Windows 路径与会话**：Windows 路径写法不再泄漏到名称或界面，会话按 pi 写入的目录名查找。
- **构建与 CI**：UI 自行声明并解析构建期依赖，POSIX 专用测试不再在 Windows 编译，Windows 检查失败会让发布明确失败而不是被隐藏。
- **Agent 事件流**：会话无法打开事件流时会说明原因，不再静默失败。
- **终端输出**：工具输出中的 ANSI 控制码会被清除，不再显示成 `[33m` 之类的文本。

## [0.3.0] - 2026-12-02

### Added

- **历史提交的图片对比 / Image diffs in history**：历史标签中的二进制图片不再只显示“无法显示文本变更”，
  而是像 GitHub Desktop 一样并排显示父提交与本次提交的图片，标注 Deleted / Added、像素尺寸、
  文件大小，并在下方汇总体积差异；文件列表和 diff 标题同时以绿色/红色显示增删行数。
  English: Binary images in the History tab no longer stop at "no text diff"; the parent and commit
  versions appear side by side with Deleted / Added labels, pixel dimensions, byte sizes and a size
  delta, and file lists and diff headers show green/red line stats.

### Fixed

- **变更列表的改名显示 / Renames in the changes list**：文件列表和 diff 标题改为显示 `旧路径 → 新路径`，
  不再把改名渲染成 `/dev/null → 新路径`；按旧路径读取改名前的版本，图片与 SVG 预览也能拿到旧文件。
  English: The changes list and diff header now read `old → new` instead of rendering a rename as
  `/dev/null → new`; the old path is used when reading the previous version, so image and SVG
  previews keep working for renamed files.

- **可拖动的 Git 分栏 / Resizable Git panes**：变更文件列表、历史提交列表和提交内的文件列表都能像
  GitHub Desktop 一样拖动分隔条调整宽度，宽度按面板分别记忆。
  English: The changed-files rail, the history commit list and a commit's file list can be resized
  by dragging their separators, as in GitHub Desktop; each pane remembers its own width.

- **技能发现与 pi 对齐（pi-star 修复）/ Skill discovery aligned with pi (fixed in pi-star)**：
  pi-star 之前无法解析 pi 写入 `settings.json` 的 `git:github.com/owner/repo` 简写，导致通过 git
  安装的包（例如 superpowers）里的技能全部消失；现在按 pi 的规则解析该简写（以及 `ssh://`、
  `git://` 与 `@ref`），安装、更新与资源解析共用同一个解析器。技能收集也按 pi 的
  `collectSkillEntries` 实现：`.pi` 根目录的散装 `.md` 算技能、`.agents` 根目录只认子目录里的
  `.md`，并遵守根目录以下的 `.gitignore` / `.ignore` / `.fdignore`。这是 pi-star 侧的修复，
  上游 pi 本身行为正确。
  English: pi-star could not parse the `git:github.com/owner/repo` shorthand pi writes into
  `settings.json`, so every skill inside a git-installed package (superpowers, for example)
  disappeared; the shorthand (plus `ssh://`, `git://` and `@ref`) now parses the way pi does, and
  install, update and resource resolution share one parser. Skill collection now follows pi's
  `collectSkillEntries`: loose `.md` files in a `.pi` root are skills, `.agents` roots only take
  markdown nested in subdirectories, and `.gitignore` / `.ignore` / `.fdignore` below the root are
  honoured. This is a pi-star-side fix; upstream pi already behaves correctly.

- **作用域与路径修正（pi-star 修复）/ Scope and path fixes (fixed in pi-star)**：
  用户自己的 `~/.agents/skills` 不再被祖先扫描当成项目技能，保持「全局」作用域，也不再受项目
  信任门控；包内技能的路径不再出现 `/./`（`./skills` 这类 manifest 条目），与 pi 报告的路径一致。
  English: The user's own `~/.agents/skills` is no longer picked up by the ancestor walk as a
  project skill, so it stays global and is not gated by project trust, and package skill paths no
  longer contain `/./` for manifest entries like `./skills`, matching the paths pi reports.

## [0.2.0] - 2026-11-30

### Added

- **更完整的 Git 变更视图 / A richer Git changes view**：未跟踪目录逐文件列出（有界），过大的未跟踪
  列表自动折叠为可展开目录，并在目录内继续分页；点击文件才请求 diff，diff 按当前分组取
  HEAD / index / 工作区版本，不再每次全仓库扫描。列表显示完整仓库相对路径和 GitHub Desktop
  风格状态图标；二进制图片显示修改前/后预览，SVG 同时提供渲染与源码 diff（两者 / 代码 / 预览）。
  主视图切换标签在 WebKit 工具栏空间不足时自动进入图标模式，不再发生文字重叠。
  English: Untracked directories are listed per file (bounded); oversized lists collapse into
  expandable directories with pagination; a file's diff is fetched only when selected and scoped
  to HEAD / index / worktree for its group. Rows show repo-relative paths and GitHub Desktop-style
  status icons; binary images get before/after previews, and SVG shows rendering plus source diff
  (Both / Code / Preview). The main view tabs switch to icons when WebKit toolbar space runs out,
  instead of overlapping labels.

- **工作区项目上下文 / Workspace project context**：聊天控制栏、Trace、Git、终端和右侧停靠面板共享
  一行项目 / 工作树 / 分支信息；菜单可复制路径、在侧栏定位项目、切换工作树，窗口标题也显示当前
  工作树。
  English: A shared project context row now appears above chat, in Trace, Git and Terminal toolbars
  and as the right dock header, showing project, linked worktree and branch; its menu copies the
  path, locates the project in the sidebar and switches worktrees, and the window title names the
  checkout.

### Changed

- **重试策略与 pi 对齐 / Retry policy aligned with pi**：解析 `retry.*` 设置（默认 3 次 agent 重试、
  可配置 provider 重试预算与最大延迟），QuickPI 与 Node 引擎行为一致。
  English: Retry policy now follows pi's `retry.*` settings (3 agent retries by default,
  configurable provider retry budget and max delay), so QuickPI matches the Node engine.

### Fixed

- **桌面启动更可靠 / More reliable desktop startup**：Linux 上禁用 WebKitGTK DMABUF 渲染器，避免
  NVIDIA/X11 下整页白屏；新增启动脚本兜底和 React 根错误边界，脚本未挂载或渲染出错时显示可复制
  的错误信息而不是空白窗口；修正 WebKit 下项目名称与目录选择器文字被裁掉的下伸部分。
  English: WebKitGTK's DMABUF renderer is disabled on Linux to avoid all-white pages on NVIDIA/X11;
  a boot fallback and root error boundary show copyable details instead of a blank window when the
  script never mounts or rendering throws; clipped descenders in project names and the directory
  picker are fixed on WebKit.

- **MCP 配置面板 / MCP configuration panel**：`/api/mcp` 不再返回 `null` 的可选字段，面板对空
  URL / 命令 / 工作目录容错，并展示 SDK 的真实曝光值（如 `codemode`），不再出现 `unknown` /
  `default`。
  English: `/api/mcp` omits absent optional fields instead of sending null, the panel tolerates
  nullish URLs, commands and cwds, and it reports the SDK's real exposure values (e.g. `codemode`)
  instead of `unknown` / `default`.

- **目录选择器与新会话模型 / Directory picker and new-session model**：目录选择器在无匹配结果时
  给出明确提示；新会话返回的模型 id 统一归一化，模型选择器不再显示空标签。
  English: The directory picker now reports when no folder matches, and new-session model ids are
  normalized so the selector no longer shows an empty label.

- **Linux deb 版本排序 / Linux deb ordering**：预发布版本继续用 `~` 排序，打包脚本改为通过变量
  生成，避免 shell 展开问题。
  English: Prerelease debs keep the `~` ordering; the packaging script now builds it through a
  variable so shell expansion cannot break it.

## [0.1.0-rc.8] - 2026-11-29

### Fixed

- **deb 的版本号把预发布写成 `~`**：Debian 把 `0.1.0-rc.7` 读成"上游 0.1.0 + 修订号 rc.7"，排序在
  `0.1.0` **之后**，于是正式版会被 apt 当成降级。Linux 打包现在把 `-` 换成 `~`（`0.1.0~rc.7`），
  control 的 `Version` 与 deb 文件名一致，并在打包后校验：写入的版本与预期一致、且预发布确实
  排在正式版之前。AppImage 保持清单里的写法。
  注意一次性影响：rc.1–rc.7 用的是旧写法，所以把 rc.8 装到已装 rc.7 的机器上时 apt 会视为降级，
  需要用 `apt install ./<deb> --allow-downgrades`（或 `dpkg -i`，它会提示但照常安装）。

- **macOS 打包在 CI 上偶发 `hdiutil: create failed - Resource busy`**：`hdiutil create -srcfolder`
  会先挂载临时镜像、拷入内容再卸载，运行环境繁忙时（Spotlight 正在索引刚签名的 app）卸载被拒绝，
  整步就失败。DMG 生成抽到 `scripts/macos-dmg.sh` 并加了 `-nospotlight`（旧版 hdiutil 不支持时自动不传）、
  失败重试（默认 5 次、间隔 5 秒）、先卸载同名 `Pi Star` 卷、以及先写临时文件再改名（不会留下半成品）。
  `package-mac.sh` 与 `notarize-mac.sh` 共用它；重试次数/间隔可用 `DMG_CREATE_ATTEMPTS` /
  `DMG_CREATE_DELAY` 调整。

## [0.1.0-rc.7] - 2026-11-29

### Added

- **会话列表可以按时间排序**：左侧会话栏工具栏新增时钟按钮，在「按项目分组」与「按时间排序」之间切换，
  选择记在本浏览器里。按时间排序时所有项目的会话合成一个列表，按今天 / 昨天 / 过去 7 天 / 更早
  分带，每带一个标题（带条数与运行中/待输入/未读标记），每行右侧显示所属项目名；置顶区在两个视图里
  都在最上面，归档视图不变。项目分组的折叠与拖动只属于分组视图。
  这个切换按钮是与搜索并列的一个工具格：两者之间有与头部其他格一致的分割线。
  头部因此多占一格（36px），标签的取舍顺序也随之调整：先缩小品牌字号，其次只留品牌图标，
  最后才收起「新建」的文字——动作的标签比装饰性的品牌文字更该留住；侧栏默认宽度相应由 260 调到 284。
  另外修掉一个测量问题：标签宽度随字体变化，此前只在挂载与尺寸变化时测量，刷新后可能停留在
  回退字体算出的档位；现在字体加载完成与字体偏好变化都会重新测量。
## [0.1.0-rc.6] - 2026-11-28

### Added

- **用 `#` 引用其他会话**：在输入框输入 `#` 打开会话选择器（本项目优先，其余按最近更新排序），
  插入 `[标题](#session:<uuid>)` 形式的紧凑引用；发送时（主对话、引导、后续消息三条路径）
  才展开为 `<session-reference>` 块，写进消息本身，因此刷新、分叉与 pi 自己 resume 读到的是同一段文字。
  - 引用内容是该会话活动分支的**对话**（用户消息与每轮助手最终回复），工具调用、工具结果、
    思考、模型切换和压缩摘要都不进入引用；超过 300 条消息或 40k 字符时保留开头与最近部分，
    按整轮裁剪（问题不会丢掉回答），中间写明省略了多少条。
  - 一条消息的多个引用共享 60k 字符预算，按出现顺序分配；读不到的会话写成明确的
    「无法读取」说明，而不是留下一个死 token；代码块、行内代码与 `\` 转义的 token 保持原文。
  - 对话里已发送的引用折叠成一行（标题、消息数、省略数、项目名），展开正是模型读到的内容，
    可一键打开被引用的会话。

- **聊天里的文件链接跳到对应行**：`src/app.ts:42`、`:42:7`、`:10-20` 这类链接打开文件后进入源码视图，
  把该行（或该范围）居中并高亮；超出已加载分块时自动续读（失败即停，不重复请求）；
  打开视图的标签页在报告自身状态后忘掉这些行，切回来恢复的是读者自己的滚动位置。
  `onOpenFile` 的第二个参数从 PDF 页码改为 `FileLinkTarget`（`{ page, lines }`）。
- **文件树可以新建文件夹、拖动移动，并可撤销**：文件栏新增「新建文件夹」；把行拖到文件夹上即移动
  （拖到输入框仍是插入 `@` 引用）。`POST /api/files/{path}?type=mkdir|move` 与重命名共用同一套
  校验：不覆盖已有条目、拒绝把文件夹移入自身、拒绝项目根、跨磁盘给出明确提示、软链接移动的是它本身。
  移动和重命名后底部弹出与侧栏同款的撤销提示；已打开的标签页（主视图、停靠面板、产物面板）跟着改名。
- **上传文件夹（含子文件夹）**：把文件夹拖到文件树或对话，或在「上传」菜单选「上传文件夹」，
  会按 `folder/子目录/文件名` 保留结构；文件夹内的点开头条目（`.DS_Store`、`.git`）被跳过；
  单次上传仍限 100 MB，且改为在浏览器里先检查再发送。服务端为每个路径逐段 `lstat` 建目录，
  遇到文件或软链接即拒绝而不跟随，替换/跳过仍按文件询问；拖进对话只插入一次 `@folder/`。
- **自定义 provider 的模型可批量删除**：模型列表底栏新增「选择」，单击、Shift 选范围、Ctrl/Cmd 多选，
  再「全选 / 清除 / 删除（n）/ 完成」。删除只改草稿，点保存才写入 `models.json`。
- **App 级右键菜单（Phase 2/3 进行中）**：新增 `PopupMenu`（复用侧栏菜单的定位/翻转/键盘规则）、
  唯一 `ContextMenuHost` / `useContextMenu()`、`data-context-menu` 注册表和全平台默认菜单抑制。
  已接入会话消息、Markdown 代码块、文件树节点、Diff 与终端；支持 `Shift+F10` / ContextMenu 键、
  触屏长按、`role="menu"` 与焦点归还。消息菜单含复制 Markdown 与引用选中；
  文件树支持重命名、删除（新增 `DELETE /api/files/{path}` 与 `POST ?type=rename`）、
  在系统文件管理器中显示（`/api/open-in-explorer` 接受 `path`）。调试构建保留系统菜单
  （含 Inspect Element）。侧栏/项目/标签页沿用现有 `SidebarMenu`，迁移留给后续。
- **渲染器看门狗**：桌面壳给每个 webview 注入每秒一次的主线程心跳
  （`POST /api/desktop/alive`）。主窗口可见且获得焦点时，壳轮询心跳年龄；超过 8 秒
  没有心跳就销毁并重建主窗口（新的 WebContent 进程），不再需要用户手动强退或在
  活动监视器里逐个杀进程。重建有启动宽限、冷却和连续次数上限，后台/最小化窗口不判定。
- **内置 pi 升级到 1.7.0**：`packaging/pi-runtime.json` 的 `pi` 由 1.6.0 改为 1.7.0，Node 仍为
  22.20.0；重新暂存 `pi-runtime` 即可（`node scripts/prepare-pi-runtime.mjs`）。1.7.0 移除了
  遥测（`PI_TELEMETRY`、`enableInstallTelemetry`），pi-star 未使用；`find` 工具的路径模式改为
  相对搜索目录等行为变化随 pi 生效。
- **transcript notices 改为 pi 1.6.1 的四个开关**：`/api/cache-miss-notices` 换成
  `GET/PUT /api/notices`（`cacheMisses`、`cacheWarming`、`compactionCosts`、`reasoningDrops`），
  设置 › 通用中拆成四个开关。原先只写 `showCacheMissNotices`、且没有接到界面上；现在由会话
  条目推导，历史消息加载与两个引擎的 `message_end` 都会带上，项目的 `.pi/settings.json` 逐项覆盖。
- **推理丢弃提示覆盖两家 provider**：Anthropic 的 `thinking_dropped` 与 OpenAI 的 `reasoning`
  条目都显示为 `reasoning_dropped`，并列出 provider 给出的原因。
- **排队模式**：设置 › 通用新增 `steeringMode` / `followUpMode`（`GET/PUT /api/queue-modes`）。
  QuickPI 引擎原先固定用默认值，现在按设置驱动 steering / follow-up 队列；Node 引擎读同一份设置。
- **页面禁止被跨源嵌入**：HTML 响应加 `Content-Security-Policy: frame-ancestors 'self'` 与
  `X-Frame-Options: SAMEORIGIN`，别的站点不能再把 pi-star 的界面放进 iframe 诱导点击。
- **Fetch models 保留上游发布的能力**：`/api/models-config/discover` 现在把上游列表整份交给
  `lib/model-discovery.ts` 解析，`input_modalities`、OpenRouter 的
  `architecture.input_modalities`、`reasoning_levels` 与嵌套的 `effort.supported_levels`
  都会被读成 `input` / `thinkingLevelMap`，不再只剩 id 和名字。
- **已保存但解析不了的 API Key 标红**：`!command` 形式的 key 执行失败、或 `$VAR` 引用了不存在的
  环境变量时，该 provider 显示为「已保存的 Key 无法解析」并提供 Disconnect，而不是当作未配置
  （与 pi 的 `/login` 一致）。命令结果按进程缓存，和 pi 的 `resolve-config-value` 一样。
- **子 Agent profile 的 `extensions:` 支持已安装包名**：按 pi 的安装布局
  （`npm/node_modules`、`git/<host>/<path>`）解析包根，再读其 `pi.extensions` 清单或
  `extensions/` 目录，把包名展开成要加载的扩展文件，不再只接受路径与 `builtin:`。
- **终端行跳过布局的重写**（pi-web #1808/#1817）：远近两档 margin 的滞回让行不再在
  「跳过 / 展开」之间抖动；内容变化、字号与字体变化后用 `ResizeObserver` 重新量一次再跳过；
  行容器带 `transcript-rows`，让每一行都是自己的 BFC，边距不会因跳过而改变行高。

### Changed

- **一个 `isRecord`**：客户端原先有 19 份同义实现，统一到 `lib/is-record.ts`；
  `lib/mcp-import-json.ts` 继续 re-export，导入方的既有路径不变。
- **一个错误读取**：`lib/errors.ts` 的 `errorMessage` / `responseErrorMessage` / `responseError`
  取代 `useSessionUiState`、`ProjectTrustDialog`、`FileExplorer` 里各自的副本，HTTP 错误的文案
  统一为「服务端的 `error`，否则 `fallback (HTTP 状态)`」。
- **代码主题与终端主题也走同一套存储**：这两个钩子同样是单值 + 文档副作用，已迁到
  `createStoredChoice`；外观/字体/主题这三个多字段（且各自带校验、系统色偏好解析）的钩子保持原样，
  这是 pi-star 与 pi-web 的差异所在，不为统一而扭曲它们。
- **每个浏览器的选择用同一套存储**：新增 `lib/stored-choice.ts`（快照 + `storage` 跨标签页同步 +
  浏览器拒存时仍留在内存），回车发送、文件图标风格、图标主题、代码主题与终端主题改用它。
  顺带修掉「浏览器拒存后重新挂载丢选择」（此前只有回车发送处理了）。
- **请求统一走 `apiFetch` / `apiJson`**：本批新增的调用点（`#` 引用的会话读取、上传预检、
  文件树的 mkdir/move/rename/delete）改用既有的 `apiJson`（超时 + 用服务端的 `error` 文案抛错），
  不再各自手写 `response.ok` 检查。

### Fixed

- **任何文件操作都不再碰 `.git` 或含 worktree 的文件夹**：删除、重命名、移动、新建文件夹四个入口都拒绝
  `.git`（任意大小写，以及 Windows 会当作同一名字的尾点写法），移动时连目标路径上的每一层都检查；
  含 worktree 检出（`.git/worktrees/*/gitdir` 指向其下的 checkout）的文件夹不能被移动或重命名，
  否则 worktree 会指向不存在的路径。此前只有上传路径做了 `.git` 检查。
- **长对话里行在跳过与恢复之间抖动**、**引用块/用户气泡出现嵌套滚动条**、
  **扩展通知盖住输入框**、**inline code 里提到 `<pre>` 后数学公式不再渲染**：分别按
  pi-web #1817、#1825、#1788、#1782 的做法修掉（用户气泡的高度上限移到每段正文上；
  通知架改成浮在对话区内并在放不下时自己滚动；原始 HTML 标签先屏蔽行内代码再判断）。
- **`@` 文件索引里合并冲突的文件只出现一次**：`git ls-files --cached` 会按 index stage
  重复输出同一路径，现在先去重再截断，不再占掉索引名额。
- **未跟踪文件的 diff 限制为 256 KiB**：新文件的 diff 就是它的全部内容，超大文件不再整份读出
  并拼成 patch；已跟踪文件仍由 git 计算 diff，与文件大小无关。
- **会话标题读取代码块正文而不是 info string**：```` ```markdown ```` / ```` ```plaintext ````
  这类围栏不再把语言名当成标题，单行围栏仍取其中的文字。
- **MCP 导入识别带环境变量前缀的命令行**：`TOKEN=x claude mcp add …` 按该 CLI 读取，
  `env pi mcp remove foo` 仍被拒绝为「不是服务器」，服务器自身的 `NAME=value` 前缀照旧进入 env。
- **`PI_OFFLINE` 也跳过 pi-star 的更新检查**：与模型目录刷新共用同一个判断。
- **「回车发送」选择在多个标签页之间同步**，浏览器拒绝保存时仍在该标签页生效。
- **超大会话的惰性单条目读取不再解析整个文件**：`/entries/{id}`、`/thinking`、
  `/tool-result-image` 原先每次都把整份会话文件逐行解析，几十 MB 的会话会把 blocking 线程占住；
  新增 `session::read_entry`，先按 id 文本预筛再只解析命中的那一行。
- **Git 子进程增加 12 秒超时**：`repository_root`、`git status`、`git diff/show`、
  `ls-files`、worktree 分支探测等读操作超过 12 秒会被杀掉，不再在 iCloud/网络卷上
  无限期占住 blocking 线程；`worktree add/remove` 这类需要 checkout 的操作用 120 秒。
  超时统一通过 `pi_star_tools::utils::process::output_with_timeout` 实现，并在等待期间
  并发排空 stdout/stderr，避免大 diff 因管道写满而被误杀。
- **Diff 变更视图被超大仓库卡死**：`git status` 改用
  `--untracked-files=normal`，未跟踪目录折叠为一条，不再把 `node_modules` 里每个文件都列出来；
  状态文件列表上限 2000 并返回 `filesTruncated`，前端提示“只列出前 N 个”。工作区里
  有几十个嵌套仓库时，原先一次 status 会返回数十万条并让渲染进程 100% 卡死。
- **仓库扫描上限从 20 提到 100**：workspace 下 70–80 个仓库时不再大部分被隐藏。
- **流总线排空队列可能死循环**：`ready` 帧到达后，`send` 在 socket 抛错时把消息放回
  队列，`while (queued.length > 0)` 会永远移出并放回同一帧，把页面或 SharedWorker
  卡在 100% CPU。改为有界的一次性排空，失败留到下一次 `ready`；新增回归测试。
- **打开浏览器/访达等启动器留下僵尸进程**：spawn 后在后台线程 `wait()` 回收，避免
  进程表里积累活动监视器无法杀掉的 `<defunct>` 条目。
- **Git 面板请求没有超时**：`/api/git/*` 的六个请求改走 `apiFetch`，超时会失败而不是
  一直挂着；滚动条可见性 hook 在 ref 始终未挂载时也会放弃 rAF 重试。

## [0.1.0-rc.5] - 2026-11-25

### Added

- **子代理运行时（QuickPI）**：`subagent`、`get_subagent_result`、`steer_subagent` 三个工具
  由 Rust 的 `SubagentController` 驱动，支持 profile、`max_turns`、并发队列、后台运行、
  孤儿状态收敛，以及把后台报告以 steer 送进父代理当前 run（空闲时改为 follow-up 唤醒）。

- **子代理运行时（RPC）**：Node 扩展补齐同样的能力：profile（model/thinking/tools/max_turns）、
  并发队列、子会话 `pi-star:subagent`/`status`/`result` 元数据、turn limit、结果消费去重、
  “不是用户消息”的报告前缀；后台报告在父代理 `turn_end` 处以 steer 投递。

- **子代理轨迹**：右侧子代理面板新增“对话 / 轨迹”切换，轨迹复用主 Trace 的事件模型，
  只读 `/entries`，不会启动或干扰子代理 run。

- **子代理开关生效**：内置子代理默认关闭，只有打开 Settings › Sub-agents 的开关并重载
  会话后才注册 `Agent`/`subagent` 工具；QuickPI 的 reload 现在会重建运行时。工具在注册时
  即启用，模型不需要先手动开启。

- **子代理随父代理整体停止**：没有独立控制、没有 resume、不做 worktree 隔离；父代理 Stop
  会同时停止它的子代理，且停止的运行不再回送完成报告。

- **子代理并发按父会话隔离**：`maxConcurrent` 现在按父会话计数，一个项目排队不会阻塞另一个；
  RPC 的后台队列会先创建子会话并写入 `queued` 状态，重启后显示为 `interrupted` 而不是消失。

- **子代理 profile 遵循项目信任**：项目/工作区 profile 只在受信任目录加载（Settings 面板
  仍然显示文件），与 pi 对 `.pi/` 资源的规则一致；`run_in_background` 在调用未指定时
  使用 profile 的默认值。

- **子代理 profile 资源**：`prompt_mode`（replace/append）、`load_skills`/`skills:` 预加载、
  `mcp` 开关和 `inherit_context` 现在两套引擎都会应用；RPC 还支持 `load_extensions`、
  路径或 `builtin:` 形式的 `extensions:` 列表，以及 `codemode: on/inherit`。
  QuickPI 不执行 TypeScript 扩展、也没有 Code mode，遇到要求它们的 profile 会明确报错，
  而不是静默忽略。

- **修复子代理关系识别**：会话文件中先出现其他 custom entry（例如后端选择）时，侧栏仍能
  把它识别为 subagent 而不是 fork。

- **未发送草稿跨刷新保留**：会话草稿写入 `pi-star:draft:<session id>`（停止输入 300ms 后写，
  `pagehide`/隐藏时立即写，清空或发送立即删除），刷新或被 WebView 重载后恢复文本；图片、
  超过 20,000 字符的文本和新建会话的临时 key 只留内存，最多保留最近 50 条。历史编辑的待发送
  文本和正在运行的内置命令会暂时不落盘，避免刷新后语义错乱；退出登录时清除全部已存草稿。

- **单文件上传上限放到 100MB**：取消 25MB 的单文件限制，请求总量仍为 100MB；上传写入继续在
  阻塞线程池中执行，不会卡住实时流和其他请求。

- **项目子进程不再继承宿主密钥**：git status/diff/worktree、npm 安装与 `npm view`、git clone、
  Skills 安装以及 QuickPI 的 shell 都会去掉 `PI_WEB_PASSWORD`、provider API Key、GitHub/npm
  Token、云厂商密钥，以及 `PORT`/`NODE_ENV`/`NEXT_*` 等宿主运行时变量。项目里的
  `core.fsmonitor`、diff driver、worktree hook 和 npm 生命周期脚本因此无法再读到这些凭据。

- **会话搜索支持多词与引号**：空格/全角空格分隔的每个词都要命中，双引号保留短语；
  结果带项目显示名；搜索文本按文件 size/mtime 缓存，未变化的会话不再每次按键重读。
  Unicode 大小写与截取不再按字节切分，避免 `İ` 等字符导致切片错误。

- **目录丢失时 Fork 到其他文件夹**：missing-folder 横幅新增“分叉到其他文件夹…”，
  经目录选择器把整份会话复制到新 cwd，更新 header 的 cwd/parentSession、加入文件访问
  根并保留 composer 草稿；拒绝目标无效、源目录仍存在、子代理和空会话。

- **运行中的 New session**：user `message_end` 后由事件流补发 `user_message_entry`，
  运行中已发送的用户消息也能立刻使用 New session；历史编辑仍只在运行结束后可用。

- **长会话选择性能**：聊天行离开滚动容器约一个视口后使用 `content-visibility: auto`
  跳过布局（保留 DOM 与可选性，滚动高度不跳）；引用选择弹窗的状态从 ChatWindow 拆出，
  选择/取消选择不再重渲染整条 transcript。

### Changed

- **内置 pi 升级到 1.6.0**：`packaging/pi-runtime.json` 的 `pi` 由 1.4.0 改为 1.6.0，Node 仍为
  22.20.0，重新暂存 `pi-runtime` 即可。已在 1.6.0 下验证宿主扩展的 `get_tools`/`set_tools`/
  `get_system_prompt`/`get_context_usage`/`reload`，以及 `get_state`/`get_messages`/
  `get_entries`/`get_session_stats`/`set_session_name` 等 RPC 命令和既有 v3 会话的读取。
  `scripts/prepare-pi-runtime.mjs` 同时修复了 `--node` 指向输出目录内文件时
  “src and dest cannot be the same”的报错。

### Fixed

- **UTF-16 文本预览**：带 BOM 的 UTF-16LE/BE 文件按编码解码，分块读取不再拆开代理对。

- **文件字节范围**：拒绝 `bytes=-` 这类没有任何边界的请求，支持 `bytes=-N` 后缀范围，空文件
  不再返回 416。

- **CSV 空记录**：单个带引号的空字段 `""` 不再被当成空行丢弃。

- **文件类型判定**：MIME 查找只认明确声明的扩展名，`constructor`、`__proto__` 等名字不再被
  误判为图片/音频/视频。

- **Markdown 流式渲染**：链接引用/脚注定义行会让整条回复作为一个块渲染；带尾随文本的
  fence 行不再提前关闭代码块，代码块内的 `$$` 示例保持原样。

- **对话中的终端转义**：模型写入正文或思考里的 ANSI 转义不再显示为 `[38;5;5m` 等原始文本，
  复制时也只复制可见内容。

- **工具结果提前显示**：`tool_execution_end` 带回的结果直接留在工具卡片上，等规范
  tool-result 消息到达后再替换，避免卡片在两者之间短暂空白。

- **终端回放不再向 shell 发送应答**：重连或恢复标签页时，xterm 对回放历史中光标/设备
  查询的应答不会再被当成输入；新建 shell 的首次连接仍会正常应答启动查询。

- **输入法 Enter 不再误触发操作**：填写 API Key、Skills 搜索和单行设置输入时，用于确认
  候选词的 Enter 不再保存/搜索/提交；同时识别 Safari 的 `keyCode === 229`。

- **Markdown 文件链接**：`path:12-34` 形式的行范围链接能正确解析到文件。

- **内置运行时的子代理可以启动了**：`agent-extension/subagent.js` 之前用 `PI_STAR_PI_CLI || "pi"`
  从 PATH 起子代理；安装包只带 `pi-runtime/node` + `pi/dist/bundle/cli.js`，没有 `pi` 命令，
  干净机器上会 `spawn pi ENOENT`。现在按 `PI_STAR_PI_CLI` → `PI_STAR_PI_NODE`+`PI_STAR_PI_JS`
  → 父进程的 `execPath`+`argv[1]` → `"pi"` 依次解析，并新增
  `agent-extension/subagent.test.mjs` 与 CI 步骤。

## [0.1.0-rc.4] - 2026-11-21

第四个预发布版本：单连接实时流、请求超时保护，以及原生 PI 引擎的上下文占用显示。

### Fixed

- **原生 PI 引擎显示上下文占用**：`pi --mode rpc` 的 `get_state` 不返回 context usage，
  顶栏因此缺少上下文百分比与窗口大小。新增 `get_context_usage` 宿主扩展命令，状态查询与
  切换模型时刷新，原生 PI 和 QuickPI 一样显示当前会话的上下文比例（与 pi-web 一致）。

### Changed

- **实时流改为单连接多路复用（stream bus）**：Agent 事件、终端输出、文件 watch 与登录流程不再
  各开一条 SSE，而是共用一条 `/api/stream` WebSocket，并由 SharedWorker 在标签页之间共享；
  浏览器因此每个 profile 只持有一条长连接，不再受 HTTP/1.1 每源 6 连接的限制。频道带游标
  （终端按字节偏移、文件按版本、Agent 按序号）可断线续传；终端输入与 Agent 命令也走同一连接。
  旧的 `*/events` SSE 端点保留一个发布周期并标记为 deprecated。
- **缓冲按负载伸缩**：每个频道的回放缓冲从 1 MiB 起按水位扩容（终端上限 20 MiB），空闲后回收；
  全 Hub 默认 256 MiB 预算，超出时按 terminal → file → agent 顺序淘汰旧帧。可用
  `PI_STAR_STREAM_RING_*` 覆盖。
- **普通请求有超时**：新增统一请求策略，未单独设置超时的请求默认 60 秒失败，后台请求并发受限，
  不再因连接池被占满而无限等待。

- **许可证改为 Apache-2.0**：项目整体以 Apache License 2.0 发布；从 pi-web 与 pi-rust 复制的代码
  继续保持 MIT，上游署名与 MIT 全文保留在 `NOTICE`。
- **README 重新定位**：突出跨平台桌面一体化（Agent / 代码浏览器 / Git diff / 终端）与两个
  Agent 引擎（原生 PI、Rust PI Agent）。
- **README 与开发文档拆分**：README 只保留产品特性与下载安装，并改为英文默认
  （[`README.md`](README.md)），中文版为 [`README.zh-CN.md`](README.zh-CN.md)；架构、构建、
  开发测试、桌面打包与安全模型移到 [`docs/development.md`](docs/development.md)
  （[中文](docs/development.zh-CN.md)）。其余文档同样改为英文默认并提供中文版本。

## [0.1.0-rc.3] - 2026-11-13

第三个预发布版本：终端外观与内置字体、设置分区，以及终端恢复和交互细节。

### Added

- **终端外观**：主题改为预设库（Pi、One Dark、Dracula、Nord、Gruvbox、Solarized、
  GitHub Light、Catppuccin、Tokyo Night），可跟随应用明暗；新增终端字体、字重、字号、
  行高、光标、字间距、最小对比度和回滚行数设置，修改不会重建 PTY。
- **内置终端字体**：打包 Noto Sans Mono、完整 Noto Sans Mono CJK SC，以及
  JetBrainsMono/Hack Nerd Font（Regular + Bold），CJK 与 Nerd 图标开箱可用。
- **设置分区**：General 左侧栏新增「终端」和「代码」独立视图；「代码」收拢语法高亮与
  文件图标，版本信息固定在 sidebar 底部。
- **轨迹视图**：在「对话」右侧新增与会话绑定的「轨迹」标签，把 session 的追加日志压成
  单行事件列表（用户 / 助手 / 思考 / 工具 / 压缩 / 模型切换 / 上下文编辑…），点开一行在
  右侧「概述 / 参数 / 结果 / Schema / 计时」面板里看详情。右侧竖向三轨（输入 / 模型 /
  工具）是整条会话的方位图，点轨道跳到对应行；最左 4px 按真实时间分布，长等待一眼可见。
  列表支持「时长 / 轮次 / 调用 / 子调用」过滤与搜索，键盘 ↑↓/PageUp/PageDown/Home/End
  导航。数据来自新增的 `GET /api/sessions/{id}/entries`（原始条目，不投影、不丢
  `model_change` 这类事件）和 `GET /api/sessions/{id}/entries/{entry_id}`（单条完整内容）。
  列表页按 `previewChars` 截断文本与工具 `details`，23.5 MB 的会话加载 1.2 MB。
- **轨迹视图记忆位置**：按会话记住滚动到的行、选中的事件和详情页签，切到「对话」或切到
  别的会话再回来都回到原处；四个过滤开关与详情面板宽度按浏览器记住（`pi-star:trace-view:v1`）。
  定位用「行 key + 偏移」而不是像素，日志增长或过滤变化后仍落在同一行。
- **轨迹事件配色**：用户 / 助手 / 思考 / 工具 / 配置变更各自一色，列表徽章与右侧轨道
  mark 共用同一组变量（改主题时自动跟随），一眼可分；错误无论密度多高都保持高亮。
  轨道按 2px 槽位聚合，mark 高度跟随间距，700 个事件也不再糊成一条实心色带。

### Changed

- **终端操作位置**：重启/关闭 pane 的按钮从工具栏最右侧移到 pane 右上角，避免被误读
  为关闭全部窗口。
- **聊天字号**：滑块改名为「聊天字体大小」；终端跟随聊天时明确显示终端比聊天小 1px。
- **工具栏分隔线**：顶部左右分组和终端 Tab/分屏操作区的竖线固定在容器上，不再随按钮
  增减移动。

### Fixed

- **终端 split 恢复**：两个 pane 同时丢失 PTY 时只恢复一个；现在逐个恢复，并移除多余
  的恢复提示条。
- **`exit` 关闭终端**：shell 以退出码 0 结束时关闭对应 pane，最后一个 pane 连带关闭
  Tab；非 0 退出保留现场。
- **提交信息区域**：长提交信息默认限制高度，可拖拽调整（双击或方向键复位），不再把
  diff 挤出屏幕。
- **英文设置导航**：section tab 按标签自适应宽度，英文标签不再出现横向滚动条。
- **会话行 Fork 在有活动运行时失败**：会话一旦有运行中的后端，Fork 会返回 500「Invalid
  entry ID for forking」。RPC 分支在没给 entry 时拿叶子节点去 fork，而 pi 的 fork 是「在这
  条用户消息之前分叉」，叶子通常是助手的回复，于是必然被拒。现在没有 entry 时改用 pi 的
  `clone`（复制当前分支），与文件后端的做法一致：整条分支都被复制，`parentSessionId` 与
  `relation` 照旧带上。
- **会话读取不再假装有 wrapper 快照**：`GET /sessions/{id}` 曾为活动 wrapper 返回缓存快照、
  并要求 `?force=1` 才采纳文件。但 pi-star 的 harness 本来就是写穿到 v3 文件的，`/context`、
  `/entries`、`/stats` 全都直接读文件，这条路由是唯一不一致的地方，`?force=1` 也没有调用者。
  现在一律读文件，`wrapperRebuilt` 与空的 `replace_entries` 一并删除。
- **e2e 套件恢复可跑**：`resolveServerBinary` 原先固定优先 `target/release`，一个几周前的
  release 二进制会盖住刚构建的 debug，于是整套用例在测旧的、没有 `/entries` 路由的程序
  （表现成 404）。改为取两者中较新的一个并打印所用路径。另外三处陈旧断言跟上产品现状：
  provider 列表按显示名匹配（「Anthropic」而非 id）、会话读取改为断言「文件即真相」、
  归档入口改为点列表下方的固定条而不是已删除的 `footer-archived` 行；键盘 Fork 用例顺带
  被上面的 Fork 修复救活。整套 36 项 PASS。
- **轨迹视图在会话刚建立时一直空着**：新建对话后切到「轨迹」会停在「这个会话还没有任何
  事件」，只有切到别的会话再切回来才有内容。视图原先只在「会话切换」和「运行中轮询」两条
  路径上重新加载，而首条记录写入时这轮运行可能已经结束，于是没有任何人再去问一次。现在按
  会话的 `modified` + 消息数组成 revision，变化就补齐一次尾部分页；切回标签页时也会补。
  同一处还修掉一个竞态：加载被新的会话切换中止后，重试会被「已有请求在飞」的闸门直接丢弃，
  于是列表永远空着 —— 现在改成代际标记，新的加载直接接管，旧响应一律丢弃。
  新增 `ui/e2e/trace.mjs`：向会话文件追加两行后断言轨迹自行补上（撤销修复时该用例失败）。
- **「已归档」入口整个消失**：这个入口原本是列表最末的一行，只在有归档会话时才存在，没有
  归档就完全不显示，看起来像功能没了。现在改成列表下方的固定条：不随列表滚动，没归档也一直
  在，归档后才带上数量；归档视图自己的标题也不再显示「· 0」。

### Removed

- **「完整历史」按钮**：这个按钮只在新的标签页里调用 `/api/sessions/{id}/export` 打开 pi
  生成的 HTML，效果不好（自带一套与界面无关的主题，大会话 8 MB 起，失败时回退到无样式的
  纯文本）。聊天本身已经能翻到第一条记录，轨迹视图也能看全部条目，所以它就不再保留，连同
  后端路由、`pi --export` 子进程调用、Rust 回退模板和 `history.full` / `history.unsaved` /
  `history.label` 三组文案一起删除；需要时从 `752b4cd` 取回。

## [0.1.0-rc.2] - 2026-11-11

第二个预发布版本：代码、Diff 和终端改为项目级工作区，右侧工作台和终端恢复流程成型。

### Added

- **项目级工作区**：Code、Diff（原 Git）和 Terminal 按项目保存各自的标签页、布局与终端；
  切换项目恢复对应工作区，切换标签或项目时接回仍然存活的 PTY。
- **右侧工作台**：用项目 dock 取代原文件面板，Code/Diff/Terminal 可以拆分并选择方向与
  内容；会话上下文设置移入 Settings。
- **终端多标签与递归分屏**：支持项目级 terminal tabs、pane 拆分和比例调整；新 tab 从当前
  pane 的 cwd 打开。
- **终端恢复**：应用或服务重启后按最后保存的 cwd 创建新 shell；目录失效时回退项目根目录，
  并提示恢复位置。Linux 通过 `/proc/<pid>/cwd` 跟踪实时目录，同时支持 shell 的 OSC 7 上报。
- **侧边栏与会话视图**：新增 New 菜单和会话 artifacts 面板；Code/Diff/Terminal 成为项目视图。
- **pi-web 0.15 客户端能力与 Models API**：同步上游客户端功能与模型列表接口。

### Changed

- **终端默认目录**：从当前会话的 cwd 改为项目根目录，避免终端跟随会话落到其他项目；已有
  pane 继续使用并恢复自己的 cwd。
- **工作台拆分流程**：顶部收敛为一个“拆分窗格”按钮，旁边箭头显式选择方向；新窗格先选
  视图，选定后不再切换。
- **Code 空窗格**：没有打开文件时自动展开文件树。
- **Git 视图改名 Diff**；项目操作收进侧边栏 New 菜单；移除侧边栏文件浏览器和 Web Push。
- **会话上下文设置**：系统提示词与工具定义移入 Settings › 会话上下文，并去掉无意义的工具
  注册数量。
- **Agent 扩展改为 JavaScript**：`agent-extension/index.ts`、`subagent.ts` 由 `tsc` 生成等价的
  `index.js`、`subagent.js`（ES2022，无类型注解、注释保留），并加 `package.json` 声明 ESM；
  Rust 的扩展探测、打包校验脚本与文档同步改为 `index.js`，仍兼容 `.ts` 回退。
- **桌面应用**：bundle identifier 更新为 `net.quadhub.pi-star`。

### Fixed

- **Vite 开发代理的请求被判定 Untrusted origin**：`/api` 代理原来用字符串 target，Vite 会
  自动 `changeOrigin: true`，把 `Host` 改写成 30151 而页面 `Origin` 仍是 30152，后端的
  同源检查因此拒绝所有 POST（输入消息失败、新会话提示 Untrusted origin）。改为对象形式并
  显式 `changeOrigin: false`，保留页面自己的 Host。需要重启 `npm run dev`。

- **模型选择器只列可用模型**：`/api/models` 现在只返回有凭据的 provider（`auth.json`、
  models.json 的 `apiKey`，或 `<PROVIDER>_API_KEY` 环境变量），不再把 `models-store.json`
  里未配置的目录 provider 列出来；设置里的「模型定义」和输入框选择器因此一致。
  `?scope=all` 仍表示忽略 `enabledModels`，但同样只含可用模型。

- **pi-web 侧聊不再出现在侧栏**：识别 `pi-web:side` 元数据，把侧聊折叠进父会话的 family，
  pi-web 创建的 `Side chat` 不再被当成顶层 fork 显示；侧聊用量只算自身条目、内容搜索跳过，
  删除父会话时一并删除。会话索引版本升到 2，旧缓存里的 fork 关系会重新解析。

- **对话右侧 minimap 触底**：小地图不再只覆盖消息区，而是作为整列浮层延伸到页面底部
  （输入框右侧原本就预留了 36px），锁图标和轨道都到页面底端；扩展状态栏同步留出右侧空间。

- **终端不再卡在 `Terminal expired or closed`**：404 自动按保存的 cwd 重建，不再把死 id
  当错误展示；切换标签或项目也不会重复启动 shell。

- **Code 文件标签关闭后被重新打开**：FileViewer 的卸载保存只写回仍然存在的标签页，清空
  Code 窗格后也不会被迟到的保存恢复。

- **终端切换目录**：实时跟踪 shell cwd，重启后回到最后目录；保存目录不存在时回退项目根目录。

## [0.1.0-rc.1] - 2026-10-31

首个公开预发布版本。

### Added

- **Rust 后端**：用 Axum 实现 pi-web 的会话、Agent、文件、Git、终端、模型/Provider、
  MCP、skills、plugins、subagents、认证与安全接口，运行时使用 `~/.pi/agent` 数据。
- **Web UI**：从 pi-web 迁移的 Vite/React 界面，保留主题、i18n、PWA、会话树、聊天、文件
  预览、终端和设置面板。
- **Agent 运行时**：按会话选择 `rpc`（`pi --mode rpc`）或进程内 `quick`（QuickPI）后端；
  SSE 事件、prompt 队列、工具循环、压缩、分支、子代理、扩展 UI。
- **桌面应用**：独立 Tauri 2 壳位于 `app/`，单实例、splash/错误页、原生主窗口、托盘、
  开机自启动、关窗到托盘、崩溃退避重启与进程树清理。
- **内嵌前端**：release 构建用 `rust-embed` 把 `ui/dist` 编入 `pi-star`；debug 读磁盘，
  `--ui-dir` 可显式覆盖。
- **自包含 pi 运行时**：安装包携带固定版本的 Node、`@earendil-works/pi-coding-agent`
  1.4.0 生产依赖和 `agent-extension/`；Windows 额外携带 MinGit，目标机器无需预装 Node/pi/Git。
- **跨平台打包**：Linux deb/AppImage、Windows NSIS/MSI/portable zip、macOS .app/dmg；
  macOS 支持 Developer ID 签名与可选公证。
- **CI / Release**：GitHub Actions 在 Linux/Windows/macOS 做编译与测试检查；`v*` 标签触发
  三平台构建并创建 GitHub Release。
- **Windows bash**：优先使用内置 MinGit，其次探测系统 Git for Windows，支持 `PI_STAR_BASH`
  覆盖，排除 WSL 启动器，不回退 cmd.exe。
- **侧边栏品牌**：左侧栏顶部品牌区增加 Pi Star logo。

### Changed

- **静态资源服务**：`ServeDir` 替换为内置/磁盘双来源处理器，保留 SPA 回退、缓存头、
  HEAD 与路径穿越防护；`/api/health` 增加 `assets` 信息。
- **进程生命周期**：新增 `--exit-on-stdin-eof`；stdout 只输出 `pi-star:` 生命周期事件，
  日志写 stderr；端口占用输出 `bind-failed` 并以退出码 2 退出。
- **桌面端口**：默认固定 `30151`（可用桌面偏好覆盖），保持 webview origin 稳定。
- **Linux 分发**：只发布桌面应用，不再单独发布 service 包。

### Fixed

- **版本信息**：欢迎页显示实际版本号与内置 pi 版本（`v0.1.0 · pi v1.4.0`），不再显示
  `pi vpi-compatible-rust`；最窄侧栏的版本浮层用 9px，容纳 `0.1.0-rc.1p1.4.0`。
- **失效工作区**：启动时记住的新会话目录失效不再卡在“无法打开工作区”；自动丢弃记忆并回到
  默认工作区，显式 `?cwd=` 错误页提供重试与选择项目。
- **macOS 公证**：`stapler` 取票遇到 Apple CloudKit 瞬时网络错误（Error 65/68、NSURLError
  -1005）时自动重试 4 次、间隔 20 秒，不再让已通过公证的 dmg 因取票抖动失败。
- **Release 构建**：Windows 下用 PowerShell 解压 Node/MinGit 的 zip，并给 GNU tar 加
  `--force-local`，避免 `D:` 被当成远程主机；pi 依赖安装加 `--legacy-peer-deps`，规避 npm 10
  的 `edgesOut` 崩溃；Windows 运行时 staging 放在仓库同盘的 `app/pi-runtime`，避免 Tauri
  规范化资源路径时丢掉盘符（`C:\pirt` → `\pirt`）。NSIS 内容断言会先把 7-Zip 输出的
  反斜杠归一化，避免把已打包的 `pi-runtime\node.exe` 误判为缺失。Windows artifact 只上传
  安装包和便携 zip，便携 staging 放到临时目录；发布前清理同名 Release 的旧 assets，避免把
  `pi-runtime` 内数百个文件逐个上传导致 GitHub API 超时。
- 桌面壳被 `SIGKILL` 时通过 stdin EOF 与进程组/Job Object 清理子进程树，避免孤儿进程。
- 桌面模式跳过 service worker/PWA 注册，避免 Tauri webview 的缓存行为干扰本地服务。
- Windows 安装包启用 long paths，避免内置 `node_modules` 路径超限。

[Unreleased]: https://github.com/zeaphoo/pi-star/compare/v0.11.1...HEAD
[0.11.1]: https://github.com/zeaphoo/pi-star/releases/tag/v0.11.1
[0.11.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.11.0
[0.10.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.10.0
[0.9.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.9.0
[0.8.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.8.0
[0.7.1]: https://github.com/zeaphoo/pi-star/releases/tag/v0.7.1
[0.7.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.7.0
[0.6.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.6.0
[0.4.1]: https://github.com/zeaphoo/pi-star/releases/tag/v0.4.1
[0.4.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.4.0
[0.3.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.3.0
[0.2.0]: https://github.com/zeaphoo/pi-star/releases/tag/v0.2.0
[0.1.0-rc.8]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.8
[0.1.0-rc.7]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.7
[0.1.0-rc.6]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.6
[0.1.0-rc.5]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.5
[0.1.0-rc.4]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.4
[0.1.0-rc.3]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/zeaphoo/pi-star/releases/tag/v0.1.0-rc.1
