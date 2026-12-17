# Design

## Context

### 现状

`preview` 工作区（主视图第 6 个标签与右侧 dock 的第四种视图）已经具备：

- **Web 标签**：服务端探活并决定 `direct` / `auto` / `proxy`；每个目标一个独立 loopback 监听器
  和 origin，支持 root-relative URL、cookie、重定向、WebSocket(HMR) 与 console 注入桥；工具栏有
  设备尺寸预设、刷新、外部打开与 console 抽屉；URL 来自终端/task 输出文本发现与项目历史。
- **SQLite 标签**：发现项目内 SQLite 文件，对象树、Data / Schema / Query 三页、分页/排序/跨列
  搜索/列过滤/列隐藏、单元格检查（JSON/hex/图片 BLOB）、CSV/JSON 导出、SQL 补全与历史、
  `EXPLAIN QUERY PLAN`。默认只读，写操作需要按请求显式解锁；行/单元格/时间都有上限。
- **混合标签模型**：`PreviewTabKind = "web" | "sqlite" | "http" | "report"`，`http` 与 `report`
  已在联合类型中但还没有主体；`+` 菜单与空状态目前只提供 Web 与 SQLite；标签按项目/checkout
  保存在 localStorage，切换只隐藏不卸载。
- **既有设计与约束**：`openspec/changes/app-preview/` 记录了原架构（独立 origin 代理、SSRF 限制、
  只读边界、不发明格式、探测与目标注册表）。其中 `.http` 控制台与 Postgres 被明确暂缓，
  报告（M5）与进程端口发现（M4）尚未实现。`docs/agents/preview.md` 是当前实现的 topic note。

### 参考：VS Code Marketplace 安装量排行

从 Marketplace 扩展查询接口按安装量排序抓取 Top 60，并对“预览 / 数据 / 接口 / 报告”方向补查了
相关插件。与 preview 的关系分三类：

| 插件（示例） | 安装量 | 与 preview 的关系 |
| --- | --- | --- |
| Python / Pylance / Python Debugger / Jupyter / C/C++ / Java / C# / Go / CMake | 1 亿~2.5 亿级 | 无关：语言服务、调试与语言运行时，属于 agent 工具、终端或文件编辑 |
| Live Server | 85M | 相关：静态 HTML/目录实时预览与自动刷新 |
| GitHub Copilot / Copilot Chat | 75M~80M | 无关：Pi Star 本体已围绕 agent 构建 |
| Prettier / ESLint | 54M~74M | 无关：格式化与 lint，属于编辑链路或 agent 工具 |
| GitLens | 54M | 无关：属于 Git workspace |
| Docker / Container Tools | 54M / 20M | 部分借鉴：不做容器管理，只借鉴进程/端口发现与日志可见性 |
| Dev Containers / WSL / Remote - SSH | 39M~43M | 无关：远程开发；pi-web 已覆盖远程访问另一层需求 |
| Code Runner | 43M | 无关：已有 task / terminal / Run 菜单 |
| Rainbow CSV | 25.8M | 相关：CSV/TSV 列着色、过滤、数据浏览 |
| Live Preview (ms-vscode) | 14.3M | 相关：静态站点实时预览 |
| vscode-pdf | 15.0M | 中低：文件查看器已有图片/DOCX/SVG，PDF 可后续补，不在本变更 |
| REST Client / Thunder Client / Postman | 7.8M / 7.8M / 2.8M | 相关但暂缓：`.http` 控制台已有设计，延续 `app-preview` 的暂缓决定 |
| SQLTools / SQLite / SQLite Viewer | 7.3M / 4.9M / 3.9M | 已覆盖且更深：现有 SQLite 标签已包含查询、过滤、BLOB 检查与写解锁 |
| Spreadsheet Viewer / Data Wrangler / Data Preview | 6.9M / 2.5M / 0.8M | 相关：XLSX/CSV 表格查看、列统计与筛选 |
| Test Explorer / 各语言 Test Runner | 高安装量（语言包内） | 相关：测试报告汇总、失败定位与两次运行对比 |
| Live Share | 24.6M | 中低：分享预览不优先，pi-web 已提供 LAN/远程访问 |
| Material Icon Theme / vscode-icons / 主题 / WakaTime | 20M~36M | 无关：外观、图标与统计 |

结论：**preview 下一批能力应聚焦“看运行结果”这一边界**，把榜单中的 Live Server、Rainbow CSV /
表格查看、Test Explorer、日志查看与 REST 控制台映射到现有混合标签模型；语言服务、格式化、
lint、Git、远程开发、主题和协作类插件不进入 preview。

### 当前缺口与候选评估

| 候选能力 | 对标的榜单能力 | 优先级 | 结论 |
| --- | --- | --- | --- |
| 测试报告标签 `report` | Test Explorer / Test Runner | P0 | 本变更实现；模型已预留，纯只读、边界清晰 |
| 数据文件标签 `dataset` | Rainbow CSV / Spreadsheet Viewer / Data Wrangler | P1 | 本变更实现；复用 SQLite 结果网格，需求经榜单验证 |
| 静态站点 Live 预览 | Live Server / Live Preview | P1 | 本变更实现；补齐没有 dev server 的场景 |
| 日志标签 `log` | 日志查看类插件 | P1 | 本变更实现；长任务与日志文件的刚需 |
| 进程→监听端口发现（M4） | Docker / Code Runner 的服务可见性 | P0 | 本变更实现；原有设计中已规划，补足文本规则漏检 |
| 网络面板与 console 增强 | DevTools / 接口与排障 | P2 | 本变更实现；代理已有 HTTP/WS 数据，边界清晰 |
| `.http` 控制台 `http` | REST Client / Thunder Client | 暂缓 | 延续 `app-preview` 暂缓决定；解除时恢复其第 3 节设计 |
| Postgres | SQLTools / Database Client | 暂缓 | 延续暂缓决定 |
| 浏览器元素检查 / 截图 / Agent 读 DOM | Playwright / 视觉回归 | 后续独立变更 | 需要 headless 浏览器，超出当前“给人看”的范围 |
| PDF / Office 文档、SQLite ER 图、OpenAPI / GraphQL 文档 | vscode-pdf / Office Viewer 等 | 后续评估 | 文件查看器已覆盖多数；避免在 preview 造第二套 |
| Docker 容器管理、Live Share、语言服务、格式化、lint、Git、主题 | 见榜单 | 不做 | 属于其他 workspace / agent 能力或产品范围之外 |

## Goals

- 在不改变既有 `web` / `sqlite` 行为与持久化状态的前提下，扩展 preview 的“看结果”能力。
- 所有新能力仍遵守“只读已有文件/进程输出、不发明自有格式、不自动执行测试或构建”的原则。
- 新增读取与展示都有明确的大小、行数、时间上限与项目根访问限制；不向浏览器回传敏感值。
- 保持单一混合标签工作区与项目级状态，新标签的 `+` 入口、空状态、图标与文案和既有标签一致。

## Non-Goals

- 不做 `.http` 控制台与 Postgres（另开变更恢复 `app-preview` 中的设计）。
- 不做代码格式、lint、语言服务、调试器、Git 能力、远程开发、主题或协作。
- 不做 headless 浏览器、页面截图、DOM 检查或自动视觉回归。
- 不做 Docker 容器管理；只吸收“从任务进程发现监听端口”和“看日志”的可见性。
- 不做测试运行器、构建器或文件编辑器；新能力不触发写入。

## 1. 标签模型与通用 UI

### 扩展后的 kind

```ts
type PreviewTabKind = "web" | "sqlite" | "http" | "report" | "dataset" | "log";
```

- `dataset` 是新增的数据文件标签，**不使用 `data`**：旧版本已把 `data` 迁移为 `sqlite`，
  继续保留这个名称会让存储兼容与用户文案重新混淆。
- `log` 是新增的日志查看标签。
- 保持 `http` 在联合类型中（继续暂缓，不提供 `+` 入口与主体；读到旧状态时仍显示占位文案）。
- 扩展 `PreviewTab` 联合类型：
  - `ReportPreviewTab` 已有 `{ kind: "report"; path: string }`，补全字段（如上次对比基线只存在
    前端项目级状态中，不写入报告文件）。
  - 新增 `DatasetPreviewTab`：`{ kind: "dataset"; source: string; sheet?: string }`，`source` 是
    选中的文件路径（空时显示项目内数据文件选择器）；可选 sheet 用于 XLSX/多表视图。
  - 新增 `LogPreviewTab`：`{ kind: "log"; source: "file" | "task"; path: string; runId?: string }`，
    `runId` 指向服务端 task 输出环，`path` 指向项目内日志文件。
- `sanitizePreviewWorkspace()` 必须容忍旧状态、未知字段与旧版 `kind: "data"` 迁移；新标签共享既有
  `MAX_PREVIEW_TABS` 上限与“切换只隐藏不卸载”语义（`PreviewWorkspace` 当前对所有标签用
  `display: none` + `inert`，新标签沿用同一包装层）。

### `+` 菜单、空状态与文案

- `PreviewTabStrip` 的 `NewPreviewKind` 扩展为 `web | sqlite | report | dataset | log | static`，
  菜单项增加：测试报告、数据文件、日志、静态站点（静态站点创建后落到 `web` 标签，见第 4 节）。
- 空状态仍以并行卡片进入；新增能力不应要求用户先输入内容。既有卡片保留，新增入口可与 `+`
  菜单一致。
- 所有新增用户可见文案进入五套 locale（`en`、`zh-CN` 等），状态色只用 `--danger` /
  `--warning` / `--success` token。`PreviewTabStrip` 中按 kind 选择文案时使用
  `Record<X, MessageKey>` 类型映射。
- 标签标题：报告/数据文件/日志默认为文件相对路径或任务名；静态站点沿用 `host[:port][/path]`
  规则（或目标名），不因页面 `<title>` 改标签。

## 2. 测试报告标签（report）

### 发现与解析（服务端）

- **发现**：在允许的项目根内按固定模式扫描已有报告文件，限制深度与数量，跳过依赖/构建目录之外
  仍需扫描的常见输出目录；候选模式包括：
  - JUnit XML：`**/junit*.xml`、`**/test-results/**/*.xml`、`target/nextest/*/junit.xml`
  - TAP：`**/*.tap`
  - Vitest / Jest JSON：`**/test-results*.json`、`**/vitest-results*.json`
  - 具体模式与目录跳过列表写入实现常量，并在 `docs/agents/preview.md` 记录；不跟随项目外路径
    与符号链接逃逸。
- **解析**：
  - JUnit 用工作区已有的 `quick-xml` 流式解析（`testsuites` / `testsuite` / `testcase`，
    `failure` / `error` / `skipped` 子节点）。
  - TAP 用行状态机（`ok` / `not ok` / `# SKIP` / `# TODO` / 计划行）。
  - Vitest / Jest JSON 适配固定 schema（按已知键读取 `testResults` / `assertionResults` 等）。
  - 统一为 `{ suite, name, status, durationMs, file?, line?, message?, stdout? }`，
    并附带汇总计数与文件元信息。畸形文件、未知格式或超大文件返回可展示错误，不崩溃、不猜测。
- **限制**：单文件大小、单报告用例数、响应大小与解析时间都有上限；超限时截断并标记；文件只在
  被请求时读取，不持久化报告内容。

### API

```text
GET  /api/reports/files?cwd=                 -> { files: [{ path, kind, size, modifiedAt }] }
GET  /api/reports?cwd=&path=                 -> { report: { summary, suites, cases, truncated } }
```

路径必须落在允许的项目根内；错误沿用 `{ "error": "..." }` 约定；不返回项目根以外的任何信息。
是否把“上一次运行结果”存服务端由实现决定，默认由前端按项目 + 报告路径保存轻量基线（摘要与
用例状态哈希），不写回报告文件。

### UI（`ReportPreviewTabView`）

- 先显示报告文件选择器（发现列表 + 手动路径），选中后显示：
  - 汇总条：通过 / 失败 / 跳过 / 总耗时（状态色用语义 token）。
  - 失败优先的套件树；用例行展开可见错误消息与 stdout（截断显示）。
  - 点击 `file:line` 打开 Code 视图并定位到对应行；无 `file` 的用例不伪造路径。
  - “与上次对比”标记新增失败、修复与仍失败；首次运行不显示对比。
- 刷新按钮重新读取文件；文件在磁盘变化时可提示重新加载（不自动执行测试）。
- 返回/切换后保留选中报告路径与展开状态（按项目存储轻量 UI 状态）。

## 3. 数据文件标签（dataset）

### 读取（服务端）

- 支持格式：**CSV、TSV、JSONL** 为必须；**XLSX** 作为只读扩展，是否引入解析依赖由任务 0.2
  评审决定（若批准，要求多 sheet 选择与同一套上限；若未批准，UI 不承诺 XLSX）。
- 路径必须在允许项目根内；发现列表与手动输入都做同样校验（含符号链接逃逸）。
- CSV/TSV：
  - 分隔符按扩展名与简单嗅探（逗号 / 制表符），首行作为表头（可切换“首行是表头”）。
  - 流式读取，不把整个文件读入内存；推断列类型（number / boolean / date / text / empty）。
  - 行、列、单元格、总响应大小与时间上限与 SQLite 结果保持同量级（500 行分页、单元格 64 KiB、
    总响应 1 MiB、10 秒超时；具体常量复用或对齐 `crates/pi-star/src/sqlite/` 既有值）。
  - 支持搜索（跨列包含）与按列排序/过滤；服务端按页返回 `{ columns, rows, total?, truncated,
    hasMore, ms }`，与 SQLite 结果网格结构对齐以便前端复用。
- JSONL：按行解析 JSON；推断字段并集（超出列上限时截断并标记），非对象行按单列值展示；
  畸形行在对应行位置标记错误而不使整份文件失败。
- 导出：CSV/JSON 导出使用当前页服务端返回的数据（与 SQLite 行为一致），不额外读取整份文件。
- 只读：没有写入、编辑、保存回文件的路由或 UI。

### API

```text
GET  /api/datasets/files?cwd=                 -> { files: [{ path, format, size, modifiedAt }] }
POST /api/datasets/open                       { cwd, path } -> { dataset: { id, path, format, sheets?, columns? } }
GET  /api/datasets/{id}/rows?sheet=&limit=&offset=&order=&dir=&q=&filters=
                                              -> { result: { columns, rows, truncated, hasMore, ms } }
GET  /api/datasets/{id}/schema?sheet=         -> { columns: [{ name, type, nullable? }] }
DELETE /api/datasets/{id}                     -> { removed: true }
```

（最终路由命名实现时可与现有 `/api/sqlite/*` 风格对齐，但必须保持只读与允许根校验。）

### UI（`DatasetPreviewTabView`）

- 未选文件时显示项目内数据文件发现列表与手动路径输入。
- 选中后显示表格：
  - 复用 `SqliteResultGrid` 的分页、排序、筛选、复制、列宽调整、列隐藏、导出交互；若需抽取
    共用网格组件，不能在过程中改变 SQLite 标签既有行为与测试。
  - 顶部显示文件名、格式、行数/列数、截断提示与“首行是表头”（CSV/TSV）/sheet（XLSX）控制。
  - 筛选、排序、分页状态按项目 + 文件保存（轻量，不保存文件内容）。
- 不提供单元格编辑与 SQL 查询；无 `NULL` 概念时不要伪造 `NULL`，空字段按文本/空值语义清晰显示。

## 4. 静态站点 Live 预览

- **入口**：`+` 菜单与空状态的“静态站点”发起，先选择项目内的 HTML 文件或目录（默认列出常见
  候选如根目录 `index.html`、`dist/`、`build/`、`docs/` 中的 HTML，仍允许手动输入路径）。
- **服务端静态目标**：
  - 在预览注册表新增静态目标（与现有 web 目标共用生命周期、上限与端口隔离思路），由一个
    绑定回环/与主服务同 host 的临时端口（bind 0）提供静态文件服务；不占用 pi-star 自身端口，
    不占用前端开发端口。
  - 仅接受 GET/HEAD；目录默认映射 `index.html`；对路径做规范化与允许根校验，拒绝 `..`、
    绝对路径与指向根外的符号链接；MIME 用显式类型表（与现有 `preview_asset_mime_for` 思路
    一致，不依赖猜测的可执行类型）。
  - 目录 = 所选目录为文档根；单 HTML 文件 = 以该文件所在目录为文档根并默认打开该文件。
    不做 JS/TS 转换、SSR、打包或 API 代理。
  - **自动刷新**：文件变化监听（防抖）后通知页面刷新。实现可沿用现有 HTML 注入方式：向
    HTML 响应注入轻量刷新脚本（连接同源事件流/WebSocket 或轮询版本号），仅覆盖被预览目录，
    跳过依赖与缓存目录；不修改磁盘文件。服务端静态服务与通知通道必须遵守目标注销/进程退出
    清理规则。
- **前端**：创建/复用一个 `web` 标签指向静态目标 origin（记录静态源信息以便重新加载与显示），
  沿用现有 web 工具栏（设备尺寸、刷新、外部打开、console 抽屉；静态服务不注入 console 桥时
  抽屉按现有代理规则隐藏/说明）。静态目标可直接被框住，默认走 `direct`。
- 与 dev server 目标一样受项目允许根与私网/回环限制；不支持对任意非本地目录建服务。

## 5. 日志标签（log）

- **来源**：
  1. **任务运行输出**：现有服务端 task run 输出环（`GET /api/tasks/runs?cwd=`，目前供 URL 发现
     轮询使用），扩展为可按游标增量读取，带运行状态与截断标记；不新增第二份日志存储。
  2. **项目内日志文件**：发现/手动输入允许根内的文本日志（常见 `*.log`，限制单文件大小与读取
     窗口），按行/字节游标读取尾部增量。
- **服务端接口**：只读；游标参数避免每次重传全量；单次响应限制行数与字节数，过长行按字符边界
  截断并标记；不返回二进制文件（按文本解码失败给出提示）。
- **UI（`LogPreviewTabView`）**：
  - 工具栏：搜索（高亮匹配并支持跳转下一个）、级别过滤（从行首模式识别 ERROR / WARN / INFO /
    DEBUG 等，未识别行归为其它）、跟随尾部开关、暂停、清空视图（只清前端）。
  - 跟随模式在标签隐藏（非 active）或用户向上滚动时暂停，回来后不强制跳到底部；可见时按游标
    增量拉取并限制前端条目上限（如 2000 行，超出丢弃旧行并提示）。
  - 行内 URL 点击走现有预览目标逻辑；`path:line` 形态可跳 Code 视图（若提供解析器，解析不到
    不误报）。
  - 来源为任务输出时保留“在终端中查看/停止任务”的既有入口，但日志标签自身不发送停止或输入。
- **边界**：不修改日志文件、不重定向/追加日志、不停止或重启任务。

## 6. 进程到监听端口发现（M4）

沿用 `app-preview` 设计第 1 节的 M4，作为本变更补齐：

- `trait ListeningPorts` 抽象平台差异：
  - Linux：读取 `/proc/net/tcp{,6}` 与 `/proc/<pid>/fd` 的 socket inode；
  - macOS：`lsof -nP -iTCP -sTCP:LISTEN`（限定子进程/用户）；
  - Windows：`GetExtendedTcpTable`（需补开 `windows-sys` 的网络管理相关 feature，具体以
    实现时的依赖评审为准）。
- 从 task 运行 pid 与终端 PTY pid 的**子孙进程**出发收集监听端口，只映射这些进程拥有的监听套接字；
  不枚举与任务无关的系统服务。端口按 loopback / `0.0.0.0` / `::` 归一化后形成候选（`0.0.0.0`
  与 `::` 使用 `127.0.0.1` / `[::1]` 访问），与文本 URL 候选按 host/port 去重合并。
- 排除 pi-star 自身端口；候选仍经过现有探活后才作为目标显示；来源标记为进程发现，供空状态与
  检测列表排序使用。任务结束后进程消失，候选自然失效或不再刷新。
- 平台能力缺失、权限不足或命令失败时静默返回空结果，仅保留现有文本 URL 规则，不影响现有发现。

## 7. 网络面板与 console 增强

- **代理侧记录**：每个预览目标一个内存环（cap 由实现定，建议 500 条请求，目标注销/进程退出
  释放），记录：
  - `id`、时间戳、方法、路径（去 query 中的敏感值或原样保留 path？保留 path+query 便于排障，
    但不得记录 Authorization/Cookie 值）、状态码、耗时 ms、请求/响应字节数（能取得时）、
    响应类型、WebSocket upgrade 打开/关闭/错误事件。
  - **不记录请求体与响应体**；`Authorization`、`Cookie`、`Set-Cookie` 等敏感头只记录存在性或
    脱敏值，绝不把目标会话 cookie 值发回前端；跨目标隔离（目标 id 作用域）。
- **接口**：`GET /api/previews/{id}/network?after=<id>` 返回增量摘要与是否截断；只读，不提供
  重放、修改或导出请求的能力。现有目标注册与代理的认证规则不变。
- **UI**：`WebPreviewTabView` 的底部抽屉从单一 console 扩展为 `Console` / `Network` 两个视图：
  - Console：保留现有条目上限（200）与清空；增加级别过滤（log / info / warn / error）与搜索。
  - Network：请求列表（按时间倒序或正序可切换）、状态/失败着色、展开查看摘要字段（不含
    敏感值）；WebSocket 事件以可辨识条目显示。
  - 两者只在 proxy 模式提供；direct 模式没有注入桥和代理记录，继续隐藏并说明原因。抽屉状态
    不落盘，条目不跨标签/跨项目串扰。

## 8. 安全与资源边界汇总

- 所有新接口的路径参数必须规范化后落在允许的项目根内，拒绝 `..`、绝对路径逃逸与符号链接逃逸；
  与现有文件/SQLite 路由保持同一套允许根检查。
- 报告、数据文件、日志、静态服务的读取均有文件大小、行/列/条目、响应大小与时间上限；超限截断
  并返回可展示的标记，不把整份大文件读入内存或返回给前端。
- 静态服务只绑定回环/与主服务相同的 host，仅 GET/HEAD，不挂主服务端口，不代理目标请求。
- 网络记录只在内存、按目标隔离、脱敏敏感头、不记录 body；console 桥仍只接受 `event.source`
  为当前 iframe 的消息。
- 没有任何新的自动执行：不运行测试、不构建、不启动 dev server（静态服务是响应显式选择目录后
  创建的只读静态 listener）、不写报告/数据/日志文件。SQLite 既有的显式写解锁不受影响。
- 新增外部依赖（如 XLSX 解析）需评审许可、许可证与体积，并在 `design.md` 记录结论；不引入
  JS 运行时或浏览器引擎。

## 9. 实施阶段与验收

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| Phase 1 | 标签模型扩展、`report` 标签、`dataset`（CSV/TSV/JSONL） | 测试报告失败可跳转并对比上次新增失败；CSV 分页/排序/筛选/导出可用；旧 localStorage 状态兼容 |
| Phase 2 | 静态站点 Live 预览、`log` 标签 | 选 `dist/` 可浏览并通过静态服务器刷新，改 CSS 自动刷新；日志可搜索/过滤/跟随 |
| Phase 3 | M4 进程端口发现、网络面板与 console 增强 | 无 URL 输出的 `0.0.0.0` dev server 被自动发现；proxy 页面请求出现在 Network 面板且敏感头脱敏、条目有上限 |
| 收尾 | 文档、CHANGELOG、全量测试与手工矩阵 | `cargo test`、前端单测、`tsc`、build、e2e 通过；`docs/agents/preview.md` 的 `Files:` 校验通过 |

## 10. 风险与未决问题

- **XLSX 依赖**：解析库会增加二进制体积与格式攻击面；先以 CSV/TSV/JSONL 交付，依赖评审通过
  再补 XLSX，UI 不预先承诺未实现格式。
- **报告格式差异**：JUnit/TAP 的方言较多，需以常见工具输出为准并在无法解析时明确报错；避免
  猜测任意日志。
- **静态服务与现有 HTML 预览重叠**：文件查看器已有单 HTML 预览与资产 capability；本变更只补
  “目录 + 自动刷新 + 可被发现为 web 目标”的部分，实现时优先复用资产 MIME/安全规则与注入脚本
  思路，避免维护两套预览安全策略。
- **任务输出环的读取语义**：现有 task 输出环用于发现 URL 与停止任务，扩展为日志游标读取时
  需保持原轮询调用兼容，并明确任务重启/删除后的 runId 失效行为。
- **网络面板的隐私与性能**：必须在服务端完成脱敏与截断，不能把原始头/体先发到前端再隐藏；
  高并发请求下记录环不得成为阻塞代理路径的锁热点。
- **端口发现权限**：macOS/Windows 的非特权进程枚举可能失败；任何失败都只能降级，不能报错或
  阻塞预览。
- **公共状态与作用域**：报告基线、dataset/log 视图状态按项目保存，需限定数量/大小，避免
  localStorage 膨胀；预览标签仍受 `MAX_PREVIEW_TABS` 上限约束。
