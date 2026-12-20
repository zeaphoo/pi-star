# Design

## Context

### 现状链路

- `GET /api/git/status` → `git::status`（`crates/pi-star-core/src/git.rs:82`）
  - `read_porcelain_v2` 使用 `git status --porcelain=v2 --branch --untracked-files=normal -z`
    （`git.rs:565`），未跟踪目录被折叠成一条 `? site/`。
  - 结果按 `MAX_STATUS_FILES = 2000` 截断（`git.rs:50`、`git.rs:98`），超出只置
    `filesTruncated`，没有“加载更多”。
  - 额外执行一次全仓库 `git diff --numstat HEAD`（`git.rs:111`、`git.rs:337`）。
    `GitWorkspace.tsx` 不读 `additions` / `deletions`，但 `FileExplorer.tsx:1618` 的变更
    汇总要读；于是每次打开 Changes、刷新或窗口聚焦，都可能为一份文件树汇总付一次全量 diff。
- Changes 面板（`ui/src/components/GitWorkspace.tsx:205`）把文件分成 conflicts / staged /
  unstaged / untracked 四组，每行只渲染状态字母、文件名和父目录（`GitWorkspace.tsx:910`），
  没有目录展开、总数头部、逐文件统计或“更多”入口。
- 点击文件后 `GET /api/git/diff` → `git::diff_scoped_with_context`（`git.rs:138`）
  - 先对**整个仓库**再跑一次 `read_porcelain` 判断状态（`git.rs:162`），大仓库上每次点击
    都要全量扫描。
  - 未跟踪目录本身不是文件，`read_to_string` 失败，最终返回 `supported: false`，前端显示
    “没有文本变更”，用户无法知道“这是一个目录，里面有 40 个文件”。
- 因此截图里的 `A site` 不是数据丢失，而是**目录折叠 + 无展开入口 + 无原因说明**叠加的结果。

### 复现

```bash
git init demo && cd demo
mkdir -p site/public/images site/src/pages
touch site/.gitignore site/package.json site/public/favicon.svg site/src/pages/index.astro
git status --porcelain=v1          # ?? site/
git status --porcelain=v1 -uall    # ?? site/.gitignore … 每个文件一行
git ls-files --others --exclude-standard   # 同样是逐文件
```

GitHub Desktop 的 40 行列表等价于 `-uall` / `ls-files` 的结果。

## Goals / Non-Goals

**Goals:**

- 未跟踪目录默认逐文件展示，接近 GitHub Desktop 的信息密度。
- 首次状态请求始终有硬上限（行数 + 字节数 + 超时），任何仓库规模都不会冻住后端或渲染器。
- 文件内容继续按点击懒加载；diff 请求不再全仓库扫描。
- 截断、目录、二进制、过大、无变更等状态都能被 UI 解释，而不是统一落到“没有文本变更”。
- 保持现有 API 字段兼容，前端可分阶段接入。

**Non-Goals:**

- 不实现暂存/取消暂存/丢弃/提交（Changes 面板仍是只读浏览器）。
- 不实现文件监听、自动轮询或后台索引；仍由打开面板、刷新按钮、窗口聚焦触发。
- 不改造 History 的提交列表与提交 diff 交互（已逐文件懒加载）。
- 不新增原生依赖或 Tauri command。

## Decisions

### 1. 三层加载模型

沿用用户提出的方向，把数据拆成三层，每层独立封顶：

| 层 | 内容 | 触发 | 上限 |
| --- | --- | --- | --- |
| L1 状态列表 | 路径、状态、index/worktree 标记、计数 | 打开 Changes、刷新、聚焦 | 行数 + 字节 + 超时 |
| L2 文件内容 | 单个文件的 patch、增删行、原因 | 点击文件 | 补丁字节 + 超时 |
| L3 上下文 | 同一文件扩大 `--unified=N` | 点击 diff 间隙 | `context ≤ 200`（现有） |

L1 不读文件内容；L2 一次只取一个文件；L3 复用 L2 接口。

```
打开 Changes
  └─ GET /git/status                                L1（有界列表）
       ├─ git status -uno               已跟踪，完整
       ├─ git ls-files --others         未跟踪，封顶读取
       └─ 若截断：ls-files --directory → 目录行
            └─ 点击目录 → GET /git/untracked        按目录懒加载
点击文件
  └─ GET /git/diff                                  L2（单文件内容）
       └─ 点击 diff 间隙 → GET /git/diff?context=N  L3（扩大上下文）
```

### 2. 未跟踪文件：进程级封顶的 `ls-files`，而不是直接 `-uall`

候选方案：

| 方案 | 优点 | 问题 |
| --- | --- | --- |
| A. 单次 `status -uall` | 一次调用、语义最全 | git 会流式输出整棵树，但当前 `output_with_timeout` 先把 stdout 全部收进内存；未忽略的大目录（如没有 `.gitignore` 的 `node_modules`）会生成巨量条目，代码注释里退回 `-unormal` 的原因正是这个 |
| B. `status -uno` + `ls-files --others` 封顶读取 | 已跟踪信息永远完整；未跟踪部分有明确硬上限 | 两次 git 调用（通常各几毫秒） |
| C. 默认只显示目录，点击再展开 | 首屏最省 | 每个未跟踪目录都要多点一次，和 GitHub Desktop 差距仍大 |

**选择 B**，并用 C 作为截断后的降级路径：

1. 已跟踪变更：`git status --porcelain=v2 --branch --untracked-files=no -z`。
   - 已跟踪文件的 staged/unstaged/conflict 信息与计数完整，不受未跟踪规模影响。
2. 未跟踪文件：`git ls-files --others --exclude-standard -z`，用带字节上限的读取器，读到
   `MAX_UNTRACKED_BYTES`（默认 2 MiB）即停止并杀死子进程。
   - 复用 git 的 `.gitignore` 规则；嵌套仓库仍只返回目录本身（实测 `site/`），不会钻进
     子仓库的 `node_modules`。
3. 合并、按路径排序；同一路径仍只保留一条记录（staged + unstaged 同时存在时由
   `indexStatus` / `worktreeStatus` 表达，前端继续分两组展示）。
4. 如果第 2 步被截断：
   - 再跑一次 `git ls-files --others --exclude-standard --directory -z`（只返回折叠目录，极轻），
     把未覆盖的目录作为 `kind: "directory"` 行返回；
   - 前端渲染为可展开行，点击调用新的 `/api/git/untracked` 按目录加载；
   - 目录加载同样有 `MAX_DIR_FILES` / 字节上限，超出显示“继续加载”。
5. 行数上限按类别分别执行：已跟踪最多 `MAX_STATUS_FILES`，未跟踪最多
   `MAX_UNTRACKED_FILES`，合并后最多 `MAX_STATUS_FILES + MAX_UNTRACKED_FILES`。这样已跟踪
   条目不会因为未跟踪目录太大而被挤出列表；任一类超限都置 `filesTruncated`，并让该类走目录
   降级或“显示更多”，不静默丢弃。

这样正常仓库（截图里的 40 个文件）一次就拿到完整列表；异常仓库最多付出 2 MiB 读取 + 一次
折叠目录查询，绝不把整棵树搬进内存。

替代方案 A 被放弃的原因不是语义，而是无法在“读到一半”时停下来——`Command::output` 会先把
stdout 收完；除非改进程读取逻辑，否则行数上限只是 renderer 的止血，不是内存/扫描的止血。

### 3. `status` 拆两次查询，并把 numstat 改成按需

- 第 1 次查询保留 branch/ahead/behind 与所有已跟踪条目。
- 第 2 次查询只负责未跟踪路径。
- `git diff --numstat HEAD`（`git.rs:111`、`git.rs:337`）仍然保留，但改成 `stats=1` 时才执行：
  - `FileExplorer` 需要全局 `+N -N` 汇总，显式传 `stats=1`；
  - Changes 面板只需路径/状态，不传，省掉全量 diff；
  - 响应字段始终存在，未请求时 `additions` / `deletions` 为 0，保持结构兼容。
- `--numstat HEAD` 本身不包含未跟踪文件，所以汇总一直只算已跟踪变更；这是现有行为，不在
  本次变更里修复（要准确统计未跟踪行数就得读文件内容，成本更高）。

### 4. 给 git 输出加字节上限

在 `crates/pi-star-tools/src/utils/process.rs` 增加：

```rust
pub struct CappedOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Reader hit the byte cap; the child was killed and stdout is a prefix.
    pub truncated: bool,
}

pub fn output_with_timeout_capped(
    command: &mut Command,
    timeout: Duration,
    max_stdout_bytes: usize,
) -> io::Result<CappedOutput>;
```

实现要点：

- stdout reader 线程按块读取，累计到上限后继续排空但不再保存（或直接停止保存并置
  `truncated`），主线程轮询到 `truncated` 立即 `kill()`；stderr 仍保留少量用于排错。
- 与现有 `output_with_timeout` 一样，超时路径不 join 可能被孙进程占用的管道。
- `-z` 输出被截断时，最后一个 NUL 之后可能是半条记录：解析前若 `truncated`，丢弃最后一个
  不完整片段（`split('\0')` 的末尾元素）。
- 所有上限都放在 core 层常量里，route 层不重复定义。

### 5. 未跟踪列表截断后的目录降级

新增 `GET /api/git/untracked?cwd=<repo>&path=<dir>&limit=500`：

```json
{
  "path": "/repo/site",
  "files": [
    { "filePath": "/repo/site/package.json", "status": "untracked", "code": "A",
      "indexStatus": "?", "worktreeStatus": "?", "kind": "file" }
  ],
  "truncated": false
}
```

- 只接受仓库内、`is_dir()` 的路径；沿用 `/api/git/status` 的 root allow-list 校验。
- 后端执行 `git ls-files --others --exclude-standard -z -- <dir>/`，同样走封顶读取。
- `limit` 默认 500，上限为 `MAX_DIR_FILES`（默认 500）；返回顺序稳定（git 已按路径排序）。
- 目录行本身不可 diff；前端点击只切换展开，不设置 `selectedFilePath`。

### 6. 单文件 diff：pathspec 限定 + 可解释原因

`diff_scoped_with_context` 不再对全仓库跑 `read_porcelain`：

1. 先用 `std::fs::metadata` 判断目标是否为目录；是则直接返回
   `{ supported: false, kind: "directory" }`。
2. 用 `git status --porcelain=v2 --untracked-files=normal -z -- <path>` 只查这个路径。
   路径是未跟踪目录里的文件时，`-unormal` 也会返回 `? site/a.txt`（已实测），所以不需要
   `-uall`。
3. 未跟踪分支保留现有逻辑：大小 ≤ 256 KiB、UTF-8、无 NUL，读内容生成 `added_patch`。
4. 已跟踪分支保留现有 `git diff [--cached|HEAD] -- <path>` 逻辑；`git diff` 输出也走封顶
   读取，超过 `MAX_DIFF_BYTES`（默认 2 MiB）返回已读前缀并置 `truncated: true`。

响应改为：

```json
{
  "supported": true,
  "kind": "text",
  "status": "untracked",
  "patch": "diff --git ...",
  "additions": 12,
  "deletions": 0,
  "truncated": false
}
```

失败时：

```json
{ "supported": false, "kind": "binary", "status": "modified" }
```

`kind` 枚举：`text` / `binary` / `too_large` / `directory` / `no_changes` / `unsupported`。
`supported` 保留，`kind !== "text"` 时前端不再笼统显示“没有文本变更”。

二进制图片额外走预览：前端按扩展名识别图片，`kind` 为 `binary` / `too_large` 时请求
`GET /api/git/blob` 取 HEAD、index 或工作区版本，并排显示修改前/后。该接口只返回图片 MIME，
单个版本上限 24 MiB，工作区版本会 canonicalize 后校验仍在仓库内。

SVG 在 Git 里是文本：`kind === "text"` 时默认显示“渲染预览 + 源码 diff”的上下分栏，并提供
“两者 / 代码 / 预览”切换，兼顾视觉变化和源码差异。

### 7. API 契约

`GET /api/git/status?cwd=...&stats=1`

- `stats=1` 时才执行全量 `git diff --numstat HEAD`；默认不执行。`FileExplorer` 的变更汇总
  使用它，Changes 面板不传。
- 响应里的 `additions` / `deletions` 始终存在：未请求 stats 时为 0。

新增/调整字段（camelCase）：

```json
{
  "isGitRepository": true,
  "repositoryRoot": "/repo",
  "branch": "main",
  "upstream": "origin/main",
  "ahead": 0,
  "behind": 0,
  "stagedCount": 2,
  "unstagedCount": 1,
  "untrackedCount": 40,
  "conflictsCount": 0,
  "files": [
    {
      "filePath": "/repo/site/package.json",
      "status": "untracked",
      "code": "A",
      "indexStatus": "?",
      "worktreeStatus": "?",
      "kind": "file"
    }
  ],
  "filesTruncated": false,
  "untrackedTruncated": false,
  "additions": 0,
  "deletions": 0
}
```

- `kind`: `"file" | "directory"`；目录只可能出现在未跟踪列表被截断后的降级结果里。
- `filesTruncated`: 任一类被截断；保留给旧客户端。
- `untrackedTruncated`: 未跟踪枚举是否被截断；为 true 时 `untrackedCount` 是下限。
- 前端“变更文件总数”使用 `files.length`（每条记录唯一路径），不再把 staged + unstaged
  重复计数求和；分类小标题继续用各自的 count。
- 排序：conflicts/staged/unstaged/untracked 分组由前端完成，后端统一按路径排序即可。

`GET /api/git/diff?cwd=&path=&scope=all|staged|unstaged&context=3`
见第 6 节。

`GET /api/git/untracked?cwd=&path=&limit=500`
见第 5 节。

`GET /api/git/blob?cwd=&path=&rev=worktree|index|head`
返回图片字节；`rev=head` 用 `git show HEAD:<path>`，`index` 用 `:<path>`，`worktree` 读磁盘。

### 8. 前端数据流与渲染

- **列表状态**：`status.files` → `useMemo` 分组，保持现有四组；新增 `directoryExpansion`
  state：`Map<dirPath, { files, loading, truncated, error }>`。
  - 刷新、切仓库、切 tab 时清空展开缓存与 diff 缓存。
  - 顶部 tab 的变更数字改用唯一路径数（`files.length`，截断时 `N+`），不再把 staged +
    unstaged + untracked 相加（同一文件会重复计数）；分组小标题仍用各自 count。
- **目录行**：`kind === "directory"` 渲染 `▸/▾`、目录名、`未跟踪` 提示；点击只切换展开。
  展开后子文件缩进渲染，点击子文件走正常 `onSelectFile`。
- **截断**：列表底部显示“已显示前 N 个变更”+「加载更多」或目录行；不再只显示一句顶部
  提示。`filesTruncated` 为 true 时，总数显示 `N+`。
- **渲染量**：不引入虚拟列表依赖；列表默认渲染前 200 行，「显示更多」每次追加 200 行
  （目录展开同样分页）。2000 行是硬上限，分页足以避免一次挂载过多 DOM。
- **diff 缓存**：`Map<key, GitFileDiffResponse>`，key 为
  `${repo}\0${path}\0${scope}\0${context}`；LRU 上限 20 条或 16 MiB（按 patch 长度估算），
  刷新/切仓库时清空。命中时同步显示，未命中时显示骨架屏。
- **加载/失败**：diff 请求保留 `AbortController`（现有），切换文件时中止上一个请求；
  新请求期间显示 skeleton，而不是继续显示上一个文件的 patch。失败按 `kind` 映射文案：
  - `binary` → “二进制文件，无法显示文本变更”
  - `too_large` → “文件过大，已截断/无法显示”
  - `directory` → “这是一个目录，展开后选择文件”
  - `no_changes` → “该范围没有文本变更”
  - `unsupported` → “无法读取该文件的变更”
- **选中项校验**：status 返回后，如果 `selectedFilePath` 不在新列表中（且不在已展开目录
  中），清空选中，避免 diff 404。没有选中且列表非空时可选自动选中第一项——建议实现，
  与 GitHub Desktop 一致；若不希望自动发 diff 请求，可只高亮不请求，待点击再取。
- **i18n**：三套 messages 同步新增 `git.changedFiles`、`git.showMore`、`git.expandDir`、
  `git.untrackedTruncated`、`git.diffBinary`、`git.diffTooLarge`、`git.diffDirectory`、
  `git.diffNoChanges`、`git.diffUnsupported`；`git.filesTruncated` 的 `{count}` 改为返回行数，
  不再暗示“前 N 个就是全部”。

### 9. 上限常量（core 层单点定义）

| 名称 | 默认值 | 作用 |
| --- | --- | --- |
| `MAX_STATUS_FILES` | 2000 | 已跟踪文件记录上限（每类分别计算） |
| `MAX_UNTRACKED_FILES` | 2000 | 未跟踪文件枚举上限（每类分别计算） |
| `MAX_UNTRACKED_BYTES` | 2 MiB | 未跟踪 `ls-files` stdout 上限 |
| `MAX_STATUS_BYTES` | 2 MiB | `status -uno` stdout 上限（防御异常 index） |
| `MAX_DIR_FILES` | 500 | 单次目录展开上限 |
| `MAX_DIR_BYTES` | 1 MiB | 单次目录展开 stdout 上限 |
| `MAX_UNTRACKED_DIFF_BYTES` | 256 KiB | 单个新文件内容读取上限（现有） |
| `MAX_DIFF_BYTES` | 2 MiB | 单文件 patch 输出上限 |
| `GIT_TIMEOUT` | 12s | 沿用现有超时 |

所有值集中为 `const`，测试可引用；后续如需设置项再抽配置。

### 10. 失败与降级语义

- `status` 超时/失败：保留上一次 `status`（现有行为），顶部显示错误条，不清空列表。
- 未跟踪枚举超限：`untrackedTruncated = true`，返回已读文件 + 折叠目录；已跟踪超限则
  置 `filesTruncated`，分类计数变为下限（仅当已跟踪变更超过 2000 时发生，极罕见）；两者都
  不静默丢数据。
- `ls-files` 被 kill 导致最后一条记录不完整：丢弃尾部片段并置 truncated。
- 目录展开失败：该目录行显示内联错误与“重试”，不影响其他文件。
- diff 读取失败：按 `kind` 显示原因；`supported: false` 不再等同于“没有文本变更”。
- 路径校验：`/git/untracked` 与 `/git/diff` 都要求绝对路径、位于允许的仓库根内；目录展开
  额外要求 `is_dir()`，防止用 pathspec 探测仓库外内容。

### 11. 兼容性

- 所有现有字段保留：`files`、`filesTruncated`、`additions`、`deletions`、`supported`、
  `patch`、`status`。
- 新字段均为可选项；旧前端不认识 `kind` 时仍按原逻辑工作，只是看不到目录展开。
- 现有测试
  `an_untracked_directory_is_one_entry_not_every_file`（`git.rs:1116`）描述的是旧行为，
  本变更会改为断言“未跟踪目录展开为逐文件记录”；这是有意的行为变更。

## Risks / Trade-offs

- **两次 git 调用**：`status -uno` + `ls-files` 在普通仓库约多几毫秒；换来已跟踪信息不受
  未跟踪规模影响。可在有 `core.fsmonitor` / untracked cache 的仓库上进一步摊薄。
- **`ls-files` 仍然要遍历未跟踪目录**：字节上限只能限制内存与 IPC，不能限制 git 的磁盘
  遍历时间；12s 超时与目录降级是兜底。若实测仍慢，可在后续把未跟踪枚举也移到按目录懒加载。
- **目录降级后的展开**会多一次请求；只在截断时发生，正常仓库无感。
- **patch 截断**可能切断 hunk；前端需要容忍不完整 patch 并在底部提示，不能假设最后一个
  hunk 完整。
- **rename 的 scoped status**：`git status -- <newpath>` 会把重命名报告成 `A`，因此选中
  重命名文件时展示的是“新文件全文”，不是 rename diff。列表本身仍由全量 status 标成 `R`。
  后续可在 `GitFileStatus` 里带 `originalPath` 并传给 diff，消除这个差异。
- **删除 numstat**：`stats` 默认关闭，只有 `FileExplorer` 显式请求；外部客户端如果依赖
  `additions` / `deletions` 的旧默认值，需要加 `stats=1`。字段仍在，只是未请求时为 0。
- **2000 行上限**对超大 monorepo 仍可能截断；目录分页/加载更多是缓解，不是无限浏览。

## Migration Plan

1. **进程层**：新增 `output_with_timeout_capped` 与单测（正常、超时、超字节、尾部半条记录）。
2. **core**：拆分 tracked/untracked 查询，接上限；`numstat` 改为 `stats=1` 可选；更新/新增
   单测（未跟踪目录逐文件、嵌套仓库仍折叠、截断、排序、计数、stats 开关）。
3. **routes**：`/git/status` 返回新字段；`/git/diff` 改为 scoped status + `kind` + patch 上限；
   新增 `/git/untracked`；补集成测试（含目录内文件 diff、越权路径）。
4. **前端类型/列表**：`git-types.ts` 加 `kind` / 新字段；ChangesView 渲染目录行、总数、分页、
   截断提示；三套 i18n。
5. **前端 diff**：按 `kind` 显示状态、骨架屏、LRU 缓存、选中项校验。
6. **验证**：2000 文件仓库、10 万未忽略文件的未跟踪目录、256 KiB+ 新文件、二进制文件、
   嵌套仓库、rename/conflict 各跑一遍；记录 status/diff 的 P50/P95。

## Open Questions

- 上限值是否按产品预期调整（2000 / 2 MiB 是保守默认；GitHub Desktop 本身也会截断大仓库）。
- Changes 行是否需要逐文件 `+N -N`？GitHub Desktop 的 Changes 列表默认不显示行数，建议
  首版不做；若要，从 L2 patch 统计，避免额外 git 调用。
- 是否需要在本次一并加入暂存/取消暂存？当前面板是只读的，加入后列表行需要复选框与批量
  操作，建议单独变更。
- 自动选中首个文件是否触发一次 diff 请求，还是仅高亮？建议仅高亮，点击才请求，保持
  “点击具体文件才请求内容”的约束。
