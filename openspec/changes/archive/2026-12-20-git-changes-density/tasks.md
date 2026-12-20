# Tasks

## 1. 有界进程输出

- [x] 1.1 在 `crates/pi-star-tools/src/utils/process.rs` 增加 `CappedOutput` 与
      `output_with_timeout_capped(command, timeout, max_stdout_bytes)`
- [x] 1.2 达到字节上限时杀死子进程并返回 stdout 前缀，保留 stderr 以排错；超时路径继续不 join
      可能被孙进程占用的管道
- [x] 1.3 单测：正常输出、超时、超字节、`-z` 尾部半条记录、stderr 保留

## 2. 状态列表（L1）

- [x] 2.1 `git.rs` 拆分查询：`status --porcelain=v2 --branch -uno -z`（已跟踪） +
      `ls-files --others --exclude-standard -z`（未跟踪，封顶读取）
- [x] 2.2 合并、去重、按路径排序；`GitFileStatus` 增加 `kind: file | directory`
- [x] 2.3 新增并集中定义上限常量：`MAX_STATUS_FILES`、`MAX_UNTRACKED_FILES`、
      `MAX_UNTRACKED_BYTES`、`MAX_STATUS_BYTES`、`MAX_DIR_FILES`、`MAX_DIR_BYTES`
- [x] 2.4 未跟踪截断时追加 `ls-files --others --exclude-standard --directory -z` 的折叠目录行
- [x] 2.5 全量 `git diff --numstat HEAD` 改为 `stats=1` 可选；默认不执行，`additions` /
      `deletions` 仍返回 0
- [x] 2.6 `FileExplorer` 的 `fetchGitStatus` 显式传 `stats=1`；Changes 面板不传
- [x] 2.7 计数语义：已跟踪计数精确；`untrackedTruncated` 为 true 时 `untrackedCount` 为下限
- [x] 2.8 单测：未跟踪目录逐文件（替换 `an_untracked_directory_is_one_entry_not_every_file`）、
      嵌套仓库仍折叠、截断标记、目录降级、排序、staged+untracked 合并、stats 开关

## 3. 单文件 diff（L2）

- [x] 3.1 `diff_scoped_with_context` 改为先判断目录，再用限定 pathspec 的
      `git status --porcelain=v2 --untracked-files=normal -z -- <path>` 判断状态
- [x] 3.2 `GitDiffResponse` 增加 `kind: text | binary | too_large | directory | no_changes |
      unsupported`、`additions`、`deletions`、`truncated`；保留 `supported` / `patch` / `status`
- [x] 3.3 `git diff` 输出走封顶读取（`MAX_DIFF_BYTES`）；未跟踪文件继续保留 256 KiB / UTF-8 /
      NUL 检查
- [x] 3.4 从 patch 统计增删行，供 diff 头部使用
- [x] 3.5 单测：目录、二进制、过大、无变更、目录内未跟踪文件、rename、staged/unstaged、
      patch 截断

## 4. 目录展开接口

- [x] 4.1 新增 `GET /api/git/untracked?cwd=&path=&limit=500`，校验绝对路径、仓库根、
      `is_dir()`、root allow-list
- [x] 4.2 执行 `ls-files --others --exclude-standard -z -- <dir>/`，复用封顶读取与
      `MAX_DIR_FILES` / `MAX_DIR_BYTES`；返回 `{ path, files, truncated }`
- [x] 4.3 集成测试：目录展开逐文件、limit 生效、越权/仓库外路径 403/400

## 5. 前端列表

- [x] 5.1 `git-types.ts` 同步新字段与 `kind`
- [x] 5.2 `ChangesView` 增加总数头部（唯一路径数，截断时 `N+`）与底部「显示更多」
- [x] 5.3 目录行：`▸/▾`、目录名、展开状态；点击调用 `/api/git/untracked`，子文件缩进渲染
- [x] 5.4 目录展开缓存 `Map<dirPath, {files, loading, truncated, error}>`，刷新/切仓库/切 tab 清空
- [x] 5.5 列表分页渲染：默认 200 行，每次追加 200；目录子列表同样分页
- [x] 5.6 status 返回后校验 `selectedFilePath`，不在列表/已展开目录时清空选中；可自动高亮首项
      但不发 diff 请求

## 6. 前端 diff 与文案

- [x] 6.1 diff 请求期间显示骨架屏，切换文件时中止上一个请求（沿用 AbortController）
- [x] 6.2 LRU diff 缓存：key `${repo}\0${path}\0${scope}\0${context}`，上限 20 条或 16 MiB，
      刷新/切仓库清空
- [x] 6.3 按 `kind` 显示 binary / too_large / directory / no_changes / unsupported 文案
- [x] 6.4 patch `truncated` 时在 diff 底部提示“补丁过大，已截断”
- [x] 6.5 三套 i18n 新增/修正：`git.changedFiles`、`git.showMore`、`git.expandDir`、
      `git.untrackedTruncated`、`git.diff*`、`git.filesTruncated`
- [x] 6.6 二进制图片预览：按扩展名识别图片，新增 `/api/git/blob` 读取 HEAD/index/worktree
      版本，并排显示修改前/后；SVG 文本 diff 额外提供“两者 / 代码 / 预览”切换
- [ ] 6.7 前端测试：分组 + 目录行、截断文案、缓存 key、`kind` 映射、选中项校验

## 7. 验证

- [ ] 7.1 手工/脚本场景：40 文件未跟踪目录、2000+ 文件、10 万未忽略文件、嵌套仓库、256 KiB+
      新文件、二进制、rename、conflict
- [ ] 7.2 记录 status / diff 的 P50/P95 与峰值内存，确认未跟踪枚举不会超过字节上限
- [x] 7.3 `cargo fmt` / `cargo test` / `npm run typecheck` / `npm test` 全绿
