# Design

## Context

### 现状

- pi-star 的 Diff 主视图只有 Git 的 `Changes`/`History`；`GitWorkspace` 复用
  `GitDiffView`、`SplitDiffView`、diff tabs 和 `parseUnifiedPatch`。
- 会话 cwd 就是用户的工作目录；多个会话可以共享同一个 cwd。
- fodelta 0.3.2 是目录级工具：`init` 在目录下建 `.fodelta/`，`commit` 扫描当前工作区写入
  `.fodelta/`，`diff` 输出 Git 兼容 patch。没有索引、分支，也不依赖 Git。
- fodelta 0.3.2 的 `init` 默认创建 `.fodelta/`，并在 Git 工作区把 `.fodelta/` 追加到
  `.git/info/exclude`；也可以传 `--no-git-exclude`，但那会让 Git 看到未跟踪目录。

### 目标边界

本变更只做“查看每轮对话的修改”：

- `init`、`commit` 产生 `.fodelta/`；
- `diff`/`log`/`show`/`status` 只读；
- **绝不调用 `restore`/`rollback`**，不 checkout、不删除、不改写工作区文件；
- 允许写 `.fodelta/` 和 Git 本地 `.git/info/exclude`，不改 `.gitignore`；
- 重置只删除带 pi-star 标记的 `.fodelta/`，不碰工作区；
- 不创建 worktree，不做外置 store，不要求每会话独立目录。

## Goals / Non-Goals

**Goals:**

- 每轮 Agent 运行结束后自动生成一个可查看的 commit。
- 在 Diff 主视图按轮次查看“上一轮 → 这一轮”的 Git 兼容 patch。
- 只写 `.fodelta/` 和 Git 本地 exclude；用户的文件、`.gitignore`、Git 历史都不变。
- 同一 cwd 的会话共享 `.fodelta/` 时不产生破坏性操作；只做提交和读取。
- fodelta 缺失/失败/外来仓库时降级，不阻断聊天。
- 复用现有 Git diff UI，不维护第二套渲染器。

**Non-Goals:**

- 不提供 restore/discard/rollback/checkout。
- 不自动创建 Git worktree 或目录副本。
- 不保证同 cwd 多会话的文件级隔离；不把别的会话的改动归因给当前会话。
- 不替代 Git，不做暂存、提交、分支、远端。
- 不把 checkpoint 写进 Git 历史。
- 不做云端同步、历史裁剪或跨设备恢复。

## Decisions

### 1. fodelta 仓库就是 `<session-cwd>/.fodelta`

不引入外置 store，也不引入 worktree。fodelta 的隔离粒度与用户观察一致：一个目录一个
`.fodelta/`。

```text
<session-cwd>/
├── .fodelta/          # fodelta 仓库
│   ├── HEAD, config.toml, objects/, refs/, logs/, lock
│   └── pi-star.json   # 管理标记，区分 pi-star 创建的仓库
├── src/...
└── ...
```

- `init` 使用默认行为：创建 `.fodelta/`；如果 cwd 是 Git 工作区，把 `.fodelta/` 追加到
  `.git/info/exclude`（worktree/submodule 会解析 `.git` 文件和 `commondir`）；不改
  `.gitignore`，不写工作区文件。非 Git 目录只创建 `.fodelta/`。
- pi-star 在 `.fodelta/pi-star.json` 写 `{ "format": 1, "managedBy": "pi-star" }`。
- 已有 `.fodelta/` 且没有该标记：视为用户自己的 fodelta 仓库，功能标记
  `foreign-repository` 并只读/禁用，绝不写入、绝不删除。
- 已有 `.fodelta/` 且有标记：直接复用；多个会话共享它。
- 只允许在 session cwd 顶层初始化；如果祖先目录已有 `.fodelta/`，fodelta 会把根设为祖先，
  本变更不接管这种仓库，标记 `ancestor-repository` 并禁用。

### 2. 只读工作区是硬约束

新增的 `Fodelta` 适配层只暴露以下命令：

```text
init
commit -m <message> [--allow-empty]
diff <base> [<target>] [--name-status|-z|-U N|--max-bytes N] [-- <path>]
log [--oneline]
show <rev>[:<path>]
status
```

命令白名单里**没有** `restore`、`rollback`，也没有任何会 checkout 文件的子命令。适配层用
枚举而不是拼接字符串，新增命令必须显式改代码和测试。

- `commit` 只读工作区、写 `.fodelta/`；`diff/log/show/status` 只读。
- `init` 创建 `.fodelta/`，并允许写 Git 本地 `.git/info/exclude`；不写工作区文件。
- 重置/重建只允许：确认 `.fodelta/pi-star.json` 存在 → 删除整个 `.fodelta/` → 重新
  `init`。不得调用 `restore`，也不得删除/覆盖任何工作区文件。
- 单元测试对工作区文件做 SHA256 前后对比，运行 status/diff/commit 后必须完全一致
  （`.fodelta/` 和 `.git/` 除外）；集成测试断言命令日志中没有 `restore`/`rollback`。

### 3. baseline 与每轮 commit

**baseline**

- 第一次为会话启用 checkpoint 时：
  - `.fodelta/` 不存在：`init`（默认行为，Git 工作区会写 `.git/info/exclude`），写标记，
    然后 `commit -m "pi-star: session start" --allow-empty`。
  - `.fodelta/` 已存在且是本工具管理：如果 `HEAD` 存在且工作区干净，baseline 就是 HEAD；
    如果工作区有变化，先 `commit -m "pi-star: session start"`，把 session 开始前的状态固定
    下来；没有 HEAD 则 `--allow-empty`。
- baseline oid 写入会话文件的 `pi-star:checkpoints` 条目（`kind: "baseline"`）。
- baseline 失败不阻断 prompt；状态标记 `error`，聊天继续。

**每轮**

- 每个 Agent 运行结束（`AgentEnd`/`agent_settled`，包括 aborted）后入队一次 commit。
- 先比较 `HEAD ↔ worktree`：没有变化就跳过，不产生空提交。
- 有变化：`commit -m "pi-star: <session-short> turn <N>"`；commit oid、parent、turn、时间
  追加到会话文件的 `pi-star:checkpoints` 条目。
- 运行中不逐工具提交；运行中的 `working tree` diff 直接比较 `baseline/上一轮 ↔ worktree`，
  用户仍可实时查看未提交变化。
- 同一 cwd 的 commit 由 fodelta 的 `.fodelta/lock` 和 pi-star 的 per-cwd 串行队列共同保护；
  两个会话同时结束运行时，commit 依次发生，不会同时写 `.fodelta/`。

**共享 cwd 语义**

- 多个会话共享 `.fodelta/` 和线性历史；每个会话只在自己的会话文件里记录自己的 turn 条目。
- fodelta 的 commit 总是快照整个工作区，所以某个会话的 turn commit 可能包含同一时间段内
  另一个会话的改动；没有 restore，因此不会覆盖或删除对方的文件。
- UI 必须把它显示为“工作区这一轮的变化”，不能声称“只包含本会话的改动”。
- 如果另一个会话没有运行、只是共享目录，历史仍然共享；这是目录级工具的预期行为。

### 4. 外来 `.fodelta` 与重置

- pi-star 只管理带 `pi-star.json` 标记的仓库。标记缺失、格式未知、或 `.fodelta` 不是目录时，
  一律不写。
- 重置是显式操作，不是自动清理：
  1. 校验 cwd 在允许根目录内、`.fodelta` 是 pi-star 管理的目录；
  2. 向用户确认“只删除 `.fodelta/`，不修改工作区”；
  3. `remove_dir_all(<cwd>/.fodelta)`；
  4. 重新 `init`，建立新 baseline。
- 会话删除**不删除** `.fodelta/`：它属于目录，可能还有其他会话/用户历史。只删除会话文件里
  的 turn 引用。
- 没有自动 orphan 清理；`.fodelta/` 的删除只由用户显式重置或手动删除触发。

### 5. Turn 元数据与恢复

会话文件追加：

```json
{
  "type": "custom",
  "customType": "pi-star:checkpoints",
  "data": {
    "format": 1,
    "cwd": "/repo",
    "kind": "baseline|turn",
    "turn": 0,
    "oid": "…",
    "parent": "…",
    "afterEntryId": "…",
    "createdAt": "…"
  }
}
```

- `afterEntryId` 是该轮最后一个 assistant 消息的 session entry id；`ChatWindow` 用它把
  “回答下方 chips”映射到 turn commit。AgentEnd 入队时同步捕获 leaf id，避免异步 commit 期间
  新消息改变 leaf。
- API 的轮次列表来自会话文件的这些条目，不依赖 `.fodelta/log` 的人类输出。
- 启动/打开时对账：
  - 条目里的 oid 在 `.fodelta` 中不存在：丢弃该条并标记 `stale`，不猜测替代 oid；
  - `commit` 成功但条目未写入：用 `fodelta log --oneline` 找
    `pi-star: <session-short> turn <N>`，补写条目；找不到则保留上一轮，不重复提交；
  - `.fodelta/HEAD` 比最后条目新：可能是其他会话的 commit，不自动归到当前会话。
- 如果 `.fodelta` 被用户删除/重建，旧条目全部标记 stale，重新 baseline。

### 6. 状态与 diff 读取

`fodelta diff <base> --name-status -z`：

- `A\0path\0` → `added`/`A`；
- `M\0path\0` → `modified`/`M`；
- `D\0path\0` → `deleted`/`D`；
- `R<score>\0old\0new\0` → `renamed`/`R`，`filePath=new`、`originalPath=old`；
- `T\0path\0` → `modified`/`T`（前端 code 联合类型增加 `T`）。

`fodelta diff <base> [<target>] -- <path>` 的 patch 直接交给现有
`parseUnifiedPatch`。选中语义：

| 场景 | base | target |
| --- | --- | --- |
| 已完成 Turn N（footer chips） | turn N 的 parent | turn N 的 oid |
| 运行中的当前轮 | 上一轮/ baseline | worktree |
| Session start（可选） | 空树 | baseline |

- footer 的每个文件 chip 使用 `rev=<turn oid>`，只看该轮提交相对父提交的 patch。
- 运行中的实时列表使用 `rev=worktree`，比较上一轮/baseline 与当前工作区；commit 完成后
  footer 再切到精确的 turn oid。
- `rev=<oid>` 只接受当前会话 turn 条目中的 oid；不接受 `HEAD~1`、`..` 等表达式。
- rename 的 diff 同时传 old/new 路径（0.3.2 已验证 `diff <rev> -- new` 会输出完整 rename
  patch）。
- 二进制/type change 使用 fodelta 已有输出；只读 `show <rev>:<path>` 取图片版本，单版本
  24 MiB 上限。
- diff/status 有 2 MiB/行数上限；`--max-bytes` 截断时置 `truncated`，解析丢弃尾部半条记录。

### 7. API

不提供 restore。所有接口以 session id 寻址，服务端从会话文件读 cwd，不接受客户端 cwd/store。

```text
GET /api/sessions/{id}/checkpoints
GET /api/sessions/{id}/checkpoints/status?rev=worktree|baseline|<oid>
GET /api/sessions/{id}/checkpoints/diff?rev=...&path=...&context=3&whitespace=...
GET /api/sessions/{id}/checkpoints/blob?rev=...&path=...&side=before|after
```

`GET /checkpoints`：

```json
{
  "enabled": true,
  "state": "ready",
  "cwd": "/repo",
  "baseline": "…",
  "latest": "…",
  "turn": 3,
  "turns": [
    { "oid": "…", "shortOid": "…", "parent": "…", "turn": 1,
      "afterEntryId": "…", "kind": "turn", "createdAt": "…",
      "message": "pi-star: … turn 1" }
  ],
  "truncated": false,
  "error": null
}
```

`afterEntryId` 用于把 ChatWindow 中某轮最终 assistant entry 映射到 turn oid；列表本身不要求
前端渲染一个全局 Turns 时间线。

`status` 复用 `GitStatusResponse`，增加 `source=checkpoint`、`rev`、`baseline`、`latest`：

```json
{ "source": "checkpoint", "rev": "worktree", "files": [], "filesTruncated": false,
  "baseline": "…", "latest": "…", "additions": 0, "deletions": 0 }
```

`diff` 复用 `GitFileDiffResponse`，增加 `source`、`rev`、`path`、`status`。`blob` 只返回图片，
`before` 取 baseline/父提交，`after` 取 worktree/turn commit。

### 8. UI：回答下方的变更 chips + artifacts

不新增 Git 的 `Turns` 标签，也不扩展 `GitTab`/`DiffTab`。入口放在每条最终 assistant 回答
下方现有的 `TurnWrittenFiles` 位置：

- `TurnWrittenFiles` 改造成 `TurnChangedFiles`：
  - 有 fodelta turn 数据时，显示该轮**完整**变更（A/M/D/R/T），而不是只有 write/edit 写过的
    文件；
  - 没有 turn 数据（commit 尚未完成、fodelta 不可用、外来仓库）时，回退到现有 written files；
  - chip 显示文件名、状态色、tooltip 绝对路径；文件多时折叠为“+N more”；
  - 删除的文件仍显示，可点开看删除 patch。
- ChatWindow：
  - 在 `agent_settled`/`prompt_done` 后拉一次 `/api/sessions/{id}/checkpoints`，按最终
    assistant 的 `entryId` 匹配 `afterEntryId`；
  - 历史轮次同样按 `afterEntryId` 匹配；匹配不到时用 written files；
  - 运行中可以在本轮流式结束后先显示 written files，commit 完成后无闪烁替换成 fodelta 列表。
- 点击 chip：
  - 新增 `onOpenTurnFile(filePath, { sessionId, oid, status })`；
  - AppShell 打开 artifacts 面板，tab id 为 `turn:<oid>:<normalized path>`，`Tab` 增加
    `diffSource`（sessionId + oid）；
  - `FileViewer` 增加 `diffSource`：diff 模式请求
    `/api/sessions/{id}/checkpoints/diff?rev=<oid>&path=...`，而不是 `/api/git/diff`；
  - 同一文件在不同 turn 是不同的 tab，避免切轮后显示错的 patch；
  - deleted/rename/type change 显示 patch；图片通过 checkpoint blob 的 before/after 并排；
  - 文件不再存在时仍可看删除 patch，不依赖工作区文件读取。
- 不在 Git 主视图增加 Turns 标签；用户从对话上下文直接进入该轮文件。
- 空态：本轮无变化则不显示 chips；fodelta 不可用则保留现有 written files 并显示轻量提示。
- 五套 i18n：`en`、`zh-CN`、`zh-TW`、`ko`、`ru`。

### 9. 隐藏 `.fodelta`

默认 `init` 会把 `.fodelta/` 追加到 `.git/info/exclude`，因此 Git status 应保持干净。
pi-star 仍做防御性过滤：

- Git status/untracked 列表过滤 cwd 根下的 `.fodelta/`，覆盖 exclude 写入失败、只读 Git
  目录或非 Git 目录；
- `FileExplorer`、`@` 文件索引、搜索、Git Changes 不显示 `.fodelta/`；
- fodelta 自身扫描已跳过 `.fodelta/` 和 `.git`，不需要额外规则；
- 不修改 `.gitignore`；如果用户自己把 `.fodelta/` 加入 ignore，也照常工作。

### 10. 进程适配与上限

- 二进制解析：`FODELTA_BIN` → `pi-runtime/bin/fodelta(.exe)` → `PATH`；发布构建命中内置。
- 不使用 shell；固定 `--color never --jobs 2`，设置 `FODELTA_AUTHOR_NAME=pi-star`、
  `FODELTA_AUTHOR_EMAIL=pi-star@localhost`，清理继承的 `FODELTA_*`。
- 超时：`init/commit` 120s；`diff/status/log/show` 15s；版本探测 5s；超时杀进程。
- 输出上限：status/diff 2 MiB、log 1 MiB、stderr 8 KiB；截断时置标志并保留前缀。
- 每 cwd 一个 `tokio::sync::Mutex` 串行 init/commit；全局 fodelta 并发上限
  `min(4, CPU)`。
- 失败不阻断 prompt/run；记录脱敏错误，下一轮重试。

### 11. 运行时分发

- `packaging/pi-runtime.json` 固定 fodelta `0.3.2` 与各平台 SHA256。
- `prepare-pi-runtime.mjs` 下载 release artifact，校验哈希/版本，放 `bin/fodelta(.exe)`；
  支持 `PI_RUNTIME_FODELTA` 本地调试。
- 三平台打包的 required 列表、resources、portable/安装包断言加入 fodelta；macOS 现有
  “先签所有嵌套 Mach-O，再签 .app”覆盖它。
- `TOOLS-NOTICE.txt`/`FODELTA-LICENSE` 记录 Apache-2.0 与来源。

## Risks / Trade-offs

- **共享 cwd 无法归因**：多个会话共享 `.fodelta`，一个 turn commit 可能包含另一个会话的
  改动。因为没有 restore，风险仅限“diff 不是纯本会话”；UI 和文档必须明说。
- **Git exclude 写入失败**：只读 Git 目录或特殊权限会让 `.git/info/exclude` 写入失败；
  fodelta 只告警，此时 Git status 可能显示 `.fodelta/`，pi-star 的 UI 过滤兜底。
- **`.git/info/exclude` 是本地元数据**：它不进入提交，也不改工作区；如果用户要求绝对
  “只写 `.fodelta/`”，可显式改用 `--no-git-exclude`，但需要接受 Git 未跟踪目录。
- **首次 baseline 成本**：4k 文件约 0.4s、20k 文件约 1.8s；失败不阻断 prompt。
- **历史增长**：每个 turn 一个 commit，未变化文件不重复存 blob，但长期会话会累积；v1 不做
  自动裁剪，重置是显式操作。
- **外来 `.fodelta`**：不接管、不删除；用户已有 fodelta 仓库时功能禁用。
- **不提供撤销**：这是产品约束，不是遗漏；需要恢复时用户使用 Git/编辑器自身能力。
