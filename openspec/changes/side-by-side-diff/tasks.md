# Tasks

## 1. 选项与弹层

- [x] 1.1 `ui/src/lib/diff-options.ts`：`DiffOptions`、默认值、`createStoredChoice`
- [x] 1.2 `ui/src/components/DiffOptionsMenu.tsx`：Whitespace 复选框 + Unified/Split radio
- [x] 1.3 i18n（en / zh-CN / zh-TW）与弹层样式
- [x] 1.4 单测：默认值/解析/持久化、菜单回调

## 2. 后端 whitespace

- [x] 2.1 `git.rs` 新增带 `ignore_whitespace` 的 diff / commit-diff 变体，旧函数委托
- [x] 2.2 `/api/git/diff`、`/api/git/commit-diff` 接受 `whitespace=ignore`
- [x] 2.3 单测：whitespace-only 改动在忽略后为 `no_changes`；带 `-w` 的 patch

## 3. 并排渲染

- [x] 3.1 `ui/src/components/SplitDiffView.tsx`：配对行映射、高亮、行号、empty、hunk/gap、列头
- [x] 3.2 样式：两列 grid、分隔线、列头、wrap
- [x] 3.3 单测：行号/标记/empty/gap/列头/高亮注入

## 4. FileViewer

- [x] 4.1 `DiffView` 接受 `display`；Split 分支渲染 `SplitDiffView`
- [x] 4.2 diff 工具栏加 `DiffOptionsMenu`；wrap 开关只在 Unified 显示
- [x] 4.3 请求与缓存带 `whitespace=ignore`；切换后重新请求
- [x] 4.4 源码级/渲染级测试

## 5. Git 面板

- [x] 5.1 `GitDiffView` 接受 `display`；Split 分支渲染 `SplitDiffView`
- [x] 5.2 diff 头部加 `DiffOptionsMenu`；请求与 LRU 缓存带 whitespace
- [x] 5.3 测试：参数、缓存 key、Split 渲染

## 6. 收尾

- [x] 6.1 `CHANGELOG.md` 的 `[Unreleased]`
- [x] 6.2 `docs/upstream-pi-web*.md` 记录来源（pi-web 0.19 的 `1cea5e8d` + GitHub Desktop 选项）
- [x] 6.3 typecheck / 全量测试 / build
