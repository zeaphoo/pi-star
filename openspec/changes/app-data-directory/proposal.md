# Proposal

## Why

pi-star 目前把两个纯自有文件写进了 pi 的 agent 目录（`pi-star-session-state.json`、
`pi-star-session-index.json`），桌面壳的数据目录又与之混在一起讨论；同时工作区状态（终端分屏与
目录、代码/Git/预览标签、dock 布局、最近任务）只存在浏览器 `localStorage` 里，而终端 PTY 实际
由服务端持有，清缓存、换浏览器或存储配额失败都会丢失工作台。

pi-star 是独立应用，应拥有自己的数据目录：只把与 pi CLI 共享协议的文件留在 `~/.pi/agent`，
自有状态和按项目的工作区状态放到独立目录；工作区状态改为服务端按项目持久化，`localStorage`
退为设备偏好与首屏缓存。

## What Changes

- **独立数据目录**：`Config` 新增与 `agent_dir` 解耦的 `data_dir`，按 `--data-dir` →
  `PI_STAR_DATA_DIR` → 平台标准目录解析；不随 `PI_CODING_AGENT_DIR` 变化。
- **目录职责划分**：pi-star 自有状态放 `<data_dir>/state/` 与 `<data_dir>/cache/`；pi 目录只留
  与 pi CLI 共用的 `settings.json`、`models.json`、`auth.json`、`trust.json`、`sessions/` 等；
  桌面壳的 `net.quadhub.pi-star` 目录只放 `desktop.toml` 与壳日志，桌面启动的 `pi-star` 子进程
  仍使用自己的 pi-star 数据目录，不与桌面壳目录合并。
- **旧文件迁移**：启动时把 `<agent_dir>/pi-star-session-state.json` 迁到
  `<data_dir>/state/session-state.json` 并从 pi 目录移除；`pi-star-session-index.json` 作为派生
  缓存直接丢弃重建。
- **按项目的工作区状态上服务端**：新增 `<data_dir>/state/workspaces/<hash>.json`，以
  `projectKey` 为索引、按 section（terminal / code / git / preview / dock / recentTasks）独立
  revision 保存；提供按 section 读写与 `409` 冲突检测的 API；客户端 debounce 提交并用
  `localStorage` 作缓存。
- **首迁兼容**：`localStorage` 里既有工作区数据在服务端无记录时以 `createOnly` 迁移一次，多端
  并发只接受先到者；设备类偏好继续留在 `localStorage`。
- **写入与清理约束**：原子写、`0600` 权限、进程内锁与可选的 `<data_dir>/locks/` 跨进程锁、
  服务端校验与上限、按 `updatedAt` 的 LRU 清理（不因目录暂时不存在而删除）。
- **不做破坏性变更**：`trust.json` 继续留在 agent 目录，与 pi CLI 共用同一格式、key 规则与锁；
  会话文件、agent 后端与现有 API 的 pi 兼容行为不变。

## Capabilities

### New Capabilities

- `app-data-directory`: pi-star 独立数据目录的解析、职责划分、文件布局、权限与旧文件迁移规则。
- `workspace-state`: 按项目持久化工作区布局与标签状态的服务端文件格式、API、并发控制、校验、
  清理，以及客户端缓存与旧 `localStorage` 迁移规则。

### Modified Capabilities

<!-- 无：主 specs 目录为空；本变更新增的能力独立于既有 pi 协议文件与工作区 UI 行为。 -->

## Impact

- `crates/pi-star-core/src/config.rs`：`Config` 增加 `data_dir` 与 `data_state_dir()`、
  `workspaces_dir()`、`cache_dir()`；新增数据目录解析与平台默认值。
- `crates/pi-star/src/main.rs`、`state.rs`：新增 `--data-dir` 参数；`UiStateStore` 改用
  `<data_dir>/state/session-state.json`。
- `crates/pi-star-core/src/session_index.rs`：缓存路径改为 `<data_dir>/cache/session-index.json`。
- `crates/pi-star`：新增工作区状态存储与读写路由；启动迁移旧 pi-star 文件。
- `ui/`：终端/代码/Git/预览/dock/最近任务从 `localStorage` 切到服务端状态接口，`localStorage`
  保留设备偏好并作为首屏缓存。
- `crates/pi-star-core/src/ui_state.rs`、`config.rs` 测试：临时目录同时准备独立 `data_dir`。
- `app/src/config.rs`：桌面壳数据目录保持 `app_data_dir()`；不改它启动的 `pi-star` 数据目录。
- 文档：`docs/development.md`、`docs/development.zh-CN.md`、`docs/agents/terminal.md` 更新数据
  根路径与工作区状态位置；修正其中旧的 `pi-web-session-state.json` 描述。
