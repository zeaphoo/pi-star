# pi-web 0.13 → 0.15：可迁移功能对比

[English](upstream-pi-web.md) · **简体中文**

本文对比 pi-web `v0.13.0`（pi-star 的 UI 基线）与 `v0.15.0`，标出哪些变化可以直接搬到
pi-star、哪些需要 Rust 后端配套、哪些不适用。

pi-web 是**参考与移植来源，不是严格意义上的 upstream**：pi-star 是独立产品，有自己的后端、
安全规则和决策，不欠 pi-web 行为一致性。文件名是历史遗留。两者不同时以 pi-star 自己的需求
为准；下面的对比只记录哪些被借用、改造或有意未采用。

## 基线确认

- pi-star 的 `ui/src` 与「用 `scripts/sync-ui-from-pi-web.mjs` 从 pi-web `v0.13.0` 同步出的
  结果」逐字节一致，另有 44 处本地差异：37 个文件改动（品牌/版本/i18n、后端选择、桌面与
  测试适配等）和 7 个本地新增（`main.tsx`、`shims/`、`types/`、`vite-env.d.ts`、
  `components/AgentBackendSelector.tsx`、`lib/desktop.ts` 及其测试）。
- 0.13 的客户端可达模块 231 个；0.15 是 235 个：新增 `SessionChatPanel.tsx`、
  `side-tab-state.ts`、`side-chat-client.ts`、`favicon-badge.ts`、`html-sandbox-polyfill.ts`、
  `panel-tab-order.ts`，删除 `SubagentViewer.tsx`、`subagent-viewer-state.ts`。
- 0.15 同时把依赖从 pi 1.4.0 升到 **pi 1.5.0**（Next 16.3.8 → 16.4.4，与 pi-star 无关）。
  pi-star 现在打包 **pi 1.11.0**（`packaging/pi-runtime.json`），见文末「pi 1.10.0 → 1.11.0」、
  「pi 1.9.1 → 1.10.0」、「pi 1.8.0 → 1.9.1」与「pi 1.5.0 → 1.6.0」四节。
- 复核方式：把 sync 脚本复制到临时目录，用 `PI_WEB_DIR` 指向 `v0.13.0` / `v0.15.0` 的
  worktree 各跑一次，再 `diff -rq`。结论不依赖上游 git 历史。

## 结论概览

| 功能 | 上游 | 类型 | 建议 |
| --- | --- | --- | --- |
| 右侧标签拖拽排序 | `5e0e47f` #1511 | 纯前端 | 直接搬 |
| 标签页 favicon 未读徽标 | `0b1eeff` #1484 | 纯前端 | 直接搬 |
| 引用只插入所选文本（blockquote） | `6d0946b` #1502 | 纯前端 | 直接搬（「侧聊提问」随侧聊一起） |
| Git changes 列表/树视图 + 记忆 | `2251c3f` #1490 | 纯前端 | 直接搬 |
| 文件预览：散文默认换行 | `f07f368` #1471 | 纯前端 | 直接搬 |
| HTML 沙箱预览的 storage shim | `5269cb0` #1494 | 纯前端 | 直接搬 |
| 手机端触控尺寸 / Agents 按钮 | `57078bb` #1506 | 纯前端 | 直接搬 |
| 手机 Settings 逐级导航 + 系统 Back | `9afc508` #1510 · `1420b81` · `1615347` | 纯前端 | 直接搬 |
| 模型面板拖动 / Alt+方向 / A–Z 排序 | `6386fa4` | 纯前端 | 直接搬 |
| 自定义消息保持 TUI 文本布局 | `b25fa0a` | 纯前端 | 直接搬 |
| 扩展 UI ANSI 调色板 | `da6d538` | 纯前端一半 | 搬客户端一半 |
| 流式 token / t/s 指示稳定显示 | `79425f8` #1520 | 纯前端 | 直接搬 |
| 窄屏消息操作按钮 / composer 图标化 | `cb3cebe` #1487 · `3bad742` | 纯前端 | 直接搬 |
| 粘贴丢失修复（Chrome） | `8d2fb36` #1517 | 纯前端 | 直接搬 |
| 通知去重（页面 + push 只响一次） | `5f31fb6` #1518 | 前端 + Rust push | 需同步改 sw/Rust |
| PWA manifest 带凭据 | `b54a63d` #1477 | 前端 + Rust 路由 | 直接搬（Vite 版改法不同） |
| 模型选择器 scoped/all 切换 | `14c0c94` #1503 | 前端 + `/api/models` | 需补后端字段 |
| provider 显示名而不是 id | `f6c8699` #1514 | 前端 + `/api/models`、`/api/auth/providers` | 需补后端字段 |
| 已登出 provider 的 enabledModels 计入未匹配 | `7977daf` #1529 | 前端 lib + enabled-models 路由 | 需补后端 |
| 运行中切换模型 | `7a815d1` #1527 | 前端 + agent 路由 | 小改，需验证 RPC |
| Windows 终端优先 PowerShell | `fff941a` #1508 | Rust 终端 | 小改 |
| 子代理 id 找不到时列最近子代理 | `6fbb36b` #1491 | agent-extension（JS） | 直接搬 |
| 子代理被重启切断后收敛 run 状态 | `98ad390` #1473 | Rust 运行期 | 中等 |
| 工具顺序保持以命中 prompt cache | `c319c85` #1481 | Rust 工具选择 | 中等，低优先 |
| 侧边栏空项目组 Pin / archive 空标签 | `2b7c403` · `b12b908` | 纯前端 | 直接搬 |
| Side chats（`/side`） | `3bad742` #1469 + 后续 | 大功能 | 单独立项 |
| Docker / Next 16 / 共享 model runtime | `e97d00b` · `ad1b381` · `15c52bb` | 不适用 | 跳过 |
| 导出 HTML 补丁删除 | `1fbf6c6` | 不适用 | pi-star 自研导出，无此补丁 |
| Extension UI 主题（服务端一半） | `da6d538` | 不适用 | pi-star 不执行 TS 扩展 |

## A. 纯前端，可直接迁移

这些只改 `ui/src`，不改 Rust。可以按文件从 0.15 取，注意重新套用本地改造。

1. **右侧面板标签拖拽排序**：`lib/panel-tab-order.ts`（新）、`components/TabBar.tsx`
   （HTML5 drag + drop 指示线）、`AppShell.tsx` 的 `panelTabOrder` 状态。顺序只存在内存，
   关闭的标签会从顺序里移除，重开时追加。
2. **favicon 未读徽标**：`lib/favicon-badge.ts`（新，canvas 画角标，颜色与侧栏状态点一致）、
   `SessionSidebar.tsx`（把 awaiting/unread 计数喂给它）、`AppShell.tsx` 新增
   `hiddenFinishedSessionIds`（后台标签页完成、侧栏不算未读的会话）。
3. **引用只插入所选文本**：`lib/quoted-selection.ts` 的 `buildQuotedSelection(text)` 只生成
   `> ...` 加空行，新增 `quoteSeparator()`；`ChatInput` 增加 `insertQuote`；`ChatWindow`
   去掉 `sourceEntryId` 与「Ask in new chat」。注意「Ask in side chat」依赖侧聊，若暂不做侧聊，
   只搬 Quote 部分即可。
4. **Git changes 列表/树**：`FileExplorer.tsx` 的 `ChangesTreeRows`/`ChangesFolderRow` 与
   切换按钮；`lib/sidebar-prefs.ts` 增加 `pi-star:sidebar-changes-view-mode`（localStorage）。
   树的构建复用 `lib/search-tree.ts`；行高改用 `--file-row-height`。
5. **散文默认换行**：`lib/file-viewer-state.ts` 增加 `wrapsByDefault()` /
   `resolveInitialWrapLines()`，`wrapLines` 变为可选（`undefined` 表示用户没选过）；
   `FileViewer` 的 diff 视图也支持换行。
6. **HTML 预览 storage shim**：`lib/html-sandbox-polyfill.ts`（新）把内存版
   `localStorage`/`sessionStorage` 注入 `srcDoc`，修复不透明来源下预览里读写 storage 抛异常。
7. **手机端**：`app/globals.css` 增加 `--top-bar-height`（36 / 44px）、`--file-row-height`
   （24 / 36px）、`.message-action-label` 在小屏隐藏；`AppShell` 把 Agents 按钮从 More 菜单
   挪到旁边并统一图标尺寸；`ChatInput` 的 `controlSize`；`MessageView` 给操作按钮文字包
   `<span className="message-action-label">`。`.chat-composer-row` 容器查询（面板旁窄于 480px
   时 Steer / Follow-up 只显图标）随侧聊引进，但只依赖 CSS，可以单独先上。
8. **手机 Settings**：`SettingsPanel.tsx` 的 `usePhoneSettingsLevel`（home/section/detail 三级、
   `history.pushState` 让系统 Back 逐级返回、关闭时 `history.go(-pushed)`）、
   `animatePhoneLevelChange`（进入/返回动画，尊重 `prefers-reduced-motion`）、
   `components/SettingsUi.tsx` 的 `ConfigDetailNavigationContext`；`app/settings.css` 与
   `AppShell` 的 `openAtHome`。桌面窗口变窄时保持当前 section。
9. **模型面板排序**：`components/models-config-helpers.ts` 的 `moveModelEntry` /
   `modelDropIndex` / `sortModelEntries`（自然排序、稳定），`ModelsConfig.tsx` 的行拖拽、
   Alt+↑/↓、A–Z 按钮。models.json 由现有写接口整体保存，Rust 无需改动。
10. **自定义消息文本布局**：`lib/markdown.ts` 的 `remarkTextLayout` 从源文本恢复段落缩进，
    `MarkdownBody` 增加 `keepTextLayout`，`MessageView` 的自定义消息使用它；
    `globals.css` 的 `.markdown-custom-message` 改为等宽字体 + `pre-wrap` + 段落间距，
    并用 `@font-face` 的 `unicode-range` 覆盖箭头/制表符（`Terminal Drawing`）。
11. **扩展 UI ANSI 调色板（客户端一半）**：`components/AnsiText.tsx` 打开
    `ansiUp.use_classes = true`，`globals.css` 增加 16 色 `--ansi-*` 与
    `.ansi-*-fg/-bg`（明暗两套，取自 `lib/terminal-theme.ts`）。服务端一半
    （`lib/extension-ui-theme.ts`，给扩展组件一个 pi `Theme`）只有 pi-star 真的在进程内跑
    TS 扩展时才有意义，见 `docs/status.zh-CN.md` 的运行时边界。
12. **流式指标稳定**：`MessageView.tsx` 抽出 `AssistantMessageHeader`，模型名始终显示，
    token 数和 t/s 只在流式时出现，并用 `minWidth: calc(6ch + 1px)` / `9ch + 1px` 预留宽度，
    避免数字跳动时整行抖动。
13. **杂项修复**：Skills 搜索时不再按 dormancy 分组重排（`ChatInput.buildSlashCommandLayout`
    多一个 `query` 参数）；目录选择器拖拽到组件外不再关闭、导航中禁用目录选择；模型
    provider 选择器在 IME Escape 时保留；provider 登录反馈本地化（i18n key 见下）；
    侧栏空项目组显示「Pin to keep」；archive 折叠时空标签不再显示。
14. **PWA manifest**：0.13→0.15 把 `app/manifest.ts` 换成 `app/manifest.webmanifest/route.ts`，
    并给 `<link rel="manifest">` 加 `crossOrigin="use-credentials"`。pi-star 的 manifest 是
    Rust 路由（`routes/misc.rs::manifest`），只需在 `ui/index.html` 的 link 上加
    `crossorigin="use-credentials"`；顺带把该路由的 content type 改成
    `application/manifest+json`（现在走 `no_store(json!())`，是 `application/json`）。

新增 i18n key（en / zh-CN / zh-TW 各一份）：`sideChat.*`、`chat.commandSide`、
`chat.askInSideChat`、`chat.sideChat*`、`chat.selectionActions`、`chat.modelScopeAll`、
`chat.modelScopeScoped`、`chat.selectModel`、`chat.switchingModel`、`files.viewAsTree`、
`files.viewAsList`、`settings.backTo`、`sidebar.pinToKeep`、`sessionPanel.*`、`models.serverError`
等。pi-star 的 i18n 本地改动较大（品牌、桌面文案），建议按 key 合并而不是整文件覆盖。

## B. 需要 Rust 后端配套

### 1. 模型 API：`providerName` / `isScoped` / `?scope=all`

上游 `f6c8699`、`14c0c94` #1503。

- `GET /api/models` 的 `modelList[]` 增加 `providerName`（显示名，取 runtime provider 的
  `name`，models.json 里也支持 `name`），并返回 `isScoped`。
- 新增 `?scope=all`：忽略 `enabledModels`，返回全部可用模型（缓存键要区分 `cwd#all`）。
  客户端选「all」或当前选中模型不在 scoped 列表时懒加载。
- `GET /api/auth/providers` 增加 `providerNames`（所有 runtime provider，含没有聊天模型的）。
- `enabled-models`：provider 的 `name` 用显示名；`stalePatterns` 改为「匹配不到任何可用模型」
  （`7977daf` 删除了 `known` 概念，登出 provider 的条目也算 stale，`prune` 会清掉）。

pi-star 现状：`crates/pi-star-core/src/models.rs` 的 `ModelListItem` 只有
`id/name/provider(/input)`，排序是 `provider + name`（上游是 `orderSelectorModels`）；
`routes/settings.rs::enabled_models_view` 的 provider `name` 直接等于 id，
`stalePatterns` 恒为 `[]`，没有 pins。做这一项时顺带把视图补齐，客户端面板才能完整。

### 2. 运行中切换模型

`7a815d1` #1527。客户端只改 `hooks/useAgentSession.ts`：运行中（`agentRunningRef` 或
`bashRunningRef`）不要 `loadSession()`（会把流里的消息换掉），改为读 `/api/agent/:id` 的
live state 同步模型/thinking，运行结束后再以文件为准。pi-star 已有 `syncLiveModel` 和
`agentStatusUrl`，这段可以几乎原样落。

Rust 侧：`POST /api/agent/:id` 的 `set_model` 现在直接透传给 RPC/QuickPI，未见运行中拒绝；
需要实测两点：pi 的 `--mode rpc` 在 run 中接受 `set_model`；QuickPI 的 agent loop
在每次请求时读当前模型。两者都通过就能启用，不需要新接口。

### 3. Windows 终端 shell

`fff941a` #1508。pi-web 在 Windows 上优先用 pi `getPowerShellConfig()` 解析出的 PowerShell
（PowerShell 7 → Windows PowerShell，保留 Store 的 WindowsApps 别名），失败才回退
`ComSpec`/cmd。pi-star 的 `crates/pi-star-core/src/terminal.rs` 目前是「`SHELL` 环境变量 →
Windows 的 `powershell.exe` → `/bin/sh`」，既没有 PowerShell 7 优先，也没有 `where` 探测和
cmd 回退（`SHELL` 若指向 Git Bash 会直接用它）。可以按上游顺序重写这段探测，不必依赖 pi 的
JS API。

### 4. 子代理

- `6fbb36b` #1491：`get_subagent_result` 找不到 id 时，从本会话最近的 tool result
  `details` 里列出最多 10 个 `sessionId: description`。pi-star 的
  `agent-extension/subagent.js` 与上游结构一致，可直接搬。
- `98ad390` #1473（**暂缓**）：上游在「子会话自己的一轮对话结束」时读文件、按最后一条
  assistant 的 stop reason 写 `completed/aborted/failed`，用于修复重启切断后 run 永远停在
  `running/queued`。pi-star 目前 RPC 子代理由 `agent-extension/subagent.js` 直接 spawn，
  既不写 `pi-star:subagent` 元数据也不写 `pi-star:subagent-status`（QuickPI 只在元数据里写
  `running`），而且 pi-star 的子代理面板仍是只读的 `SubagentViewer`，用户无法「在子会话里
  发一轮」——该场景不存在。等子代理运行期生命周期补齐或有可交互面板时再做。
- `lib/subagent-extension.ts` 在 0.15 改为从 `typebox` 取 `Type`（pi 1.5），pi-star 该文件
  不在客户端同步范围。agent 侧的 `agent-extension/` 用的是普通 JSON Schema，不受 pi-schema
  校验切换影响。

### 5. 工具顺序与 prompt cache

`c319c85` #1481（**暂缓**）。`resolveActiveToolNames()` 现在按「`carry` 的顺序」输出：先保留
transcript 里记录的（且仍被选中的编码工具）、再追加新选的，而不是 `selected` 在前。pi 按这个
顺序声明工具，顺序变了就重写 `<tools>` 段、丢失 provider 的 prompt cache。pi-star 的 RPC
后端把客户端算好的 `toolNames` 直接传给扩展，顺序不经过服务端，等价改法要在客户端
`tool-presets`/`set_tools` 路径上做，收益只是缓存命中，暂缓。

### 6. 通知只响一次

`5f31fb6` #1515。页面自己的事件流会先弹一个通知，随后同一次完成的 Web Push 再弹一个
（同 tag + `renotify` 又响一次）。上游给通知 data 加 `shownAt`，sw 收到 push 时查同 tag
通知：10s 内的视为同一次完成，`renotify: false` 静默替换。pi-star 的 push 发送在 Rust
（`crates/pi-star-core/src/push.rs`），`ui/public/sw.js` 是同步过来的；需要两边一起改：
前端通知 data 带 `shownAt`，sw 加 `hasRecentNotification()`，Rust 发送端保持 tag 一致即可。

### 7. 已登出 provider 的 enabledModels

`7977daf` #1529，见 B.1 的 `prune/stale` 部分；pi-star 的简化视图没有 `known` 概念，
实现时直接按「匹配不到可用模型即 stale」即可，不需要迁移旧语义。

## C. Side chats（`/side`）专题

上游 `3bad742` #1469（ADR `docs/adr/0007-side-sessions.md`），后续 `5644bcf` #1512（标签随主
会话恢复）、`502cc16` #1507（Agents 面板删除）、`48a158b`（删除确认行高）、`6d0946b`
（引用弹窗改为「侧聊提问」）。这是 0.13→0.15 唯一的大功能，建议单独立项。

数据模型：

- 侧聊就是「侧栏 Fork 的副本」：同一份 `forkSessionBranch` 复制逻辑 + `POST
  /api/sessions/[id]/fork` 的 `{side:true,name?}`。
- 复制出的文件第 2 行写 `pi-web:side` custom entry
  （`{version:1,parentSessionId,createdAt}`），并把原第一条 entry 的 `parentId` 链到它下面；
  末尾追加一条 `custom_message`（`customType: pi-web:side-boundary`, `display:false`）作为
  隐藏边界；边界前再写一次工具 pin（`pi-web:tool-selection`），防止父会话别的分支上的 pin
  丢失导致侧聊工具放大。
- 关系是 `{kind:"side",parentSessionId}`，和 subagent 一样隐藏：不出侧栏行、计入 Agents
  徽标、跟随父会话的 pin/archive、随父会话删除、可单独删除。
- 统计只算 `createdAt` 之后的 entry（`sideOwnEntries()`），否则父会话的用量会被重复计一次；
  搜索跳过侧聊；fork/clone 拒绝侧聊（`side` refusal）。
- 工具：父会话的工具 ∩ `SIDE_TOOLS`（`read, bash, powershell, grep, find, ls`），作为 pi 的
  allow-list，扩展/MCP/Code mode/子代理工具都不注册；Chat-only 父会话保持无工具。
- 客户端：`/side` 是 builtin slash command（流式中也可用），`ChatInput` 增加侧聊按钮，
  `ChatWindow` 把边界消息渲染成分隔线，右侧面板的 `SessionChatPanel` 复用 `ChatWindow`
  （`panel` 模式，不抢全局快捷键），`side-tab-state.ts` 按主会话把侧聊标签存 sessionStorage，
  `AgentSessionPanel` 增加「New side chat」和删除，`SessionChatPanel` 取代了
  `SubagentViewer`（子代理也变成可交互的 chat 面板）。

pi-star 落地要点：

1. `SessionRelation` 增加 `Side` 变体（`crates/pi-star-core/src/session.rs`），
   `SessionInfo` 增加该关系；`info()` 里识别 `pi-web:side`。
2. **摘要索引要注意**：`session_index.rs` 在 summary 模式下走
   `read_header_only_info()`，只读第一行 header，看不到第 2 行的 side entry（现有 subagent
   关系也有同样问题，靠 `details_pending` 后补）。上游的做法是把 side entry 写在第 2 行并用
   「有界头部读取」；pi-star 需要把 `read_header_only_info` 扩成读前 N 行，或者让侧聊在列表
   摘要里先按 `parentSession` 当 fork、详情加载后再纠正。索引里缓存的是整个 `SessionInfo`，
   加字段/枚举后要 bump `IndexFile.version`（现在是 1），否则旧缓存反序列化失败或读到旧关系。
3. Fork 路由：`routes/sessions.rs` 有两套（活动会话走 pi RPC 的 `fork`，否则 Rust 自己复制）。
   两套都要支持 `side:true`：复制后重写文件（第 2 行 metadata、边界 entry、工具 pin），
   并且不能对运行中的父会话抢写——上游就是在文件层面复制、从不触碰运行中的 wrapper。
4. 会话读取/统计/删除/搜索：`GET /api/sessions/:id` 的 relation、`compute_stats`/
   `total_active_ms` 用 own entries、`session-delete` 的父子折叠、`sessions/search` 过滤。
5. Agent 打开：RPC 后端在 `spawn pi --mode rpc` 时已经能传 `--tools <csv>`（pi-star
   `pi_rpc.rs::open_path` 已有该分支），正好是侧聊需要的 allow-list；需要从会话文件里算
   `pin ?? 记录的工具` ∩ `SIDE_TOOLS` 再传。QuickPI 后端需要在打开会话时设置同样的工具集，
   并拒绝 `set_tools`/`navigate_tree` 把工具加回来。
6. 客户端按文件搬 A 组之外的那些：`session-family.ts` 的 `side`/`isHiddenRelation`/
   `sideChatTitle`、`types.ts`、`side-chat-client.ts`、`side-tab-state.ts`、
   `SessionChatPanel.tsx`、`AgentSessionPanel.tsx`、`TabBar.tsx`、`SessionSidebar.tsx`、
   `ChatWindow.tsx`、`ChatInput.tsx`、`useAgentSession.ts`、`session-stats-format.ts`。
   这部分改动横跨 16 个文件，和本地改造（i18n、AppShell 后端选择器）会冲突，建议单独分支做。

## D. 不适用

- **Docker**（`e97d00b`、`aa4be54`）、**Next 16.4.4**（`ad1b381`）：pi-star 是 Vite + Axum +
  Tauri，没有对应物。
- **共享 model runtime 一小时 TTL**（`15c52bb`）：Node 进程内模型运行时；pi-star 的模型目录
  是 Rust 自己缓存（5s）和 `models.dev` 刷新，语义不同。
- **导出 HTML 补丁删除**（`1fbf6c6`）：pi 1.5.0 的模板改成迭代遍历，不再栈溢出。pi-star
  优先用 `pi --export`，会随 pi 升级自动受益；Rust 的简化导出没有这段补丁，无需动作。
- **`lib/extension-ui-theme.ts` 服务端一半**：需要进程内执行 pi 的 TS 扩展；pi-star 的
  `docs/status.zh-CN.md` 已把「Node/TS 扩展执行」列为运行时边界。客户端配色（A.11）可以先上。

## pi-web 0.25.0 批次（已完成）

从 pi-web `v0.25.0`（2026-12-24）移植，接在 `f3cd006` 的 0.24 批次之后：

- **KaTeX 懒加载与行内数学修复**（`b3b4e4b5`、`5f5bfbaa`）：`rehype-katex` 改为动态分块，首次渲染公式时加载
  （`ui/src/lib/markdown.ts` 的 `loadKatex` / `rehypeMath`，`ui/src/hooks/useMathPlugins.ts`），
  并更新 Markdown 与小地图调用方；行内 `\(…\)` 规范化现在单次线性保护真正的 Markdown 链接目标、URL
  和原始 HTML 标签，含链接的行仍会转换数学。
- **语言包按需加载**（`68d406da`）：`ui/src/lib/i18n/locales.ts` 用动态 import 加载非英语语言包，首包只含
  英语；`useI18n.tsx` 让 locale 与消息包一起切换，首页通过 `waitForLocale` 等读者语言包就绪，不再先显示
  英语。`registry.ts` 保留为测试用同步注册表。
- **Android 返回键关闭浮层**（`c1c21b8d`）：`hooks/useBackToClose.ts` 在粗指针设备上用 `CloseWatcher`，
  接入移动端侧栏抽屉与产物面板、`BarMenu`、`SidebarMenu` 底部面板、`DirectoryPicker` 及其新建弹窗、
  `ProjectTrustDialog`、`ProjectSettingsDialog`、`SubagentDialog`、`SettingsPanel` 手机层级（含
  `atEntryLevel` 跟踪）、`ModelsConfig` 添加/详情步骤、`QuickOpen`、`CommandPalette`、`ShortcutHelp`
  与 `FindBar`。
- **Toast 关闭与计时修正**（`0afdec38`、`cb7ab4ae`）：通知队列拆到 `lib/notice-queue.ts` 与
  `hooks/useNoticeQueue.ts`；每条 Toast 增加 `×`，关闭只把该条标记为退出且不重置剩余最旧倒计时，
  退场使用独立计时器；页面隐藏时暂停倒计时（`usePageHidden`），点击文本产生的焦点不再留住提示。

本地差异：pi-star 使用自己的 `BarMenu` 及额外浮层（QuickOpen、FindBar 等），所以 Back hook 接入这些
组件，而不是逐文件照搬上游；`registry.ts` 保留给同步测试。文档与现有测试已更新
（`docs/agents/i18n.md`、`chat.md`、`chrome.md`、`ui/UPSTREAM.md`）。

0.25 中需要 Rust / 后端配合的部分也已落地：

- **文件名自然排序**（`3867e832`）：Rust 目录列表与 UI 文件搜索树按数字和大小写不敏感方式比较名称
  （`compare_file_names` / `compareFileNames`），比较相等时按码位兜底。
- **条目标签**（`066c1577`）：`GET /api/sessions/{id}` 解析 pi 的 label 条目并返回 `labels`；
  对话、小地图目录与分支面板显示标签（工具结果的标签归到发起调用的助手卡片），视图缓存也保存标签。
- **长会话深处搜索命中**（`84d9074e`）：`/context` 接受 `through=<entry>`，从旧页游标向上直接到达
  命中条目，不受普通窗口上限限制；命中在另一分支时返回 `context: null`（`branch_holds`）。
- **其他标签页删除会话**（`36547760`）：进程内记住已删除的会话 id，其 agent 通道返回一次
  `session_ended`；页面离开已删除会话，回到新输入框并带走已输入草稿。
- **工具输出增量与重复内容**（`e67ea2be`、`cb9f708f`）：stream bus 为 agent 订阅协商
  `outputDeltas`，Rust 按订阅发送变化，UI 还原完整 partial result；浏览器副本去掉截断副本和
  已有 `patch` 时的重复 `diff`（`tool_result_display.rs`），覆盖历史读取与实时事件。
- **移回与停止带回排队图片**（`e61e4d90`）：两个引擎都会把排队引导/后续消息的图片随文本返回，
  包括压缩期间暂存的提示。
- **空白试探提示**（`7609ffa5`）：空白用户提示紧跟空 `stop` 回复时，从上下文、轮次计数、标题与
  实时 `message_end` 处理中排除；有真实回答的空白提示仍隐藏保留。
- **通知失败状态**（`4d973f20`）：引擎在结束事件上标记 `failed: true`，页面使用侧栏会话标题并以
  “任务因错误中止。”作为正文；pi-star 没有服务端 Web Push 层，因此只覆盖页面浏览器通知。

本地差异：这些能力由 Rust 实现（stream bus 按订阅计算增量、环形缓冲保留全量事件、agent 流上的
`session_ended`、`session::entry_labels()`）；上游的 SSE `?outputDeltas=1` 参数和服务端
`lib/entry-labels.ts` 在 pi-star 没有直接对应物。细节见 `docs/agents/` 与 `ui/UPSTREAM.md`。

## pi 1.10.0 → 1.11.0（已完成）

pi-web 0.24.1 依赖 pi 1.11.0；pi-star 现在同样打包 **pi 1.11.0**（改了 pins 文件并重新生成模型目录：
43 个 provider、1752 个对话模型，比 1.10.0 多 59 条）。

对 staged 的 1.11.0 运行时核对过的内容：

- RPC：`docs/rpc.md` 与 1.10.0 逐字节一致，`crates/pi-star/src/pi_rpc.rs` 无需改动。
- pi-star 使用的命令行参数（`--mode`、`--session`、`--session-id`、`--tools`、`--name`、`--model`、
  `--thinking`、`--extension`、`--append-system-prompt`、`--no-skills`、`--no-extensions`、`--no-mcp`）
  全部仍在。
- `engines.node >= 22.19.0` — 内置 Node 22.20.0 满足要求。

涉及 pi-star 的版本变化：

- **文件路径不再带前导 `@`**：pi 1.11 的文件工具按原样使用路径；pi-star 的输入框现在插入普通或
  带引号的路径（`lib/file-fuzzy.ts` 的 `pathText()`），选完目录或退格回已选文件时菜单仍能继续
  （`nextAtQuery()`），QuickPI 的 `path_utils::normalize_tool_path` 也不再剥掉前导 `@`。
- **图片/分类模型覆盖**：`models.json` 里只设置 `imageModelOverrides` 或
  `classifierModelOverrides` 的 provider 现在会被接受。pi-star 的 `model-provider-check.ts`、
  `model-overview.ts` 与 `ModelsConfig.tsx` 已把这两个字段纳入检查与保留范围。
- **provider 默认模型表**：pi-web 登录后的默认模型跟随 pi 1.11 更新的表，包括按账号推荐模型的
  provider；pi-star 登录时不自动写默认模型，因此除重新生成的模型目录外无需移植。

未覆盖：真实 provider 的流式模型回合、会话导出路径、Windows/macOS 安装包；发布前需要实际跑一遍。

## pi 1.9.1 → 1.10.0（已完成）

pi-web 0.22.2 依赖 pi 1.10.0；pi-star 现在同样打包 **pi 1.10.0**（改了 pins 文件并重新生成模型目录：
43 个 provider、1693 个对话模型，比 1.9.1 少 10 条）。

对 staged 的 1.10.0 运行时核对过的内容：

- RPC：`docs/rpc.md` 与 1.9.1 完全一致，`crates/pi-star/src/pi_rpc.rs` 无需改动；实际拉起
  `pi --mode rpc` 会话，`get_state` 返回的字段一致。
- pi-star 使用的命令行参数（`--mode`、`--session`、`--session-id`、`--tools`、`--name`、`--model`、
  `--thinking`、`--extension`、`--append-system-prompt`、`--no-skills`、`--no-extensions`、`--no-mcp`）
  全部仍在。
- 扩展 API：`agent-extension/` 未使用 `codemode` 的 `reachesTools` 破坏性变更，加载扩展的会话没有
  `extension_error`。
- `engines.node >= 22.19.0` — 内置 Node 22.20.0 满足要求。

涉及 pi-star 的版本变化：

- 1.10.0 把正在连接的、带 codemode/deferred 工具的 MCP 服务器当作 pending namespace
  （`pi.registerPendingNamespace()`），codemode 脚本只等待它点名的 namespace。QuickPI 没有 codemode，
  RPC 引擎直接得到 pi 的实现；`agent-extension` 不注册 pending namespace，无需接线。
- 扩展在模型切换后看到的系统提示 `model` 段落已修正；QuickPI 每次运行都用当前模型重新生成提示
  （`harness_backend::build_system_prompt_with`）。
- 通过符号链接（或 Windows 不同大小写）重复的 `AGENTS.md` 已在上游修复；QuickPI 的
  `project_context_files` 也改为按规范化身份去重并补了测试。
- GPT-6.3 Astra、llama.cpp 思考等级与 Qwen Token Plan 修复都在 pi-ai；RPC 引擎随 pi 1.10.0 获得，
  QuickPI 没有 llama.cpp provider，无需额外移植。

未覆盖：真实流式模型回合、会话导出路径、Windows/macOS 安装包；发布前需要实际跑一遍。

## pi 1.8.0 → 1.9.1（已完成）

pi-web 0.22 依赖 pi 1.9.0；pi-star 打包的是更新的补丁版 **pi 1.9.1**。本次升级改了 pins 文件、重跑
`scripts/prepare-pi-runtime.mjs`，并重新生成模型目录
（`node scripts/generate-model-catalog.mjs`：43 个 provider、1703 个对话模型，+59 / −22）。

对 staged 的 1.9.1 运行时核对过的内容：

- RPC：`docs/rpc.md` 的命令集与 1.8.0 完全一致，`crates/pi-star/src/pi_rpc.rs` 无需改动；实际拉起
  `pi --mode rpc` 会话，`get_state` 返回的字段也一致。
- pi-star 使用的命令行参数（`--mode`、`--session`、`--session-id`、`--tools`、`--name`、`--model`、
  `--thinking`、`--extension`、`--append-system-prompt`、`--no-skills`、`--no-extensions`、
  `--no-mcp`）全部仍在。
- 扩展 API：`agent-extension/` 用到的 `session_start`、`agent_start`、`agent_settled`、`turn_end`、
  `message_end`、`tool_call` 事件，以及 `registerTool`、`getActiveTools`、`getAllTools`、
  `sendMessage`、`appendEntry`、`appendUsage`、`registerProvider` 均未变；带扩展启动不会出现
  `extension_error`。
- `engines.node >= 22.19.0`，内置 Node 22.20.0 满足。

与 pi-star 相关的版本差异：

- 1.9.0 重写了 codemode 提示（`api()` 查找、独立的 `codemode` 段落、`inlineBudget` 默认 0）。
  QuickPI 没有 codemode，也会拒绝要求开启它的 profile，因此只有 RPC 引擎受影响，无需移植。
- `getAllTools()` 新增 `outputSchema`（附加字段，pi-star 只读名称与 schema）。
- 模型目录新增 Google AI Ultra 套餐模型、更多 Bedrock 与 Baseten 条目，移除已下线的
  OpenRouter/OpenCode 行；Radius 默认模型改为 `deepseek-v4.1-flash`，`balanced` 已退役。
- 1.9.1 在系统提示里用 `<model>` 段落点名模型，位置在 skills 之后、`cwd` 之前，模型切换只重写这一段：
  `You are powered by the model <name> (id: …, provider: …)`。QuickPI 自己组装提示
  （`crates/pi-star-core/src/prompt.rs`），现在也渲染同一段，`set_model` 会重建它——否则两个引擎
  对模型的描述不一致。

本次未覆盖：真实的模型流式对话、会话导出路径、Windows/macOS 安装包；发版前补跑。

## pi 1.5.0 → 1.6.0（已完成）

pi-web 0.15 依赖 pi 1.5.0；pi-star 现在打包 **pi 1.6.0**（`packaging/pi-runtime.json`）。本次升级
只改 pins、重跑 `scripts/prepare-pi-runtime.mjs`（顺带修了 `--node` 指向输出目录内文件时的
`cpSync` 报错）；Release 工作流以该文件做 `pi-runtime` 缓存键，版本一改缓存自动失效。

已用暂存后的 1.6.0 运行时验证：

- `agent-extension/` 在 `pi --mode rpc` 下的宿主命令：`get_tools`、`get_system_prompt`、
  `get_context_usage`、`set_tools`、`reload`（含 reload 后控制通道重连）。
- pi-star 发送的 RPC 命令：`get_state`、`get_messages`、`get_entries`、`get_session_stats`、
  `get_last_assistant_text`、`set_session_name`，响应结构未变。
- 读取 pi-star/QuickPI 写出的既有 session v3 文件（含自定义 entry）。
- 加载真实的 `~/.pi/agent` 配置：59 个可用模型、当前模型与 thinking levels。

本次未覆盖：真实的模型流式对话、会话导出路径、Windows/macOS 安装包；发版前需手工跑一遍。

与 pi-star 相关的版本差异：

- 1.5 起工具参数校验改由 pi-schema 负责。`agent-extension/` 的工具都是普通 JSON Schema，
  不依赖 TypeBox 专有特性，因此不受影响。
- 1.5.1 起关闭全部工具时，OpenAI 兼容请求不再发送 `"tools": []`。pi-star 的 Rust provider
  自己序列化请求，只影响内置 CLI 路径。
- `agent_settled` 增加 `aborted`（`pi_rpc.rs` 已处理）；RPC
  `new_session`/`switch_session`/`fork` 不再重复执行 `session_start`，但会转发扩展产生的
  `entry_appended` 等事件（纯增量）。
- 1.6.0 起扩展的 `render()` 返回 `readonly string[]` 并复用缓存容器；`agent-extension/` 没有
  注册 TUI 渲染器，不受影响。
- pi 1.5+ 把 MCP OAuth 默认改为 `clientRegistration: "auto"` / CIMD。pi-star 的 Rust 登录
  始终走动态注册，服务器没有 registration endpoint 时会报错；该差异早于本次升级，单独跟进。
- 侧聊本身**不要求**升级 pi：它用到的 `getCurrentTools` 在 1.4.0 就有。

## 同步流程建议

1. 先做 A 组（纯前端），按文件从 `v0.15.0` 取，重新套本地改造；每批跑
   `npm run typecheck && npm test`（pi-star 已迁移 178 个客户端测试，A 组的新测试也能直接搬：
   `AppShell.favicon-badge.test.mjs`、`AppShell.side-tabs.test.mjs`、`ModelSelector.test.mjs`、
   `ModelsConfig.test.mjs`、`panel-tab-order.test.mjs`、`favicon-badge.test.mjs`、
   `html-sandbox-polyfill.test.mjs`、`side-tab-state.test.mjs`、`settings` 相关测试等）。
2. 再做 B 组（后端小改），先补模型 API 的三个字段，再做运行中切模型和 Windows 终端。
3. Side chats 单独立项，按「文件层 → 只读展示 → 交互面板」拆三个阶段，每阶段都能独立验收。
4. 建议给 `scripts/sync-ui-from-pi-web.mjs` 加两个能力：`--report`（只列出与目标版本的差异
   文件，不写盘）和把上游 tag 写进 `ui/UPSTREAM.md`（现在只记录模块数量，看不出基线版本）。

## 附：0.13 → 0.15 提交索引

```
2621aa1 fix(directory-picker)      f07f368 feat(file-viewer) 散文换行
98ad390 fix(subagents) 收敛切断     c319c85 fix(tools) 工具顺序
0b1eeff feat(tab) favicon 徽标      cb3cebe fix(chat) 窄屏操作按钮
b54a63d fix(pwa) manifest 凭据      e97d00b feat: docker
15c52bb fix(models) runtime TTL    2b7c403 fix(sidebar) 空组 pin
6fbb36b fix(subagents) 候选列表     3bad742 feat(side) 侧聊
6d0946b feat(chat) 引用只插文本      5269cb0 fix HTML 沙箱 storage
6265065 / 4bb6d2f models 本地化     7b5cd68 fix(chat) skill 排序
2251c3f feat(files) changes 树        c2ef9a5 fix(files) 导航中禁用选择
c6789c5 fix(models) IME              b25fa0a fix(chat) 自定义消息布局
14c0c94 feat(models) scoped/all      b12b908 fix(sidebar) archive 标签
fff941a fix(terminal) PowerShell     502cc16 feat(sidebar) 删除侧聊
ff8de36 chore(deps) pi 1.5.0         ad1b381 chore(deps) Next 16.4.4
57078bb feat(mobile) 触控/Agents      9afc508 feat(settings) 手机逐级
1420b81 feat(settings) 滑动动画       48a158b fix(agents) 行高
1615347 fix(settings) 窄窗保持 section 1fbf6c6 fix(export) 删补丁
da6d538 feat(extensions) 调色板      5e0e47f feat(files) 标签拖拽
f6c8699 feat(models) provider 名称    8d2fb36 fix(chat) 粘贴
5f31fb6 fix(notifications) 去重       5644bcf feat(side) 标签恢复
6386fa4 feat(models) 模型排序         79425f8 fix(chat) 流式指标
797d94b fix(auth) OAuth device ID    7a815d1 feat(chat) 运行中切模型
7977daf fix(models) 登出 provider
```

## 移植状态（本次）

已按 A + B 落地（侧聊 C 不做）：

- **A 组全部**：标签拖拽排序、favicon 未读徽标、引用只插选中文本（保留「在新对话询问」）、
  Git changes 列表/树、散文默认换行、HTML 预览 storage shim、手机端触控尺寸与 Agents 按钮、
  手机 Settings 三级导航/系统 Back/动画、模型面板排序、自定义消息 TUI 文本布局、
  `AnsiText` 调色板、流式 token/t-s 指示、窄屏操作按钮与 composer 图标化、粘贴恢复、
  通知去重、PWA manifest 凭据、侧栏空项目组 Pin、目录选择器/Skills 排序等修复。
- **B 组**：`/api/models` 的 `providerName`/`isScoped`/`?scope=all`、`/api/auth/providers`
  的 `providerNames` 与显示名、enabled-models 的 `stalePatterns`/`thinkingPin`/`kind` 与
  `prune`、运行中切模型（客户端 + 现有 Rust 透传）、Windows 终端 PowerShell 优先、
  子代理候选列表、通知 `shownAt` 去重、manifest 的 `application/manifest+json`。
- **侧聊不识别**：pi-star 不创建也不识别 `pi-web:side`，pi-web 创建的 `Side chat` 会按普通 fork 处理；
  `/side`、`SessionChatPanel`、侧聊标签等创建/交互 UI 未移植。
- **暂缓**：`98ad390` 子代理 run 收敛（pi-star 没有可交互的子会话，见 B.4）、`c319c85`
  工具顺序（客户端路径，收益是 prompt cache，见 B.5）。
- **pi 升级**：已完成，`packaging/pi-runtime.json` 固定 pi 1.6.0。本次移植本身不依赖它：
  侧聊没做，`getCurrentTools` 之外用到的都是 pi-star 自己实现的 Rust 路径。

重新同步时的本地差异见 [`ui/UPSTREAM.md`](../ui/UPSTREAM.md)。


## pi-web 0.16–0.18 第一批（已完成）

0.16–0.18 中风险最低的一批已落地：

- **单文件 100MB 上传**：取消 `MAX_UPLOAD_FILE_BYTES`，请求总量仍为 100MB。
- **草稿跨刷新**：`lib/draft-store.ts` 通过 `pi-star:draft:<session id>` 持久化未发送文本。
- **项目子进程环境清洗**：git、npm、git clone 和 QuickPI shell 在启动前去掉宿主密钥与
  `PORT`/`NODE_ENV`/`NEXT_*`。
- **文件/聊天小修复**：UTF-16 BOM 预览、字节范围边界、带引号空 CSV 记录、MIME 白名单、
  Markdown 流式引用定义/fence 关闭、回复里的 ANSI 转义、`path:12-34` 链接。

第二批也已落地：

- 会话搜索支持多词（含引号短语）、结果带项目名、按 size/mtime 缓存未变会话，并按字符
  安全截取；
- missing-folder 横幅可把整份会话 Fork 到另一个已存在文件夹；
- 运行中发送的用户消息在 run 结束前拿到 entry id，New session 立即可用；
- 工具结束结果先留在卡片上，等规范 tool-result 消息到达再替换；
- 终端回放不再把 xterm 的应答发给 shell，同时新 shell 首次连接仍会应答启动查询；
- 远离视口的聊天行跳过布局，引用弹窗独立持有状态，长会话里的选择/复制保持流畅。

仍未做：后台子代理报告 steer、PlantUML、Agents 条。取舍理由见本轮评审记录，不再扩展这份
0.13→0.15 文档。

## pi-web 0.19–0.21 第一批（已完成）

`v0.21.0` 中风险最低的一批已落地（侧聊和 Web cards 仍未做）：

- 项目 ⋯ 菜单在“归档 7 天前”旁新增 **归档全部会话**（`familiesToArchive(..., "all")`）；
- 输入框最高为视口的 30%、最低 200px；视口变矮或窗口变高时会重新测量；
- 桌面端页面加载后只把光标放进主输入框一次（粗指针设备、焦点已移动时不抢）；
- read/edit/write/ls 工具卡头部把 home 目录显示为 `~`（Windows 的 `C:\Users\…` 也支持）；
- 引用、列表、表格用 `dir="auto"` 各自定向，正文用 `unicode-bidi: plaintext`，代码、公式和
  裸 URL 保持 LTR，波斯语/阿拉伯语回复方向正确；草稿输入框也是 `dir="auto"`；
- 引用会话的标题同时去掉反引号，避免奇数个反引号把下一个引用包进代码段；
- 本地文件链接识别 `#L42`、`#L10-L20`、`#L10-20`（合法的冒号后缀优先），裸文件名
  `app.ts:42` 能通过 sanitizer 并在应用内打开；
- 读取 `mcp.json` 时去掉一个前导 UTF-8 BOM（其余仍按严格 JSON），解析失败不再回显文件内容；
- 同一次上传里同一文件的两个拼写（大小写不敏感磁盘上的 `a.txt` 与 `A.txt`）报
  “Already exists”，不再覆盖先写入的那份；
- 目录选择器打开时的旧列表晚到，不再覆盖用户已输入的路径，且只有最新一次列表生效；
- Web 登录页密码框新增眼睛按钮（“显示/隐藏密码”），手机上点击不丢焦点和键盘；眼睛图标
  与设置里的密钥输入共用；
- 设置 › Chat 用开关编辑 pi 的内置工具（`read`、`grep`、`find`、`ls`、`edit`、`write`、
  `bash`）到全局 `defaultTools`（上游 0.14 的 `4ce18f38`），保留 Code mode、扩展工具和
  修饰条目；
- 设置 › Chat 保存 pi 的全局 `httpProxy`（上游 0.19 的 `46ae7469`）：HTTP、HTTPS 或
  SOCKS5 代理地址，同时作用于 Rust 客户端与 `pi` 子进程，环境变量仍按协议优先；
- 文件查看器与 Git 面板的 diff 增加 GitHub Desktop 风格的“变更选项”：可隐藏空白改动
  （`git diff -w`，并复用上游 `1cea5e8d` 的并排 diff），手动选择单栏或并排。并排复用同一份
  配对行与单栏高亮计划，跨行字符串/注释只 tokenize 一次。

### 文件就地编辑（本地实现，参考 pi-web ADR 0009）

pi-star 的编辑器把 ADR 0009 当作参考，而不是规范：一个已有文本文件、一次保存、无合并视图，
但采用 pi-star 自己的限制：上限 4 MiB；工程外文件确认后可编辑（符号链接和 `.git` 仍拒绝）；
允许换行混用并统一保存为原文件的多数换行；使用 CodeMirror 6（按需加载，textarea 回退）而
不是纯 textarea。保存后留在编辑器，并以新的 sha256 作为下次保存的基线；磁盘上已变化的文件
返回 409，只提供 Reload / Copy text，不做合并。并发也是 pi-star 自己的决策：编辑器和 Agent
各自独立加锁，在线编辑不会暂停或让 Agent 的写入失败；只在编辑器里提示 Agent 正在运行，真
冲突由用户处理。见 `openspec/changes/in-place-file-editing/`。

同一窗口内未采用：多词 `#` 会话搜索（pi-star 的 token 到空白即止，后出现的 `#` 本来就会开始
自己的查询）、韩语、文件标签保活性能项与 Web cards（ADR 0008）。
