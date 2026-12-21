# Proposal

## Why

pi-star 的 Diff 面板只显示 Git 状态。用户想看“这一轮对话改了什么”，但 Git 没有“轮次”概念，
而且很多项目并不在 Git 里；把每轮改动写成 Git 提交又会污染用户仓库。

fodelta 只需要一个目录：`init` 在目录下建 `.fodelta/`，`commit` 把当前工作区快照写入
`.fodelta/`，`diff` 输出 Git 兼容的 patch。它不依赖 Git、没有索引/分支，正好可以作为
“每轮对话快照”的轻量存储。

本变更明确限定为**只读工作区**：

- 只调用 `init`、`commit`、`diff`、`log`、`show`、`status`；
- **不调用 `restore`/`rollback`**，不 checkout、不改写、不删除任何工作区文件；
- 允许写 `.fodelta/` 和 Git 本地 `.git/info/exclude`，不改 `.gitignore`；
- 重置/重建也只允许操作 `.fodelta/` 目录，绝不碰工作区；
- 不创建 Git worktree，不做外置 store，不要求每会话独立目录。

因此同一 cwd 的多个会话共享同一个 `.fodelta/` 和线性历史。pi-star 只按会话记录“第几轮对应
哪个 commit”，不声称不同会话的文件改动互相隔离；没有 restore，也就不存在跨会话覆盖。

## What Changes

- **内置 fodelta 0.3.2**：固定版本与平台二进制，随 `pi-runtime/bin` 分发；更新运行时清单、
  许可证/notice、三平台打包和 macOS 嵌套签名列表。
- **目录级 `.fodelta`**：在会话 cwd 执行 `fodelta init` 默认行为；创建 `.fodelta/`，并在
  Git 工作区把 `.fodelta/` 追加到 `.git/info/exclude`；不改 `.gitignore` 或工作区文件。
  pi-star 在 `.fodelta/pi-star.json` 写入管理标记，避免接管用户已有的 fodelta 仓库。
- **每轮快照**：首次启用时建立 baseline；每次 Agent 运行结束（完成或中止）后执行一次
  `commit`；无变化时跳过。回合与 commit oid 写入会话文件的
  `pi-star:checkpoints` 自定义条目。
- **只读 diff**：新增状态/diff/图片读取接口；不新增 Git 的 `Turns` 标签，而是复用每条
  assistant 回答下面现有的“文件 chips”，把它扩展成该轮完整变更列表。点击文件在 artifacts
  面板中以该轮 diff 打开。不提供 restore/discard。
- **工作区保护**：适配层使用命令白名单，禁止 `restore`/`rollback`；重置只删除带 pi-star
  标记的 `.fodelta/`。测试对工作区文件做前后哈希，证明 diff/commit 不修改它们。
- **隐藏 `.fodelta`**：默认 init 让 Git status 保持干净；pi-star 仍在 Changes、文件树、
  `@` 索引和搜索中做防御性过滤，覆盖 exclude 写入失败或非 Git 目录的情况。
- **测试与文档**：覆盖轮次 commit、共享 cwd、并发提交、无变化、二进制/rename/symlink、
  外来 `.fodelta`、重置只动 `.fodelta`、工作区不被修改；新增
  `docs/agents/checkpoints.md`。

## Capabilities

### New Capabilities

- `session-checkpoints`: 目录级 `.fodelta`、baseline、每轮自动 commit、会话/轮次元数据、
  只读工作区约束、外来仓库保护、故障降级与清理。
- `checkpoint-diff-view`: 轮次查找、状态/diff/图片 API，以及“回答下方变更 chips → artifacts
  该轮 diff”的交互。

### Modified Capabilities

<!-- 主 specs 目录尚未包含 desktop-distribution；内置 fodelta 的打包要求写在新能力的
     “运行时分发”需求中。 -->

## Impact

- 新增 `crates/pi-star-core/src/checkpoints/`：fodelta 进程适配、目录级仓库管理、
  turn 元数据与状态/diff 读取。
- 新增 `crates/pi-star/src/routes/checkpoints.rs`；`AppState` 持有 per-cwd 串行锁。
- 会话创建/运行结束/中止路径接入 baseline 与自动 commit；会话删除**不删除**共享的
  `.fodelta/`，只在会话文件中移除自己的 turn 引用。
- 前端：`MessageView`、`TurnWrittenFiles`、`FileViewer`、`AppShell` 的 artifacts tabs
  增加 turn diff 来源；不修改 Git 的 `GitTab`；五套 i18n；无 restore 入口。
- 打包：`packaging/pi-runtime.json`、`prepare-pi-runtime.mjs`、三平台打包脚本、
  `TOOLS-NOTICE.txt` 和 macOS 签名检查加入 fodelta 0.3.2。
- 非目标：restore/rollback、worktree 自动创建、外置 store、每会话文件隔离、Git 提交、
  分支/合并、云端同步、对共享 cwd 做跨会话归因。
