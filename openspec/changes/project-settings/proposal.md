# Proposal

## Why

项目目前只有文件夹名和旧 `session-ui-state.json` 里的临时别名，无法在侧边栏和工作台中区分多个项目，
也没有承载后续按项目个性化设置（默认模型、工具预设等）的统一位置。把项目名称、颜色及后续设置放进
独立项目设置存储，比继续往会话侧边栏状态或工作区布局文件里添加字段更清晰。

## What Changes

- **独立项目设置存储**：`<data_dir>/state/project-settings.json` 按 `projectKey` 保存
  `appearance.name`、`appearance.color`（语义色 id）与未来设置 section，提供
  `GET/PATCH /api/project-settings`，原子写、校验与 revision。
- **项目名称迁移**：启动时把 `session-state.json` 的旧 `projectNames` 迁入
  `project-settings.json` 的 `appearance.name` 并从会话状态移除；已有新名称优先。
- **项目颜色**：8 个项目色 + 默认色，主题感知 `--project-*` token，满足 WCAG AA；项目名称在
  侧栏分组、归档分组、日期列表、项目上下文栏、项目选择器和搜索结果中着色。
- **UI 入口**：项目菜单内快捷调色板、项目设置弹层（名称 + 颜色）；项目上下文菜单可打开同一弹层。
- **客户端状态**：`useProjectSettings` 负责 GET、localStorage 首屏缓存、乐观 PATCH 与失败回滚、
  窗口聚焦重读。

## Capabilities

### New Capabilities

- `project-settings`: 项目个性化设置的存储、迁移、API、颜色 token、UI 入口和显示契约。

### Modified Capabilities

<!-- 无：既有会话侧边栏状态、工作区布局与 pi 协议文件不变；仅迁移旧项目名称字段。 -->

## Impact

- `crates/pi-star-core/src/config.rs`、新增 `project_settings.rs`、`crates/pi-star/src/routes/project_settings.rs`、
  `state.rs`、`app.rs`、集成测试。
- `ui/src/lib/project-settings.ts`、`ui/src/hooks/useProjectSettings.ts`、`ProjectSettingsDialog.tsx`、
  `SessionSidebar.tsx`、`SessionTree.tsx`、`ProjectContextBar.tsx`、`ProjectWorktreePicker.tsx`、
  `SessionSearch.tsx`、`AppShell.tsx`、`globals.css` 与五套 locale。
- 文档 `docs/development*.md`、`docs/agents/settings.md`、`CHANGELOG.md`。
