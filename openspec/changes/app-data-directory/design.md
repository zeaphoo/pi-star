# Design

## Context

当前 pi-star 的数据位置存在两个问题：

1. `pi-star-session-state.json`、`pi-star-session-index.json` 被写进 pi 的 agent 目录
   （`Config::ui_state_path()`、`session_index.rs`），与 `~/.pi/agent` 中真正由 pi 管理的文件混在
   一起；pi-star 是独立应用，应拥有自己的数据目录。
2. 工作区状态（终端分屏与目录、代码/Git/预览标签、dock、最近任务）只存在浏览器 `localStorage`，
   但终端 PTY 由服务端进程持有；清浏览器数据、换浏览器或配额失败会丢工作台。

另外桌面壳使用 Tauri `app_data_dir()`（identifier `net.quadhub.pi-star`）保存 `desktop.toml`
和日志，这是桌面壳自己的目录；它启动的 `pi-star` 子进程应使用 pi-star 服务自己的数据目录，
两者不需要合并。

## Goals / Non-Goals

**Goals:**

- pi-star 自有数据全部放独立数据根，与 `PI_CODING_AGENT_DIR` 解耦。
- 保留与 pi CLI 共享的协议文件在 agent 目录，尤其是 `trust.json`。
- 工作区状态由服务端按项目保存，跨浏览器/刷新可恢复，`localStorage` 只做设备偏好和缓存。
- 旧文件与旧 `localStorage` 数据平滑迁移，损坏/并发冲突有确定行为。

**Non-Goals:**

- 不把 `auth.json`、`settings.json`、`trust.json`、会话文件等 pi 协议文件迁走或改变格式。
- 不改变项目目录内的 `.pi/` 资源加载与 trust 门控。
- 不引入 SQLite 或新的外部依赖；继续使用 JSON + 原子写。
- 不持久化终端输出、scrollback、PTY 进程状态，也不做跨机器同步（不同机器绝对路径无意义）。
- 不改变桌面壳 `desktop.toml` 的位置与语义。

## Decisions

### 1. 三个目录的职责

| 目录 | 归属 | 内容 |
| --- | --- | --- |
| `net.quadhub.pi-star`（Tauri `app_data_dir()`） | 桌面壳 | `desktop.toml`、壳日志 `pi-star.log` |
| `<data_dir>`（平台默认 `…/pi-star`） | pi-star 服务进程 | 自有状态、工作区、缓存、锁 |
| `agent_dir`（`PI_CODING_AGENT_DIR` 或 `~/.pi/agent`） | pi CLI 与 pi-star 共享协议 | `settings.json`、`models.json`、`auth.json`、`models-store.json`、`trust.json`、`agents/settings.json`、`sessions/`、`skills/`、`mcp.json` 等 |
| 浏览器 `localStorage` | 设备/浏览器 | 主题、字体、语言、终端外观、面板宽度、diff 选项、移动端设置、工作区首屏缓存 |

桌面壳启动 `pi-star` 时默认不传 `--data-dir`，让子进程按自己的规则解析；仅当用户显式启用便携
模式或多实例隔离时才允许传参，且 `MUST NOT` 传 `net.quadhub.pi-star`。这样桌面启动与命令行
独立启动默认共享同一份 `<data_dir>`。

### 2. 数据目录解析

`crates/pi-star-core/src/config.rs` 增加独立的 `data_dir`，不再从 `agent_dir` 派生任何 pi-star
自有路径：

1. CLI `--data-dir <path>`；
2. 环境变量 `PI_STAR_DATA_DIR`；
3. 平台默认：
   - Linux：`$XDG_DATA_HOME/pi-star`，回落 `~/.local/share/pi-star`；
   - macOS：`~/Library/Application Support/pi-star`；
   - Windows：`%LOCALAPPDATA%\pi-star`（机器本地状态，不放 Roaming）。

`Config` 保持 `agent_dir` 用于 pi 协议路径，新增 `data_state_dir()`、`workspaces_dir()`、
`cache_dir()`、`locks_dir()`。空环境变量与空参数按未设置处理。桌面壳数据目录 `app/src/config.rs`
不改。

### 3. 目录布局

```text
<data_dir>/
├── state/
│   ├── session-state.json          # 原 agent_dir/pi-star-session-state.json
│   └── workspaces/
│       └── <sha256(projectKey)[:16]>.json
├── cache/
│   └── session-index.json          # 原 agent_dir/pi-star-session-index.json，可重建
└── locks/
    └── <hash>.lock                 # 多实例共享 data_dir 时使用
```

- `state/`、`locks/`：Unix `0700`；状态文件 `0600`。
- 原子写沿用 `settings::write_json_atomic`（临时文件 + `fsync` + `rename`）。
- `cache/session-index.json` 不迁移，旧 `agent_dir/pi-star-session-index.json` 忽略或删除。
- 状态文件不放凭据；API key、OAuth token 仍在 `agent_dir`。

### 4. 旧文件迁移

启动时在打开 `UiStateStore` 前执行：

- 若 `state/session-state.json` 不存在且 `agent_dir/pi-star-session-state.json` 存在：读取旧文件，
  校验为对象且版本可读，原子写到新路径；成功后删除旧文件。
- 新路径已存在：忽略旧文件，不覆盖。
- 写入失败：保留旧文件，记录警告，服务继续启动并从旧路径回退读取（或使用默认状态）。

### 5. 工作区存储文件

每项目一个文件 `state/workspaces/<sha256(projectKey)[:16]>.json`：

```jsonc
{
  "version": 1,
  "projectKey": "/home/me/repo",
  "updatedAt": 1730000000000,
  "sections": {
    "terminal": {
      "revision": 12,
      "state": { /* tabs / split / panes / cwd / task */ }
    },
    "code": { "revision": 3, "state": { /* tabs / activeTabId */ } },
    "git": { "revision": 2, "state": { /* selectedRepoPath / tab / selection */ } },
    "preview": { "revision": 5, "state": { /* tabs / device */ } },
    "dock": { "revision": 4, "state": { /* leaves 布局 */ } },
    "recentTasks": { "revision": 1, "state": [ /* 最近任务 */ ] }
  }
}
```

- `projectKey` 使用服务端 `project::project_key()` 的结果，包含 `\`→`/` 和 Windows 小写规则；
  worktree 的折叠由服务质量决定，客户端只消费服务端返回的 key。
- 哈希碰撞概率可忽略；读取时校验文件内 `projectKey` 与请求 key 完全相等，不匹配视为损坏。
- 保留未知 section/字段时遵循现有 `ui_state` 的前向兼容思路：读取时保留未知字段，写入只替换
  目标 section。

### 6. 并发与 API

沿用 `/api/sessions/ui-state` 的 revision 思路，但按项目和 section 拆分：

- `GET /api/workspace-state?projectKey=<key>`：返回该项目所有 section 的 `{revision, state}`；
  无记录返回 `404` 或空状态（实现时固定一种并在测试中锁定）。
- `PUT /api/workspace-state`：body `{ projectKey, section, baseRevision, state, createOnly? }`；
  成功返回 `{ revision }`；`baseRevision` 不匹配返回 `409` 加当前 section 状态；`createOnly`
  仅在项目文件不存在时接受（用于 `localStorage` 首迁），已有记录返回 `409`。
- 客户端对终端 `cwd`（服务端 500ms 轮询产生）、拖拽分屏等做 300–1000ms debounce；页面隐藏/
  卸载时用 `fetch(..., { keepalive: true })` 尽力提交。
- 每个 section 独立提交意味着 `terminal` 与 `git`/`code` 的并发写入互不返回 409；同一 section
  冲突以服务端为准，客户端重载该 section。
- 写路径：进程内 `Mutex` 串行化；若检测到同一 `data_dir` 可能有多个 pi-star 实例，使用
  `<data_dir>/locks/<sha256(projectKey)[:16]>.lock` 加锁（不复用 pi 的 `proper-lockfile` 锁，
  因为 pi 不读这些文件）。单实例场景不增加额外系统调用开销：可先尝试锁文件，只在进程内互斥
  足够时省略（实现时选择一种并固定）。

### 7. 校验与清理

- 服务端校验：`projectKey` 长度 ≤ 4096 并规范化；section 白名单；各 section 的嵌套结构与上限
  （tab ≤ 6、pane ≤ 4、任务/标签字符串长度、单文件总字节上限如 1 MiB）；超限或非法返回 4xx
  且不写文件。
- 清理：按 `updatedAt` 做项目数（如 200）与总字节数上限的 LRU 淘汰；**不**因项目目录当前不
  存在而删除。损坏文件改名保留（或跳过并告警），不影响其他项目。

### 8. 客户端与迁移

- 服务端为唯一权威；`localStorage` 保存最近一次各项目状态作为首屏缓存，并在无服务端状态时
  优先渲染。
- 首次加载时若服务端无记录且本地有旧 key：把 terminal/code/git/preview/dock/recentTasks 拼成
  一个 `createOnly` 请求写入；成功后清理旧 key（保留一个版本周期作为回退亦可，但读取必须以
  服务端为准）。多浏览器并发由 `createOnly` 保证只有一份被接受。
- 设备偏好继续留在 `localStorage`：主题、字体、语言、终端外观、面板宽度、diff 选项、移动端
  设置；侧边栏展开/折叠、"最近打开会话"也保留在本地（都与具体浏览器/视口相关，不跨端覆盖）。
  服务端项目状态固定为 `terminal` / `code` / `git` / `preview` / `dock` / `recentTasks` 六个
  section。

### 9. 服务重启后的终端 pane

服务端 PTY 在进程退出时销毁；重启后工作区仍保留布局、`cwd`、`task` 与旧 `terminalId`。客户端
加载后通过现有 `GET /api/terminal/{id}` / 订阅结果判断存活：不存在的 pane 沿用既有恢复路径，
按保存的 `cwd` 重建 shell 并写回新 `terminalId`；布局与其他 pane 保持不变，不会把失效 pane
从工作区里丢掉。

## Risks / Trade-offs

- 工作区状态上服务端后，多个浏览器窗口编辑同一项目的同一 section 可能触发 409；按 section
  拆分把冲突限制在单个区域，客户端以服务端为准，不尝试复杂树合并。
- 文件数随访问过的项目增长；用哈希文件名 + LRU 上限控制，代价是被淘汰的项目下次打开会丢工作
  布局而不是服务不可用。
- 旧 `localStorage` 迁移只发生一次且是 best-effort；极端情况下（服务端首次启动失败）保留本地
  缓存继续工作。
- `trust.json` 保留在 pi 目录是有意为之，与"pi-star 自有数据独立"不冲突：它是 pi 协议文件，
  只是由两边共同维护。
