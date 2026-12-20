# Proposal

## Why

pi-star 已经把一个完整的编码环放进了一个窗口：Agent 改代码、看 diff、跑测试、开终端。但这条环
在最后一步断掉——**看运行结果**。Web 开发要切到浏览器看页面，API 要切出去用 curl/Postman，
数据库要开一个 DB 客户端，测试报告要滚回去翻终端输出。pi-star 自己就有 `task` 运行器、PTY、
文件/Git/会话 API，完全有条件把这几种结果留在窗口里。

但不是所有结果都能内嵌，这是本变更要正视的第一件事：

- Web 页面、HTTP 响应、SQL 查询结果、机器可读的测试报告（JUnit/TAP/JSON）**可以**内嵌；
- 原生桌面 GUI、Electron/Tauri 应用、移动模拟器、真机、需要摄像头的页面、各种硬件调试**不可以**，
  它们只能“在外部打开 + 在窗口里看日志”。

更关键的是：**URL 和端口属于 pi-star 服务进程所在的那台机器，不属于浏览器**。桌面版两者同机，
iframe 直连就行；远程/LAN/手机访问时，浏览器在另一台机器上，`localhost:5173` 指向用户自己的电脑，
只有服务端代理才有意义。这个事实决定了整个架构必须由服务端持有“预览目标”，而不是前端记住一个 URL。

## What Changes

- **一个项目级的“运行目标”注册表**：`preview` 目标有 web / http / db / report 四类，来源可以是
  正在运行的任务、终端输出、项目扫描或手动输入；服务端负责探活（状态码、标题、是否允许被框住），
  并通过现有的 stream bus 新增 `preview:<projectKey>` 通道推送状态变化。
- **Web 预览**：新增主视图里的 `preview` 工作区，内部是一条**混合类型的标签条**（web / http /
  data / report，每个标签是“一个要看的结果”，状态按项目保存）；直接 iframe（桌面同机）与代理两种模式。
  代理跑在**独立 origin**（独立 loopback 端口），负责剥掉 `X-Frame-Options`、转发 WebSocket(HMR)、
  按目标维护 cookie、改写重定向；远程/单端口场景退化为沙箱化的能力 URL。附设备尺寸、刷新、
  外部打开，以及代理模式下的 console/error 抽屉。
- **HTTP 控制台**：直接读项目里已有的 `.http`/`.rest` 文件（VS Code REST Client 格式），由服务端
  发请求、展示响应；变量来自 `.env`，密钥不出服务端。
- **SQLite 数据浏览**：只读直连（`rusqlite` bundled），对象树 + 行浏览 + SQL 查询。只读是硬约束：
  连接级 + `query_only` + 语句级三重限制，行数/单元格/超时都有上限。Postgres 暂缓。
- **报告面板**：只读工具已经写出来的 JUnit / TAP / Vitest-JSON 报告，失败项可跳到 `file:line`，
  并与同一任务上一次运行对比。不发明自己的测试格式，也不做测试运行器。
- **入口**：终端和 Agent 任务输出里的 loopback URL 变成可点击的“在预览中打开”；
  Run 菜单跑完之后给一个同一入口。`preview` 先作为主视图的第 6 个标签（M1 已实现），
  右侧 dock 的第四种视图（与 code/git/terminal 同构）留待后续；左侧栏只放导航，不加预览。
- **明确不做**：内嵌 Chromium、窗口截图、iOS/Android 模拟器、原生 GUI 识别、成为 Postman 或
  数据库管理工具。不可内嵌的场景只提供“用系统浏览器/客户端打开 + 在窗口里看日志”。

## Capabilities

### New Capabilities

- `preview-targets`：项目级运行目标注册表、发现（运行输出 / 终端 URL / 扫描 / 手动）、探活、
  状态通道、跨项目隔离与生命周期。
- `preview-web`：直接 iframe 与独立 origin 代理两种渲染模式，HMR/WebSocket、cookie、重定向、
  frame 限制的绕过与沙箱退化，设备尺寸、刷新、外部打开、console 抽屉。
- `preview-http`（暂缓）：`.http` 文件解析与变量替换、服务端发请求、响应渲染、历史与 SSRF 限制。
- `preview-sqlite`：SQLite 只读连接、schema 树、分页浏览、查询执行与结果网格、
  只读与资源上限的强制（Postgres 暂缓）。
- `preview-reports`：JUnit/TAP/JSON 报告发现与解析、汇总视图、失败项跳转、与上次运行对比。

### Modified Capabilities

- `project-tasks`：任务运行（Agent task 环 + 终端 Run 菜单）的 URL 发现结果要能一键进入预览；
  运行记录与预览目标共享同一套 id/cwd 语义。
- `terminal`：终端输出里的 loopback URL 可点击；不改变 PTY/分屏/编码语义。
- `desktop`：桌面壳继续零 IPC；预览的“外部打开”走既有系统浏览器逻辑，不新增 Tauri 权限。

## Impact

- 新增 `crates/pi-star/src/preview/`（目标模型、探活、header 规则、代理 listener）与
  `crates/pi-star/src/routes/preview.rs`；`AppState` 增加 `previews: Arc<PreviewRegistry>`。
- 代理是**每个目标一个独立的 loopback listener**（ephemeral 端口，由 `/api/previews` 下发；
  不能用固定 30152——开发时 Vite 服务占着它），只带目标上下文和登录校验，不挂主路由；
  需要 `tokio-tungstenite`（WS 隧道；原为 dev-dependency，转为常规依赖）与后续的 `rusqlite`（bundled）。
- 新增 `crates/pi-star/src/sqlite/` 与 `routes/sqlite.rs`（SQLite）；`.http` 控制台和报告解析暂缓，
  以后 JUnit 用工作区已有的 `quick-xml`，HTTP 用已有 `reqwest`。
- 前端：`ui/src/lib/dock-state.ts`、`code-workspace.ts`（`MainView`）、`AppShell.tsx`、
  `DockNodeView.tsx`、新增 `PreviewWorkspace` 及其状态模块；`project-tasks.ts` 与终端链接入口；
  五套 i18n（约 30 个键）；新增 `docs/agents/preview.md` 并挂到 `AGENTS.md`。
- 安全：预览目标永不与 pi-star 主 origin 同源；代理剥离 pi-star cookie/Authorization；
  请求与数据库默认只允许 loopback/私网；DSN 与 `.env` 值不回传前端。
- 非目标：见上；另不做预览的编辑/热重载注入、截图、录制、跨设备同步。
