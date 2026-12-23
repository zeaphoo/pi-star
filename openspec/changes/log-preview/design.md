# Design

## Context

动机见 `proposal.md`，行为契约见 `specs/log-preview/spec.md`。

现状关键事实：

- preview 标签模型与持久化在 `ui/src/lib/preview-workspace.ts`：当前
  `PreviewTabKind = "web" | "sqlite" | "http" | "report" | "dataset"`，按项目/checkout 保存在
  workspace 状态与 localStorage 缓存中；`sanitizePreviewWorkspace()` 校验未知 kind 与字段，
  `MAX_PREVIEW_TABS = 12`，切换标签只隐藏不卸载。
- `PreviewWorkspace.tsx` 渲染标签条与各 kind 主体；`PreviewTabStrip.tsx` 的 `+` 菜单与空状态
  已有 Web / SQLite / Dataset 入口；组件尚未接收“打开文件 / 打开预览 URL”回调。
- 任务运行由 `pi-star-core` 的 `TaskRunner` 管理：`MAX_RUNS = 32`，每个 `TaskRun` 的 `output`
  是一个上限 256 KiB 的 `String` 环（`OUTPUT_LIMIT`，追加时去掉 `\r`，超限从头部按字符边界
  drain），`TaskRunView` 只暴露 `tail_lines` 截取的 `output`；现有路由：
  `GET /api/tasks/runs?cwd=&tail=`、`GET /api/tasks/runs/{id}?tail=`、`POST /api/tasks/run`、
  `POST /api/tasks/runs/{id}/stop`。任务输出没有游标，也没有第二份日志存储。
- `PreviewWorkspace.tsx` 每 5 秒轮询 `GET /api/tasks/runs?cwd=&tail=400` 仅用于 URL 发现；该
  轮询保持兼容，不改为日志接口。
- 文件读取路由已有允许根校验（`state.roots`）、`TEXT_PREVIEW_MAX_BYTES` 前缀读取与 HTML
  预览安全规则；文件查看器只显示源码文本，没有日志语义。
- 现有前端有 `stripAnsi()`（`ui/src/lib/ansi.ts`）可复用；URL 候选发现复用
  `ui/src/lib/preview-urls.ts` 的思路，`file:line` 打开走现有 Code 视图打开逻辑。

## Goals / Non-Goals

**Goals:**

- 用最小改动为 preview 增加只读 `log` 标签，覆盖“任务运行输出”和“项目内日志文件”两个来源。
- 读取全部按游标增量，服务端与前端内存、单次响应、行宽与保留行数都有明确上限。
- 任务输出复用现有 `TaskRun` 环，不新增日志存储；文件日志不整文件载入内存。
- 标签状态按项目持久化，切换标签/隐藏时不丢已加载视图，但停止轮询与自动滚动。
- 搜索、级别过滤、跟随/暂停、截断与轮转状态清晰可见；不修改文件或任务状态。
- 与 `web` / `sqlite` / `dataset` 标签行为一致：`+` 菜单/空状态入口、图标、五套 locale、
  chrome 规则（`--top-bar-height`、设计 token、状态色）与无障碍键盘操作。

**Non-Goals:**

- 不改写、追加、删除、轮转或压缩日志文件。
- 不采集终端 PTY 的屏幕回滚缓冲；任务仅指通过 `TaskRunner` 启动的项目任务（终端 Run 按钮
  与 Agent `task` 工具共用同一份运行）。
- 不新建数据库/日志索引/全文搜索服务；不提供整文件全文搜索或整文件下载/导出。
- 不把日志内容写入 localStorage、会话文件或缓存；不自动打开标签或启动任务。
- 不做 ANSI 终端模拟/颜色保留；仅剥离控制序列用于显示、搜索与级别识别。
- 不提供停止/重启任务或向任务发送输入的 UI/API；现有终端与任务 UI 的停止入口不变。

## Decisions

### 1. 标签模型与持久化

在 `ui/src/lib/preview-workspace.ts` 扩展：

```ts
type PreviewTabKind = "web" | "sqlite" | "http" | "report" | "dataset" | "log";

interface LogPreviewTab extends PreviewTabBase {
  kind: "log";
  /** 空来源表示空白选择器；选中后固定为 file 或 task。 */
  source: "" | "file" | "task";
  /** source=file 时相对项目根的路径；服务端仍会重新校验。 */
  path?: string;
  /** source=task 时任务 run id。 */
  runId?: string;
}
```

- 新增 `newLogPreviewTab(state)`、`log:new` / `log:file:<path>` / `log:task:<runId>` 形式的
  稳定 tab id（重复打开同一来源聚焦已有标签，行为与 web 标签的“已打开则聚焦”一致，具体按
  现有 tab id 约定实现）。
- `sanitizePreviewWorkspace()` 增加 `log` 分支：只接受 `source` 为 `""` / `"file"` /
  `"task"`，`file` 必须有非空 `path`，`task` 必须有非空 `runId`，未知字段忽略；不合法标签
  丢弃而不是使整个工作区损坏。其余 kind 行为不变。
- 标签对象只持久化来源引用与 `title`；日志行、游标、搜索词、级别过滤、暂停状态全部在组件
  内存中，不写入 workspace 状态或 localStorage。
- 空白 `log` 标签的标题使用 locale 文案（如“日志”）；选中文件后标题为文件名或相对路径，
  任务后为任务 label（若为空用 command）。

### 2. 任务输出：在现有 `TaskRun` 环上增加游标读取

不新建日志存储，直接在 `pi-star-core/src/tasks.rs` 扩展现有 `TaskRun`：

- `output` 仍保留 256 KiB 上限的环，但新增单调逻辑游标：
  - 记录已追加的总字节/字符偏移 `total`（按 UTF-8 边界推进），当前环的起点为
    `base = total - output.len()`；现有 `append()` 的 `\r` 清理与头部裁剪规则保持，头部裁剪
    必须停在 UTF-8 字符边界（现有实现已如此）。
  - 新增只读方法 `read_from(cursor: Option<u64>, max_bytes, max_lines)`：
    - `cursor = None`：读取当前尾部窗口（默认取最后 256 KiB 内最后 1000 行，复用与
      `output_text` 一致的 tail 语义）。
    - `cursor = Some(n)` 且 `n < base`：客户端游标已落在环淘汰区间，返回 `truncated: true`，
      从 `base` 开始返回当前可读内容并给出新游标；客户端据此提示“部分日志已被丢弃”。
    - `cursor = Some(n)` 且 `n > total`：视为无效游标（400）或按重置处理，不静默拼接。
    - 读取有界字节/行数，返回完整行；未以换行结束的尾部作为 `partial` 单独返回，游标停在
      该 partial 行开头，避免下次追加时重复或截断字符；单行超过 64 KiB 时按 UTF-8 边界截断
      并设置行内 `truncated` 标记，游标继续前进保证不会卡死。
  - 每次 append 后的游标推进必须在同一把输出锁内读取，保证 `lines/partial/cursor` 是同一
    快照。
- 新增 `GET /api/logs/sources` 返回当前项目 `runs` 列表时复用 `TaskRunner::runs_for` 的过滤
  （只列 root 匹配的 run），只返回元数据（id、taskId、label、command、running、exitCode、
  startedMs），不返回全部 output。
- 任务 run 被 `MAX_RUNS` 淘汰或进程重启后不存在时，读取路由返回 404/明确的 `expired` 状态；
  前端保留已加载行并提示来源已结束，可切换到其他来源。
- 现有 `/api/tasks/*` 路由、`view(tail)` 与前端 URL 发现轮询的响应结构保持不变；新增游标
  字段只出现在 `/api/logs/*`。

### 3. 文件日志：有界增量读取与轮转检测

- **发现**：`crates/pi-star/src/logs/` 扫描允许项目根内 `*.log`（大小写不敏感，后续可在适配
  层加入 `.out`/`.err` 但首版只承诺 `*.log`）；限制遍历深度（4 层以内）、跳过依赖/构建/缓存
  目录（node_modules、target、dist、build、.git 等与 dataset/preview 一致）、最多返回 200 个
  文件，按 mtime 降序；**不**递归进入允许根外。返回相对根路径（及大小、mtime），避免把绝对
  路径暴露到前端。
- **手动路径**：接受相对于项目根的路径，服务端 `canonicalize` 后必须位于允许根内，拒绝
  `..`、绝对路径越界、根外符号链接；必须是普通文件（不是目录/设备/FIFO）；后缀不强制（手动
  输入可读文本文件），但发现列表只列 `*.log`。
- **静态校验**：
  - 单文件没有硬性 50 MB 上限（日志可能很大），但单次响应/内存有界，读取只按偏移 seek；
    初始或重置时只读末尾窗口，不整文件载入。
  - 二进制/非文本检测：读取窗口内出现 NUL 或非法 UTF-8（边界处不完整的尾字节除外）时返回
    可读错误，不返回乱码或原始字节；文件其余部分按块校验。
- **游标设计**：响应返回不透明游标字符串（实现为服务器内部编码的 `{version, offset, size,
  mtime, fileId?}`；对前端是不透明 token）。读取时：
  - 文件大小小于 offset、文件身份（inode/设备或等价元数据）变化或 mtime/size 与游标不匹配
    时判定为轮转/截断：返回 `reset: true`，从新文件开头/末尾窗口重新开始并标记
    `truncated`，客户端显示“文件已变化，已从头/尾部重新读取”提示，不把新内容错拼到旧游标
    之后。
  - 单次最多 1000 行 / 256 KiB 响应（以先到者为准），单行最长 64 KiB，超长行按 UTF-8
    字符边界截断并标记；未换行的尾部以 `partial` 返回且游标不越过它。
  - 文件末尾（`eof: true`）与 `hasMore` 分开：`eof` 表示当前没有更多可读字节，`hasMore`
    表示本次窗口之后还有未读内容；`truncated` 表示历史内容被跳过/截断。
- 文件读取错误（不存在、无权限、越界、二进制、读失败）返回可读错误类别，不泄漏服务端绝对
  路径细节到错误文案（路径本身是用户选择/项目相对路径时可回显相对路径）。

### 4. 只读 API 契约

沿用现有 `/api/tasks/*`、`/api/datasets/*` 的鉴权、`no_store` 与允许根校验风格：

```text
GET /api/logs/sources?cwd=
  -> { files: [{ path, size, modifiedAt }],
       runs: [{ id, taskId, label, command, running, exitCode, startedMs }] }

GET /api/logs/file?cwd=&path=&cursor=&tail=&maxLines=
  -> { source: "file", path, lines: [{ text, truncated? }], partial?, cursor,
       eof, hasMore, truncated, reset?, file: { size, modifiedAt } }

GET /api/logs/task/{runId}?cwd=&cursor=&maxLines=
  -> { source: "task", run: { id, label, taskId, command, running, exitCode, startedMs },
       lines: [{ text, truncated? }], partial?, cursor,
       truncated, expired? }
```

- 所有路由只读（GET）；不提供 POST/PUT/DELETE 日志写入、清空文件、停止任务或输入路由。
- `cwd` 必须是目录且通过 `state.roots` 允许根校验；`path` 解析后必须在 `cwd` 允许根内；
  `runId` 对应的 `TaskRun.root` 必须与 `cwd` 匹配（防止通过跨项目 runId 读取其他项目的输出）。
- `cursor` 只接受服务端发出的不透明格式；解析失败返回 400；`maxLines` 有上限（缺省 1000，
  最大 1000）；`tail` 仅首次/重置时使用（默认 256 KiB 窗口，上限 256 KiB）。
- 响应禁用缓存（`no_store`），单次响应体 ≤ 约 512 KiB（行数据上限 + 元数据）；阻塞文件 I/O
  放到阻塞任务池，不在异步运行时线程做同步读。
- 错误响应沿用现有 JSON 错误结构：400 参数/游标错误、403 越界、404 不存在/已过期、
  415/422 非文本或不可读（具体状态码实现时与现有路由保持一致）。

### 5. 前端日志查看器

新增 `ui/src/components/LogPreviewTabView.tsx`，props 与现有 `DatasetPreviewTabView` 对齐：
`root`、`tab`、`active`（所在标签是否当前选中且 workspace 可见）、`onChange`，并由
`PreviewWorkspace` 额外传入 `onOpenFile` / `onOpenPreview` 回调。

**空白状态 / 来源选择**：

- `source === ""` 时显示三段内容：
  1. 当前项目的任务运行列表（来自 `/api/logs/sources`）：显示 label/command、running/退出码、
     开始时间；点击即打开 `source: "task"`。
  2. 项目内 `*.log` 文件列表（显示相对路径、大小、修改时间）；点击打开 `source: "file"`。
  3. 手动路径输入框 + 打开按钮，校验失败显示错误。
- 列表只在 `active` 时拉取；有刷新按钮；空列表显示提示；超出数量/扫描上限给出截断说明。

**查看状态工具栏**：

- 左侧显示来源标题/路径或任务 label + 运行状态；任务结束/过期/文件删除/轮转时显示可恢复的
  状态提示。
- 搜索输入：大小写不敏感的子串过滤已加载行，高亮匹配（或标记匹配数；不改变原文）；
  清除按钮。
- 级别过滤：`全部 / ERROR / WARN / INFO / DEBUG / 其它`（可多选或单选，具体控件用紧凑下拉/
  chip，保持 `preview-bar` 同高）；级别解析在 `ui/src/lib/log-level.ts` 纯函数中完成，输入
  先经 `stripAnsi()`，识别行首/时间戳/方括号后的常见级别 token（`ERROR/ERR`、`WARN/WARNING`、
  `INFO`、`DEBUG/TRACE`），未识别归 `other`。
- 跟随开关（默认开启）：开启时按游标轮询并自动滚动到底部；关闭时不轮询且停在当前内容，
  可手动“刷新/读取最新”。
- 暂停跟随：用户向上滚动离开底部时自动暂停轮询与自动滚动，显示“已暂停，继续跟随/跳到最新”
  按钮；点击后从当前游标恢复（若游标已落后于服务端可读窗口，按服务端 `truncated` 提示处理）。
- 清空视图：只清空前端已加载行并把显示游标按需要重置到当前来源尾部；不修改后端/文件。
- 行渲染：等宽字体、保留空白/换行安全；按需虚拟化或直接渲染至多 2000 行；前端保留最多
  2000 行 / 约 2 MiB 文本，超出丢最旧行并显示“仅显示最近 2000 行”提示。标签隐藏时保留已加载
  行（组件仍挂载）但不轮询、不自动滚动；重新显示时仅在跟随且位于底部时继续。
- 链接：行内文本做 URL 与 `path:line`（可含 `:column`）识别；URL 点击走现有预览打开逻辑
  （主视图/dock 的 `onOpenPreview`），`path:line` 解析为相对项目根（或日志文件所在目录？统一
  相对项目根，若无法解析则不识别）并走现有 Code 打开并定位；不存在的路径不报错、保持普通文本。
  链接识别与打开失败不得阻塞日志滚动。

**轮询与请求生命周期**：

- 仅在 `active && follow && !paused && source !== ""` 时启动定时器；间隔建议 800ms（可测试注入），
  上一次请求完成后再排下一次，避免重叠；用递增请求 id + AbortController 丢弃过期响应。
- 首次打开/切换来源/重置时加载初始窗口（tail）；收到 `reset: true` 时按服务端给出的窗口替换
  当前内容并显示提示；收到 `truncated` 时保留当前内容并标注跳过了多少/仅保留最近内容；
  任务 `expired` 或文件 404 时停止轮询并提示；错误退避重试上限后停止并提供手动重试。
- 关闭标签/切换来源/组件卸载时清理定时器与未完成请求；不把轮询结果写入 localStorage。

### 6. 接入 Preview 工作区与 AppShell

- `PreviewWorkspace.tsx`：
  - 空状态增加“日志”卡片/入口；
  - `PreviewTabStrip.tsx` 的 `NewPreviewKind` 增加 `"log"`，`+` 菜单增加日志项与 `log` 图标，
    `label()` 为 log 标签提供 locale 标题；
  - 渲染 `tab.kind === "log"` 的 `LogPreviewTabView`，传入 `active={selected && active}`；
  - 标签关闭/选择/重开沿用现有逻辑，日志标签参与 `MAX_PREVIEW_TABS`。
- `PreviewWorkspace` 增加可选回调 `onOpenFile?(path, line?)` 与 `onOpenPreview?(url)`，由
  `AppShell` 传给主视图与右侧 dock 的 `PreviewWorkspace`（沿 `onAtMention` 等现有 props 路径
  透传）：`onOpenFile` 复用现有 Code 视图打开文件/定位行逻辑；`onOpenPreview` 复用
  `openWebPreviewTab` 并切到 Preview/聚焦。日志标签不自行发明 URL 规则，复用
  `ui/src/lib/preview-urls.ts` 的规范化/发现能力；若回调未提供（如独立测试环境），相关文本
  保持不可点击。
- 不改变 preview workspace key、localStorage 版本或已有标签的持久化格式；旧缓存没有 `log`
  kind，升级后自然只保留旧标签。

### 7. 只读与安全边界

- 所有新路由仅 GET；无写文件、清空日志、删除、停止/重启任务、向任务发送输入或执行命令的
  接口；前端日志标签也没有这些动作。
- 所有读取受允许根、路径规范化/符号链接逃逸检查约束；任务 run 必须匹配根；不枚举系统服务
  或根外文件。
- 不返回二进制内容；不把日志内容写入 localStorage/会话状态/URL 查询参数；不把绝对路径/内部
  游标格式当作安全边界（游标仍经校验）。
- 服务端脱敏：日志来自用户项目自身输出与文件，按原样显示其文本；不额外上传、不向日志中注入
  或读取环境凭据。响应 `Cache-Control: no-store`。
- 资源限制：见第 2/3/4 节；前端与本接口不持有无界缓冲。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| `TaskRun` 环裁剪与游标/UTF-8 边界处理复杂 | 重复行、丢字符、错位 | 在输出锁内生成一致快照；返回 `partial` 不推进游标；Rust 单测覆盖多字节、裁剪、超长行、append 竞争 |
| 大日志或频繁写入造成轮询压力 | CPU/IO/UI 卡顿 | 单次响应/行数/字节上限；仅 active+follow 轮询；单请求在前一次完成后调度；AbortController 丢弃过期响应 |
| 搜索/过滤只作用于已加载窗口（2000 行） | 用户误以为搜索整个大文件 | UI 明确显示“已加载/最近 N 行”与截断提示；不承诺全文件搜索（可在后续独立变更加服务端搜索） |
| 文件轮转/截断/删除 | 误拼接旧内容 | 游标携带 offset+文件身份；服务端返回 `reset/truncated`，前端替换/提示；404 保留已加载行并停止轮询 |
| 非 UTF-8/二进制日志 | 乱码或注入控制字符 | 服务端按窗口检测 NUL/非法 UTF-8 返回错误；前端显示控制序列剥离后的安全文本（复用 `stripAnsi`） |
| 任务 run 全局存在，跨项目 id 可能读取其他项目输出 | 信息泄漏 | `/api/logs/task/{id}` 校验 run.root 与允许的 cwd 匹配；sources 只列当前项目 run |
| 多个 preview 实例/标签隐藏仍挂载 | 后台轮询与重复请求 | 组件按 `active` 严格控制轮询；关闭/卸载清理定时器；每个标签独立游标状态 |
| 新增文件读取路由与现有 files 路由重复 | 安全规则漂移 | 复用允许根、阻塞池与文本/路径检查共用模块；新测试覆盖越界/符号链接/非文本/超限 |
| 标签持久化旧缓存兼容 | 旧状态损坏 | `sanitizePreviewWorkspace` 保持旧 kind 行为，新 log 分支严格校验并丢弃不合法项 |

## Verification / Acceptance

1. 服务端单测：`TaskRun` 游标读取（尾部、增量、环淘汰 truncated、partial 行、超长行、多字节
   字符、并发 append）；文件日志（tail 窗口、增量、轮转/截断 reset、超长行、非文本拒绝、路径
   越界/符号链接、数量与大小限制）；路由鉴权、只读性、跨项目 run 拒绝、`no-store`。
2. 前端单测：`preview-workspace` log kind 往返序列化/sanitize/上限/旧缓存兼容；级别解析与
   搜索过滤纯函数；轮询状态机（active/follow/paused/cursor/truncated/reset/过期/错误退避）；
   链接解析（URL、`path:line`、不存在路径不报错）。
3. e2e：从 `+` 菜单/空状态打开日志标签，选择项目 `.log` 文件搜索/过滤/跟随/暂停/清空；
   运行一个输出日志的任务并打开任务日志跟随追加；隐藏标签停止轮询；文件越界/非文本/截断提示；
   旧 workspace 缓存兼容；现有 preview 标签回归。
4. 只读验证：浏览、过滤、暂停、清空、刷新前后日志文件内容/大小不变，任务进程状态与现有
   停止入口不变；日志内容不出现在 localStorage。
5. 手工矩阵（浏览器 + 三平台桌面壳）：长日志滚动性能、2000 行上限提示、搜索/级别筛选高亮、
   标签切换不丢内容、重启后任务 expired 提示、文件轮转提示。
6. 文档：更新 `docs/agents/preview.md`（含 `Files:` 列表）与 `CHANGELOG.md`；`preview-expansion`
   中的 log 段落由后续文档整理移除。
