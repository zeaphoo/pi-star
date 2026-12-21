# Design

## 现状

- `lib/patch.ts`：`parseUnifiedPatch()` → `SplitDiffFile[]`，每行 `{ left, right }`；
  `unifiedDiffLines()` 把同一份数据摊回单栏。
- `FileViewer.tsx::DiffView`：单栏 + `buildDiffHighlightPlan` / `useHighlightedSegments`
  高亮 + 3 行上下文折叠 + wrap 开关。
- `GitDiffView.tsx`：单栏 + 同一套高亮 + 逐文件头/统计 + gap 展开。
- `MessageView.tsx::PatchDiffFiles`：已并排（桌面）但纯文本、无高亮。

## 决策

### 1. 手动选项，不做自动

`DiffOptions = { display: "unified" | "split"; hideWhitespace: boolean }`，默认
`{ unified, false }`，用 `lib/stored-choice.ts` 存到 `pi-star:diff-options:v1`。
FileViewer 与 Git 面板共享；不监听宽度。窄面板选 Split 也照常渲染（两栏 wrap），
切回 Unified 即可。

### 2. Diff Options 弹层

`components/DiffOptionsMenu.tsx`：图标按钮 + 锚定弹层（portal/绝对定位均可），
两个分组：

- Whitespace：复选框 + 说明文字；
- Diff display：两个 radio。

入口：FileViewer diff 工具栏、GitWorkspace 的 diff 头部（覆盖 Changes/History/commit）。

### 3. 并排渲染

`components/SplitDiffView.tsx`（单文件、纯展示）：

- 用 `unifiedDiffLines(file)` + 游标把每行映射到 unified 索引：
  - hunk/gap：整行；
  - context：左右共用同一段高亮；
  - removed/added：左取 removed、右取 added。
- 复用 `diffLineHtml(line, index, plan, highlighted)`；不新增 Prism 调用。
- grid 两列 `minmax(0,1fr)`；行号 + `+/-/空格` + 内容；empty 灰底；
  hunk/gap `grid-column: 1/-1`；重命名显示 `旧路径 | 新路径` sticky 列头。
- Split 下始终 wrap；FileViewer 隐藏 wrap 开关。
- 代码列 `dir="ltr"`；行号/标记 `user-select: none`。

### 4. Hide whitespace

- `git.rs`：新增 `diff_scoped_with_origin_and_whitespace(...)` 与
  `commit_diff_with_context_and_whitespace(...)`，在原参数上追加
  `--ignore-all-space`；旧函数委托 `false`，避免改动现有调用。
- 路由：`/api/git/diff`、`/api/git/commit-diff` 增加 `whitespace=ignore`。
- 前端：FileViewer 的 `fetchGitDiff`、GitWorkspace 的 diff/commit-diff 请求带参数；
  缓存 key 包含 `hideWhitespace`；切换后重新请求。
- 统计 `additions/deletions` 来自过滤后的 patch；文件列表计数不变。
- pi-star 暂无逐行/逐块暂存；将来加入时在 `hideWhitespace` 下禁用。展开上下文、
  选择复制、复制 patch 保留。

## 接入点

- `FileViewer.tsx`：`DiffView` 增加 `display`；Split 分支按文件渲染 `SplitDiffView`；
  toolbar 增加 `DiffOptionsMenu`；wrap 按钮只在 Unified 显示；请求/缓存带 whitespace。
- `GitWorkspace.tsx`：diff 请求与缓存带 whitespace；diff 头部加 `DiffOptionsMenu`。
- `GitDiffView.tsx`：`display` prop；`GitDiffFile` Split 分支；保留 header/stats/右键菜单。

## 边界

纯新增/删除、重命名、`\ No newline`、超长行、多 hunk、removed/added 不等、大 patch
折叠/高亮上限、二进制/图片，均沿用现有行为。

## 测试

- `lib/diff-options.test.mjs`：默认值、解析、持久化。
- `components/SplitDiffView.test.mjs`：行号、`+/-`、empty、hunk/gap、列头、高亮。
- `components/DiffOptionsMenu.test.mjs`（或源码级）：radio/checkbox 回调。
- Rust：`-w` 参数、路由 query、whitespace-only 改动返回 `no_changes`。
- FileViewer/GitWorkspace：请求参数、缓存 key、wrap 开关条件。
