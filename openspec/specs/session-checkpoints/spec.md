# session-checkpoints Specification

## Purpose
定义 pi-star 的目录级 turn checkpoint：内置 fodelta、只写 `.fodelta/` 和 Git 本地 exclude、
baseline、每轮自动 commit、会话/轮次元数据、只读工作区约束、外来仓库保护、故障降级与打包
契约。

## Requirements

### Requirement: 内置并固定 fodelta

发布包 SHALL 在 `pi-runtime/bin/` 携带与宿主平台/架构一致的 `fodelta`（Windows 为
`fodelta.exe`），版本 MUST 为 0.3.2 或更高兼容版本，并 MUST
由 `packaging/pi-runtime.json` 固定、校验 SHA256。运行时解析顺序 MUST 为 `FODELTA_BIN`、
可执行文件同目录的 `pi-runtime/bin/fodelta`、`PATH`；发布构建 MUST 命中内置二进制。
fodelta 的许可证与来源 MUST 出现在 `TOOLS-NOTICE.txt`/`FODELTA-LICENSE`。

#### Scenario: 干净机器使用内置二进制

- **WHEN** 用户安装发布包且机器没有单独安装 fodelta
- **THEN** checkpoint 使用 `pi-runtime/bin/fodelta`，`--version` 与固定版本一致

#### Scenario: 版本或哈希不匹配

- **WHEN** staging 下载的 fodelta 版本不符或 SHA256 不匹配
- **THEN** `prepare-pi-runtime.mjs` 失败，不产出运行时目录

#### Scenario: macOS 嵌套签名

- **WHEN** 构建 macOS 安装包
- **THEN** fodelta 作为嵌套 Mach-O 先被签名，再签外层 `.app`，随外层公证

### Requirement: 目录级 `.fodelta`

checkpoint 仓库 MUST 是 session cwd 根目录下的 `.fodelta/`，MUST 通过 `fodelta init`
默认行为创建或复用；MUST NOT 创建 worktree、外置 store 或目录副本。在 Git 工作区，
初始化 MAY 把 `.fodelta/` 追加到 `.git/info/exclude`；MUST NOT 修改 `.gitignore` 或任何
工作区文件。pi-star MUST 在 `.fodelta/pi-star.json` 写入管理标记，只有带标记的仓库才允许
提交。

#### Scenario: 首次启用

- **WHEN** 会话 cwd 没有 `.fodelta/`
- **THEN** 执行默认 `init`，写入 `pi-star.json`；Git 工作区追加 `.git/info/exclude`，
  工作区文件不变

#### Scenario: exclude 写入失败

- **WHEN** Git 的 `.git/info/exclude` 因只读或权限不可写
- **THEN** init 仍成功并只告警，pi-star 的 UI 过滤继续隐藏 `.fodelta/`

#### Scenario: 同一 cwd 的多个会话

- **WHEN** 两个会话在同一 cwd 启用 checkpoint
- **THEN** 两个会话复用同一个 `.fodelta/` 和线性历史，不创建第二份仓库

#### Scenario: 非 Git 目录

- **WHEN** 会话 cwd 不是 Git 仓库
- **THEN** checkpoint 仍可 init/commit/diff，且不要求 Git

#### Scenario: 祖先目录已有 fodelta

- **WHEN** cwd 的祖先目录已有 `.fodelta/`，fodelta 会把仓库根设为祖先
- **THEN** pi-star 不接管该仓库，状态为 `ancestor-repository`，不写入任何文件

### Requirement: 只读工作区

适配层 MUST 只允许 `init`、`commit`、`diff`、`log`、`show`、`status` 六类命令；MUST NOT
调用 `restore`、`rollback` 或任何 checkout/写工作区的子命令。允许写入的范围 MUST 限定为
`.fodelta/` 和 Git 本地 `.git/info/exclude`；MUST NOT 修改 `.gitignore` 或工作区文件。
重置/重建 MUST 只删除带 pi-star 标记的 `.fodelta/`，MUST NOT 删除、覆盖或还原工作区文件。
测试 MUST 对工作区文件做运行前后哈希对比，证明 status/diff/commit 不修改它们
（`.fodelta/` 和 `.git/` 除外）。

#### Scenario: 查看 diff 不修改文件

- **WHEN** 用户浏览任意 turn 的 diff、状态或图片
- **THEN** 工作区文件的哈希、mtime 和内容保持不变

#### Scenario: 重置只动 `.fodelta`

- **WHEN** 用户确认重建 checkpoint 历史
- **THEN** 只删除并重新创建 `.fodelta/`，工作区文件不被删除、恢复或改写

#### Scenario: 命令白名单

- **WHEN** 适配层尝试运行 `restore` 或 `rollback`
- **THEN** 编译期/测试期被拒绝，运行时不会执行

### Requirement: baseline 与每轮 commit

首次为会话启用 checkpoint 时 SHALL 建立 baseline；每次 Agent 运行结束（完成或中止）后
SHALL 入队一次 commit。无文件变化时 MUST 跳过自动 commit。baseline/commit 失败 MUST NOT
阻断 prompt 或 run。commit message MUST 只包含 `pi-star: <session-short> turn <N>`，不写
prompt/assistant 正文。

#### Scenario: 新建会话后修改

- **WHEN** 用户创建会话并在首轮修改文件
- **THEN** baseline 固定修改前状态，首轮 commit 只记录这一轮开始后的工作区变化

#### Scenario: 一轮运行结束

- **WHEN** Agent 运行以 `AgentEnd` 结束且工作区有变化
- **THEN** 自动 commit 被串行执行，产生带 session/turn 标识的 commit

#### Scenario: 运行中止

- **WHEN** 用户中止正在修改文件的运行
- **THEN** 已产生的改动仍被 commit，并记录为该轮结果

#### Scenario: 无变化

- **WHEN** 一轮运行没有改变任何非忽略文件
- **THEN** 不创建空 commit，latest 保持不变

### Requirement: 会话与轮次元数据

每次 baseline/commit 后 SHALL 在会话文件追加 `customType = "pi-star:checkpoints"` 条目，
包含 format、cwd、kind（`baseline|turn`）、turn、oid、parent、afterEntryId、createdAt。
`afterEntryId` MUST 是该轮最后一个 assistant 消息的 session entry id，并在 AgentEnd 入队时
同步捕获。轮次列表 MUST 来自这些条目，MUST NOT 依赖 `fodelta log` 的人类可读输出。commit
成功但条目未写入时，下一次打开 MUST 通过 `fodelta log` 对账补写；oid 不存在时 MUST 标记
stale，不得猜测替代。

#### Scenario: 读取轮次

- **WHEN** 客户端需要渲染某轮回答下方的变更
- **THEN** 从会话条目按 `afterEntryId` 找到对应 turn oid，无需解析 fodelta log

#### Scenario: 提交后进程退出

- **WHEN** fodelta 已 commit 但会话条目尚未写入时进程退出
- **THEN** 下次打开按 message 中的 session/turn 找到该 commit 并补写条目

#### Scenario: `.fodelta` 被删除

- **WHEN** 用户手动删除 `.fodelta/` 后重新启用
- **THEN** 旧条目标记 stale，建立新 baseline，不尝试恢复旧 commit

### Requirement: 共享 cwd 的语义

同一 cwd 的会话共享 `.fodelta/` 和线性历史；pi-star MUST NOT 声称 turn diff 只包含当前
会话的改动。多个会话同时结束时 commit MUST 通过 `.fodelta/lock` 和 per-cwd 串行队列依次
执行。由于没有 restore，共享 cwd MUST NOT 发生跨会话文件覆盖。

#### Scenario: 两个会话交错提交

- **WHEN** 会话 A 和 B 在同一 cwd 先后结束运行
- **THEN** 两个 commit 依次进入同一个 `.fodelta/`，A 的 turn 可能包含 B 的改动，UI 文案
  显示为工作区该轮变化

#### Scenario: 并发 commit

- **WHEN** 两个会话在同一时刻尝试 commit
- **THEN** 同一 cwd 同时只有一个 fodelta commit 运行，另一个等待后基于新 HEAD 提交

### Requirement: 外来 `.fodelta` 保护

`.fodelta/` 存在但没有 `pi-star.json` 标记、标记格式未知、或路径不是目录时，pi-star MUST
标记 `foreign-repository` 并 MUST NOT 写入、commit 或删除它。重置 MUST 再次校验标记；
校验失败 MUST 拒绝操作。

#### Scenario: 用户已有 fodelta 仓库

- **WHEN** cwd 已存在用户自己的 `.fodelta/` 且没有 pi-star 标记
- **THEN** pi-star 只显示禁用原因，不改写该目录

#### Scenario: 标记被删除

- **WHEN** 管理标记在运行中被删除
- **THEN** 下一次写操作拒绝，不继续提交

### Requirement: `.fodelta` 隐藏

默认 `fodelta init` SHOULD 把 `.fodelta/` 追加到 Git 的 `.git/info/exclude`，使 `git status`
保持干净。pi-star 的 Git status/untracked 列表、Changes、文件树、`@` 文件索引和搜索 MUST
仍然过滤 cwd 根下的 `.fodelta/`，覆盖 exclude 写入失败、只读 Git 目录或非 Git 目录。
MUST NOT 通过修改 `.gitignore` 来隐藏它。

#### Scenario: Git Changes

- **WHEN** 用户打开 Changes
- **THEN** 不显示 `.fodelta/` 作为未跟踪目录，其他未跟踪文件正常显示

#### Scenario: exclude 不可写

- **WHEN** `.git/info/exclude` 写入失败，Git status 仍显示 `.fodelta/`
- **THEN** pi-star 的 Changes、文件树和搜索仍不显示它

#### Scenario: 文件树与搜索

- **WHEN** 用户浏览文件树、使用 `@` 或搜索
- **THEN** `.fodelta/` 及其内容不出现

### Requirement: 超时、上限与失败降级

所有 fodelta 调用 MUST 直接执行（不经过 shell），MUST 有超时、stdout/stderr 上限，并在超时
时终止进程。status/diff MUST 有 2 MiB 上限，log 1 MiB，stderr 8 KiB；截断时 MUST 置
`truncated` 并丢弃尾部不完整记录。失败 MUST 记录脱敏错误，保持上一可用状态，不阻断聊天。

#### Scenario: commit 超时

- **WHEN** `fodelta commit` 超过 120 秒
- **THEN** 子进程被终止，latest 不变，UI 显示可重试错误

#### Scenario: diff 截断

- **WHEN** status/diff 输出达到 2 MiB
- **THEN** 返回前缀并置 `truncated=true`，UI 提示，不无限读取

#### Scenario: fodelta 缺失

- **WHEN** 内置二进制缺失或版本过旧
- **THEN** 状态为 `unsupported`，聊天与 Git Diff 保持可用

### Requirement: 生命周期与清理

会话删除 MUST NOT 删除共享的 `.fodelta/`，只移除该会话文件中的 turn 引用。`.fodelta/` 的
删除 MUST 只由用户显式重置或手动操作触发；v1 MUST NOT 自动清理或裁剪历史。重置后 MUST
重新 init 并建立新 baseline。

#### Scenario: 删除会话

- **WHEN** 用户删除一个带 checkpoint 的会话
- **THEN** 会话文件被删除，`.fodelta/` 和其他会话的 turn 保持不变

#### Scenario: 显式重置

- **WHEN** 用户确认重置某个目录的 checkpoint
- **THEN** 只删除并重建该目录的 `.fodelta/`，工作区和其他目录不受影响

### Requirement: 文档与可观测性

实现 SHALL 新增 `docs/agents/checkpoints.md` 并在 `AGENTS.md` 的 Topic notes 中链接，说明
目录级共享、只读工作区约束、无 restore、外来仓库和重置行为。CHANGELOG MUST 在
`Unreleased` 按英文在前、中文在后的顺序记录用户可见变化。服务端日志 MUST 包含 session id、
操作、耗时和退出码，但 MUST NOT 包含 prompt/assistant 文本或文件内容。

#### Scenario: 排查失败

- **WHEN** checkpoint 连续失败
- **THEN** 日志可按 session id 找到最后一次 fodelta 命令、耗时、退出码和截断后的 stderr

#### Scenario: 阅读文档

- **WHEN** 开发者查看 `AGENTS.md`
- **THEN** 能找到 checkpoints 主题说明，并知道它不会 restore 工作区
