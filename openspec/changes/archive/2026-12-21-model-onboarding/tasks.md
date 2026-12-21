# Tasks

## 1. 可用性判定与状态

- [x] 1.1 新增 `ui/src/lib/model-onboarding.ts`，实现 `showsModelOnboarding` 纯函数；新增 `ui/src/lib/model-onboarding.test.mjs` 覆盖加载中、空列表、有模型、模型错误与目录缺失，运行 `cd ui && npm test` 验证。
- [x] 1.2 在 `ui/src/hooks/useAgentSession.ts` 增加并暴露 `modelsListed`：成功解析 `/api/models` 后为 `true`，请求失败、切换目标或重新加载时重置为 `false`；在 `model-loading.test.mjs` 或新测试中覆盖成功、失败与切换场景，运行 `npm test` 与 `npm run typecheck` 验证。

## 2. 引导组件与页面接入

- [x] 2.1 新增 `ui/src/components/ModelOnboarding.tsx`：纯展示提示标题、说明与「配置模型」按钮，并在同文件提供 `useNoModelsAvailable(enabled, refreshKey)`（请求 `/api/models`，仅在成功返回空列表且无 `modelError` 时为无模型）；在 `globals.css` 添加样式、五套 locale 添加文案，新增组件/源码回归测试，运行 `npm test && npm run typecheck` 验证。
- [x] 2.2 修改 `ui/src/components/ChatWindow.tsx`：接入 `showsModelOnboarding`，加载中隐藏输入框，无模型时显示引导并隐藏输入框，出错或目录缺失时保留原有输入框与错误提示，关闭 Settings 刷新后恢复输入框；补充测试验证上述场景，运行 `npm test && npm run typecheck` 验证。
- [x] 2.3 修改 `ui/src/components/AppShell.tsx`：无项目占位页接入 `useNoModelsAvailable(showPlaceholder && !activeCwd, modelsRefreshKey)`，无模型时显示标题与引导，有模型/加载中/失败时保留现有选择项目提示；补充测试验证 `modelList` 为空、非空、失败与设置关闭后刷新，运行 `npm test && npm run typecheck` 验证。

## 3. 文档、变更记录与整体验证

- [x] 3.1 更新 `docs/agents/settings.md` 的无可用模型提示与刷新说明，确认 `Files:` 行列出新增文件且路径存在，并运行 `cd ui && node --experimental-strip-types --test src/app/agent-docs.test.mjs` 验证。
- [x] 3.2 在 `CHANGELOG.md` 的 `Unreleased` 先写英文 `### Added` 条目，再在 `### 中文` 的 `**新增**` 写对应中文条目；运行 `cd ui && npm run typecheck && npm test` 确认全部通过。
