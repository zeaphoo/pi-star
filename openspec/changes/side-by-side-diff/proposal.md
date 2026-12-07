# Proposal

## Why

文件查看器与 Git 面板的 diff 只有单栏（unified）。pi-star 的 `lib/patch.ts` 早已把
unified patch 解析成左右配对的 `SplitDiffFile`，工具卡也已经有并排渲染，但两个主要 diff
面没有用上它：审一个改动时，旧行和新行上下相隔，跨文件对照很费眼。

GitHub Desktop 的做法是“Diff Options”里的手动选项：Unified / Split，再加一个
“Hide whitespace changes”。这比按宽度自动切换更可控：同一个面板，用户自己决定要看哪种，
选择会记住；空白改动可以一键隐藏。

## What Changes

- **Diff Options 弹层**（文件查看器 diff 工具栏、Git 面板 diff 头部各一个入口）：
  - Whitespace：`Hide whitespace changes` 复选框，附 GitHub Desktop 同样的说明
    （隐藏空白时禁用单行/变更块交互）。
  - Diff display：`Unified` / `Split` 单选，默认 `Unified`。
  - 选择保存在 `pi-star:diff-options:v1`，两个面共享，不做按宽度自动切换。
- **并排渲染**：新增共享的 `SplitDiffView`，复用 `parseUnifiedPatch` 的配对行和现有
  `buildDiffHighlightPlan` 高亮；左旧右新、行号、`+/-`、empty、hunk、gap、重命名列头；
  Split 下始终 wrap，隐藏 wrap 开关；Git 面板的 gap 仍可展开上下文。
- **Hide whitespace changes**：后端 diff 命令加 `--ignore-all-space`（`-w`），
  `/api/git/diff` 与 `/api/git/commit-diff` 接受 `whitespace=ignore`；前端请求与缓存 key
  带上该选项；只影响 diff 内容，文件列表和状态不变。

## Out of Scope

- word-level 行内差异、三栏/合并视图、行内评论。
- 工具卡 diff 的改造（已并排；后续可统一到共享组件）。
- 逐行/逐块暂存（pi-star 目前没有；将来加入时需在隐藏空白下禁用）。
