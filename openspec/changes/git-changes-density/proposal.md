# Proposal

## Why

Changes 面板目前只显示一行 `A site`：`site/` 是一个未跟踪目录，`git status` 用
`--untracked-files=normal` 把整棵目录折叠成一条记录，前端既没有展开入口，也没有逐文件信息。
和 GitHub Desktop 的 40 行文件列表相比，用户看不到“到底改了什么”，只能逐个去终端里找。

同时，当前实现还有两个信息与性能上的问题：

- `GET /api/git/status` 每次都跑一次全量 `git diff --numstat HEAD` 来填 `additions` /
  `deletions`。Changes 面板不用这两个字段，但 `FileExplorer` 的变更汇总（`FileExplorer.tsx:1618`）
  要用；也就是说，每次打开 Changes、刷新或窗口聚焦，都可能为一份旧文件树汇总付一次全量 diff。
- 每次点击文件请求 diff 时，`git::diff_scoped_with_context` 都会对**整个仓库**重新跑一遍
  `git status` 来确认这一个文件的状态，点击 40 个文件就是 40 次全仓库扫描。
- 超过 2000 个文件时直接截断，只给一句“只列出前 2000 个”，没有继续加载或按目录查看的入口。

目标不是把 Changes 面板做成完整的暂存/提交客户端，而是把“变更列表”的信息密度恢复到一个
可用水平，同时保持“一次响应有硬上限、内容按需加载”的安全前提。

## What Changes

- 未跟踪文件改为逐文件枚举：后端用 `git ls-files --others --exclude-standard -z` 取未跟踪
  列表，而不是让 `git status` 折叠目录；保留进程级字节上限与超时，超限时返回已读部分并标记
  `untrackedTruncated`。
- 已跟踪变更与未跟踪列表拆成两次轻量查询：`git status --porcelain=v2 --branch -uno` 保证
  已跟踪变更及其计数完整；未跟踪列表单独封顶。两者合并、按路径排序后返回。
- 把状态接口的全量 `--numstat` 改成可选参数 `stats=1`：Changes 面板不请求，`FileExplorer`
  继续拿 `+N -N` 汇总；字段保留，未请求时置 0。
- 未跟踪列表被截断时，额外返回折叠目录（`git ls-files --others --directory`），前端以可展开
  的目录行呈现；新增 `/api/git/untracked` 按目录懒加载，仍需遵守同样的数量/字节上限。
- `GET /api/git/diff` 不再为了判断状态而全仓库跑一遍 `git status`，改为限定 pathspec 的单文件
  查询；返回明确的 `reason`（`text` / `binary` / `too_large` / `directory` / `no_changes` /
  `unsupported`）与补丁字节上限，避免“没有文本变更”这种误导文案。
- 前端 Changes 列表增加：总数头部、逐文件状态、截断提示与“加载更多”、未跟踪目录展开、
  diff 加载中/失败状态、最近若干文件的 diff 缓存；列表超过阈值时使用窗口化渲染。
- 更新中英繁三套 i18n 文案和现有测试（现有 `an_untracked_directory_is_one_entry_not_every_file`
  的行为将被有意改变）。

## Capabilities

### New Capabilities

- `git-changes-list`: Changes 面板的分层数据模型——有界的状态列表、未跟踪文件枚举与目录展开、
  按需 diff、截断/失败的可解释状态。

### Modified Capabilities

<!-- 主 specs 目录尚未包含 git-changes-list；本变更新增该能力。 -->

## Impact

- 后端：`crates/pi-star-core/src/git.rs`（状态读取、未跟踪枚举、单文件 diff、上限常量）、
  `crates/pi-star/src/routes/git.rs`（`/git/status`、`/git/diff`，新增 `/git/untracked`）、
  `crates/pi-star-tools/src/utils/process.rs`（带字节上限的进程输出）。
- 前端：`ui/src/components/GitWorkspace.tsx`、`ui/src/components/GitDiffView.tsx`、
  `ui/src/components/FileExplorer.tsx`（改为显式请求 `stats=1`）、`ui/src/lib/git-types.ts`、
  `ui/src/lib/git-workspace.ts`、三套 i18n 文案。
- 行为：未跟踪目录默认逐文件展示；超限时可继续展开目录并加载更多；diff 失败会给出具体原因。
- 非目标：暂存/取消暂存/丢弃/提交等写操作；提交历史视图的改造；文件监听或自动轮询。
