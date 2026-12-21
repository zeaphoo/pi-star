# checkpoint-diff-view Specification

## Purpose
定义每轮对话变更的读取与展示契约：轮次查找、与 Git 同形的状态/diff、图片版本，以及
“回答下方变更 chips → artifacts 该轮 diff”的交互。所有接口只读，不提供 restore/discard。

## Requirements

### Requirement: 轮次查找 API

`GET /api/sessions/{id}/checkpoints` SHALL 返回 `enabled`、`state`
（`ready|initializing|foreign-repository|ancestor-repository|unsupported|error`）、`cwd`、
`baseline`、`latest`、`turn`、`turns`、`truncated` 和 `error`。列表 MUST 有上限（默认最近
500 条）并按时间倒序；每条 MUST 包含 oid、shortOid、parent、turn、afterEntryId、kind
（`baseline|turn`）、createdAt、message。服务端 MUST NOT 返回 `.fodelta` 内部路径。

#### Scenario: 按回答 entry 查找

- **WHEN** 客户端拿到某轮最终 assistant 的 session entry id
- **THEN** 能在 `turns` 中找到 `afterEntryId` 相同的 turn oid

#### Scenario: 没有 turn 数据

- **WHEN** fodelta 尚未 commit 完成、不可用或 `.fodelta` 是外来仓库
- **THEN** 返回空列表或 `enabled=false`，客户端回退到现有 written files，不阻塞对话

#### Scenario: 超长会话

- **WHEN** turn 条目超过列表上限
- **THEN** 返回最近的记录并置 `truncated=true`，不返回不完整记录

### Requirement: 状态列表与 Git 同形

`GET /api/sessions/{id}/checkpoints/status?rev=worktree|baseline|<oid>` SHALL 返回与
`GitStatusResponse` 同形的文件列表，并增加 `source=checkpoint`、`rev`、`baseline`、`latest`。
`rev=worktree` MUST 比较 baseline/上一轮与当前工作区；`rev=<oid>` MUST 比较该 turn commit
与其父提交。状态映射 MUST 覆盖 A/M/D/R/T；rename MUST 同时返回 `filePath` 与
`originalPath`。结果 MUST 有行数/字节上限并置 `filesTruncated`。

#### Scenario: 单轮文件列表

- **WHEN** 客户端请求某个 turn oid 的 status
- **THEN** 返回该轮相对父提交的逐文件变化，包含新增、删除、修改、重命名和类型变化

#### Scenario: 当前工作区

- **WHEN** 客户端请求 `rev=worktree`
- **THEN** 返回 baseline/上一轮与当前工作区之间的变化，用于运行中的实时 chips

#### Scenario: 非法 revision

- **WHEN** 客户端传入 `HEAD~1`、`..`、未知 oid 或不在当前会话条目中的 oid
- **THEN** 返回 400，不执行任意 fodelta revision 表达式

### Requirement: Git 兼容 diff

`GET /api/sessions/{id}/checkpoints/diff` SHALL 返回 `GitFileDiffResponse` 同形结果，并增加
`source`、`rev`、`path`、`status`。patch MUST 可被现有 `parseUnifiedPatch` 解析；MUST 支持
`context`（0–500）和 `whitespace=ignore|ignore-space-change|ignore-space-at-eol`。输出 MUST
有 2 MiB 上限并置 `truncated`；二进制/目录/无变化 MUST 用现有 `kind` 枚举表达。

#### Scenario: 文本 patch

- **WHEN** artifacts 打开某轮修改过的文本文件
- **THEN** 返回该 turn 的 unified patch，`FileViewer` 显示正确行号、上下文和增删行

#### Scenario: rename 与 type change

- **WHEN** turn 包含 rename 或 file↔symlink 类型变化
- **THEN** patch 和状态列表保持 Git 形状，rename 显示旧/新路径，类型变化不被静默降级

#### Scenario: 超大 patch

- **WHEN** 单文件 patch 超过 2 MiB
- **THEN** 返回前缀并置 `truncated=true`，UI 显示截断提示，不无限读取

### Requirement: 图片版本

`GET /api/sessions/{id}/checkpoints/blob` SHALL 为图片返回指定 side 的原始字节，`side` 为
`before|after`，`rev` 为 `worktree|baseline|<oid>`；非图片 MUST 返回 400，单版本 MUST 不超过
24 MiB。图片版本 MUST 通过 `fodelta show <rev>:<path>` 或工作区读取，MUST NOT 调用 restore。

#### Scenario: 修改图片

- **WHEN** artifacts 打开某轮修改过的 PNG
- **THEN** before/after 分别来自父提交和 turn commit，UI 并排显示

#### Scenario: 非图片路径

- **WHEN** 客户端对 `.txt` 请求 blob
- **THEN** 返回 400，不把该接口当作通用文件读取器

### Requirement: 回答下方的变更 chips

每条最终 assistant 回答下方 SHALL 复用现有 `TurnWrittenFiles` 位置显示该轮变更 chips。
有 turn 数据时 MUST 显示 fodelta 的完整 A/M/D/R/T 列表，而不是只显示 write/edit 写过的
文件；没有 turn 数据时 MUST 回退到现有 written files。chips MUST 显示文件名和状态，文件
多时 MUST 有折叠/“更多”入口，点击 MUST 打开该文件在该轮的 diff。UI MUST NOT 新增 Git 主视图
的 `Turns` 标签。

#### Scenario: 一轮修改了多个文件

- **WHEN** Agent 一轮内改文件、删文件、重命名，并通过 bash 修改文件
- **THEN** 回答下方 chips 列出全部变化，包含删除和重命名

#### Scenario: commit 尚未完成

- **WHEN** 回答已渲染但 fodelta commit 还在进行
- **THEN** 先显示现有 written files，commit 完成后替换为完整 turn 列表，不阻塞对话

#### Scenario: fodelta 不可用

- **WHEN** 内置二进制缺失、版本过旧或 `.fodelta` 是外来仓库
- **THEN** 保留现有 written files，并显示轻量不可用提示

### Requirement: artifacts 展示该轮 diff

点击变更 chip SHALL 打开 artifacts 面板，并让 `FileViewer` 以该 turn 的 oid 请求 checkpoint
diff，而不是 `/api/git/diff`。artifacts tab MUST 以 `turn:<oid>:<path>` 区分同一文件的不同
轮次；删除的文件 MUST 仍能打开删除 patch；图片 MUST 通过 checkpoint blob 显示 before/after。
MUST NOT 提供 restore/discard/rollback 入口或文案。

#### Scenario: 点击修改文件

- **WHEN** 用户点击某轮 chip 中的 `src/app.ts`
- **THEN** artifacts 打开该文件，diff 模式显示这一轮的 patch，而不是 Git HEAD 的 patch

#### Scenario: 同一文件出现在两轮

- **WHEN** 用户先看第 2 轮的 `a.ts`，再点第 4 轮的 `a.ts`
- **THEN** 打开两个不同 tab（或明确切换 revision），不会显示第 2 轮的 patch 冒充第 4 轮

#### Scenario: 删除文件

- **WHEN** 某轮删除了文件，用户点击该文件 chip
- **THEN** artifacts 仍显示删除 patch，不因为工作区文件不存在而报错

#### Scenario: 没有 restore

- **WHEN** 用户查看任意 turn 或文件
- **THEN** 只有查看/刷新/复制 patch，没有恢复、丢弃或撤销按钮
