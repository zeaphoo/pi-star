# Design

## Context

参见 `proposal.md` 的动机，行为契约见 `specs/model-onboarding/spec.md`。

当前代码现状：

- 空新会话页在 `ChatWindow.tsx` 的 `.new-session-hero` 中渲染品牌、`NewSessionContextBar` 和 `ChatInput`；`useAgentSession.ts::loadModels` 维护 `modelList`、`modelError`、`missingCwd`，但没有“模型列表是否已成功返回”的状态。
- 无项目占位页在 `AppShell.tsx` 显示两行静态文案（`workspace.getStarted`、`workspace.selectProject`、`workspace.addModels`）。
- `/api/models` 已按 `enabledModels` 返回当前可用模型列表，不依赖 cwd；`/api/models/enabled` 的 `availableTotal` 忽略 `enabledModels`，不适合作为“现在能否发消息”的判定。
- `AppShell.tsx` 已有 `modelsRefreshKey`，关闭 Settings 时自增并触发模型重新加载；`openSettingsSection("models")` 已能打开 Models 面板。
- 认证流程与默认模型逻辑保持不变。

## Goals / Non-Goals

**Goals:**

- 没有可用模型时，空新会话页和无项目页都明确提示并提供一个按钮进入 Settings › Models。
- 模型列表加载中不显示输入框或错误引导；加载失败、模型错误、目录缺失按现有错误处理。
- 配置模型并关闭 Settings 后自动恢复输入框或项目提示。
- 用最小改动完成闭环，不引入后端接口、默认模型表、提供商列表或设置深链。

**Non-Goals:**

- 不首次认证时自动写入 `defaultProvider` / `defaultModel`。
- 不生成或校验 `defaultModelPerProvider` 表。
- 不显示精选提供商卡片，不请求 `/api/auth/providers`。
- 不新增 `ModelsSettingsTarget` 或修改 `SettingsPanel` / `ModelsConfig` 的初始选区。
- 不修改项目选择流程，不做页面级记忆或跨目录防闪烁缓存。

## Decisions

### 1. 统一的可用模型判定

- `ui/src/lib/model-onboarding.ts` 提供纯函数：
  ```ts
  showsModelOnboarding({ modelsListed, modelCount, modelError, missingCwd }): boolean
  ```
  规则：`modelError` 或 `missingCwd` 存在时返回 `false`；`modelsListed` 为假时返回 `false`；否则返回 `modelCount === 0`。
- 判定来源统一为 `/api/models` 成功返回的 `modelList`。该列表已排除未认证提供商并应用 `enabledModels`，代表会话真正可用的模型；全部模型被禁用时列表为空，也显示引导，用户可在 Models 中启用。
- `/api/models` 请求失败或非成功响应不设置 `modelsListed`，按现有错误展示处理，不误判为无模型。

### 2. 空新会话页

- `useAgentSession.ts` 新增 `modelsListed`：`loadModels` 成功解析响应后设为 `true`（即使响应带 `modelError`）；请求失败、切换目标或重新加载时重置为 `false`。
- `ChatWindow.tsx` 计算：
  ```ts
  showModelOnboarding = isEmptyNew && Boolean(onOpenSettings)
    && showsModelOnboarding({ modelsListed, modelCount: modelList.length, modelError, missingCwd });
  ```
- 渲染规则：
  - `showModelOnboarding` 为真时，在输入框位置渲染提示和按钮，不渲染 `ChatInput`；
  - 模型列表尚未返回且没有错误时，不渲染 `ChatInput`，避免先闪现输入框；
  - 已返回模型、存在模型错误或目录缺失时，渲染原有 `ChatInput` 与错误提示，不显示引导。
- 关闭 Settings 后 `modelsRefreshKey` 已自增；`loadModels` 重新请求，列表出现模型后 `showModelOnboarding` 变回 `false`，输入框恢复。

### 3. 无项目占位页

- `ModelOnboarding.tsx` 提供 `useNoModelsAvailable(enabled, refreshKey)`：仅在 `enabled` 时请求 `/api/models`，响应成功且 `modelList` 为空、无 `modelError` 时返回 `true`；请求中、失败或禁用时返回 `false`。
- `AppShell.tsx` 以 `showPlaceholder && !activeCwd` 和 `modelsRefreshKey` 调用该 hook：为 `true` 时显示标题与 `ModelOnboarding`；其他状态保留现有“选择项目目录”提示，并移除不再使用的 `workspace.addModels` 两行旧文案中的模型步骤。
- 无项目页没有输入框，不存在闪现问题；请求只在占位页可见且 `modelsRefreshKey` 变化时发生，不轮询。

### 4. 引导组件与跳转

- `ModelOnboarding.tsx` 是纯展示组件，接收 `onOpenModels: () => void`，渲染标题、说明与唯一按钮「配置模型」。
- 不请求提供商列表，不显示提供商卡片，不提供 OAuth/API key 快捷入口；按钮只调用 `onOpenModels()`。
- `ChatWindow` 传入 `() => onOpenSettings?.("models")`；`AppShell` 传入 `() => openSettingsSection("models")`。现有 Settings 记忆选区与窄屏行为保持不变。
- 样式复用现有设置/空状态 token；五套 locale 新增标题、说明和按钮文案。

### 5. 文档与变更记录

- 更新 `docs/agents/settings.md`：说明无可用模型提示、两个挂载点与关闭设置后的刷新，并确认 `Files:` 行列出新增文件且路径存在。
- 在 `CHANGELOG.md` 的 `Unreleased` 先写英文条目，再写 `### 中文` 对应条目。

## Risks / Trade-offs

- **[加载中隐藏输入框]** 模型请求完成前空新会话页不显示输入框，可能短暂留白。缓解：保留品牌和项目上下文栏，且请求通常很快；相比闪现不可用输入框更简单。
- **[全禁用与无凭据同一提示]** 两种情况共用同一引导；说明文案写成“配置或启用模型”，按钮进入 Models 后可自行处理，无需额外状态分支。
- **[依赖关闭 Settings 刷新]** 用户在 Settings 中配置模型后需要关闭面板才看到输入框恢复。沿用现有刷新时机，不新增认证事件协议。
- **[无项目页重复请求]** 占位页会请求一次 `/api/models`，空新会话页也会通过 `useAgentSession` 请求一次。两者不会同时挂载，且不轮询。

## Migration Plan

1. 实现 `model-onboarding.ts` 纯逻辑与测试，在 `useAgentSession.ts` 暴露 `modelsListed` 并补测试。
2. 实现 `ModelOnboarding` 组件、样式、五套 locale 与测试。
3. 接入 `ChatWindow` 和 `AppShell` 两个页面，补页面回归测试。
4. 更新文档与 `CHANGELOG.md`，运行 UI 类型检查与测试。
5. 回滚策略：仅新增组件与条件渲染，按文件还原即可，无数据迁移和后端兼容影响。
