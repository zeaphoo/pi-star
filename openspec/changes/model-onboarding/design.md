# Design

## Context

参见 `proposal.md` 了解动机，行为契约见 `specs/model-onboarding/spec.md` 与 `specs/provider-default-model/spec.md`。

当前代码现状：

- 前端是 Vite + React 19（`ui/src`），后端是 Rust/Axum（`crates/pi-star`、`crates/pi-star-core`）。
- 空新会话页在 `ChatWindow.tsx` 的 `.new-session-hero` 中显示品牌与 `NewSessionContextBar`，下面渲染 `ChatInput`；`useAgentSession.ts` 的 `loadModels` 已维护 `modelList`、`modelError`、`missingCwd`，但没有“模型列表是否已返回”的状态。
- 无项目占位页在 `AppShell.tsx` 只显示两行静态文案（`workspace.getStarted`、`selectProject`、`addModels`）。
- 设置导航在 `lib/settings-navigation.ts`；`ModelsConfig.tsx` 用 `Selection`（`oauth` / `apikey` / `provider` / `model`）和 `readRememberedSelection()` 维护选区，尚不支持外部指定初始目标。
- `/api/auth/providers` 返回 `oauthProviders`、`apiKeyProviders`、`providerNames`；`ProviderIcon.tsx` 已覆盖引导列表中的提供商；`/api/models/enabled` 已返回 `availableTotal`。
- 模型可用性由 `crates/pi-star-core/src/models.rs::load_models` 基于内置模型目录（`assets/pi-model-catalog.json`，pi 1.10.0）、`models.json`、刷新目录、`auth.json` 与环境凭据计算；默认模型读写走 `settings.rs::set_default_model`（`settings::update_settings` 带进程内锁与跨进程文件锁）。
- 认证写入口分散在 `routes/settings.rs::set_api_key`、`routes/auth.rs`（Anthropic 原生 OAuth、GitHub Copilot 设备码）和 `routes/oauth_bridge.rs`（其余 OAuth）。pi 的 `defaultModelPerProvider` 不在 Rust 侧，也没有导出到标准 SDK 根模块。

## Goals / Non-Goals

**Goals:**

- 没有可用模型时，无论当前是否有项目，用户都能直接看到“配置模型”的明确提示与常见提供商入口。
- 复用现有 Settings › Models 面板与登录流程，不实现第二套认证界面。
- 无模型判定可单测，加载中、加载失败、目录缺失、切换目录都不会误显示或闪现错误界面。
- 所有认证入口一致地在首次获得模型时写入默认模型；默认模型表可重复生成并与打包 pi 版本绑定。

**Non-Goals:**

- 不实现 Get started 编号步骤、Starter project、默认目录/`~/pi-cwd`、项目自动选择或任何项目选择流程改动；项目目录继续由用户通过现有方式选择。
- 不在引导内直接发起 OAuth/API key 登录；不改变现有认证协议与成功事件结构。
- 不改变模型列表、模型缓存策略、内置模型目录生成脚本或 Settings 默认入口。

## Decisions

### 1. 模型引导的两个挂载点

新增 `ui/src/components/ModelOnboarding.tsx` 组件与 `ui/src/lib/model-onboarding.ts` 纯逻辑：

- `ModelOnboarding` 接收 `onOpenModelsSettings(target)` 与 `labelledBy`，挂载时用 `AbortController` 请求 `/api/auth/providers`，返回前渲染 `null`；渲染提示标题、精选提供商卡片网格和“更多提供商…”。
- 空新会话页（`ChatWindow.tsx`）：保留 `.new-session-hero` 中的品牌和 `NewSessionContextBar`，当 `offerProviders` 为真时在输入框位置渲染 `.model-onboarding-empty` 容器（标题 + `ModelOnboarding`），并把 `chatInputElement` 置为 `null`，不替换项目上下文栏。用户仍可在模型配置前后切换项目目录。
- 无项目占位页（`AppShell.tsx`）：当 `noModelsAvailable` 为真时在占位内容中渲染同一标题 + `ModelOnboarding`；为假时保留现有“选择项目目录”提示。占位页不再出现编号步骤或项目快捷方式。
- `useNoModelsAvailable(enabled, refreshKey)` 放在 `ModelOnboarding.tsx` 或独立 hook 文件：仅在 `enabled` 时请求 `/api/models/enabled`，若响应含数字 `availableTotal` 则用 `showsModelOnboarding` 判定并写入页面记忆，否则按 `false`；请求失败/中止按 `false`。`AppShell` 以 `showPlaceholder && !activeCwd` 与 `modelsRefreshKey` 作为入参。
- 不引入项目列表或项目选择逻辑；`SessionSidebar`/`DirectoryPicker` 保持原行为。

### 2. 显示判定与防闪烁状态

- `lib/model-onboarding.ts`：
  - `ONBOARDING_PROVIDER_IDS = ["openrouter", "openai", "google", "opencode-go", "deepseek", "kimi-coding", "zai-coding-cn"]`。
  - `onboardingProviders(response)`：取 `/api/auth/providers` 的 OAuth/API key id 集合，按固定顺序过滤，名称用 `providerNames[id] || id`。
  - `showsModelOnboarding({ modelsListed, modelCount, modelError, missingCwd, expectsNone })`：`modelError` 或 `missingCwd` 存在时返回 false；`modelsListed` 为假时返回 `Boolean(expectsNone)`；否则返回 `modelCount === 0`。
  - 页面级内存 `recordModelAvailability(noModels)` / `lastSeenNoModels()`，不写 localStorage。
- `useAgentSession.ts` 新增 `modelsListed`：`loadModels` 成功解析响应后设为 `true`（即使响应里的 `modelError` 非空），请求失败或新会话/目录目标切换重新加载时重置为 `false`，通过 hook 返回值传给 `ChatWindow`。
- `ChatWindow.tsx`：
  - 模板挂载时 `const [expectsNoModels] = useState(lastSeenNoModels)`；当 `modelsListed` 变化时 `recordModelAvailability(noModelsListed)`。
  - `noModelsListed = showsModelOnboarding({ modelsListed, modelCount: modelList.length, modelError, missingCwd })`。
  - `offerProviders = isEmptyNew && Boolean(onOpenSettings) && showsModelOnboarding({ modelsListed, modelCount: modelList.length, modelError, missingCwd, expectsNone: expectsNoModels })`。
  - 关闭 Settings 后 AppShell 已有的 `modelsRefreshKey` 自增，触发 `useAgentSession` 重新加载模型；列表出现模型后 `offerProviders` 变回 false，输入框恢复。认证响应不需要新字段。
- 备选方案是在 ChatWindow 内再请求一次 `/api/models`：但 `useAgentSession` 已加载模型，只差 `modelsListed` 布尔值，复用可避免重复请求与上下文不一致。

### 3. ModelsSettingsTarget 深链

- `ui/src/lib/settings-navigation.ts` 增加：
  ```ts
  export type ModelsSettingsTarget =
    | { type: "oauth" | "apikey"; providerId: string }
    | { type: "add-provider" };
  ```
- `AppShell.tsx` 新增 `settingsModelsTarget` 状态；`openSettingsSection(section, modelsTarget?)` 在 `section === "models"` 时保存目标，否则清空；普通 Settings 入口与关闭 Settings 时清空目标。
- `SettingsPanel` 接收 `modelsTarget`，仅 `initialSection === "models"` 时传给 `ModelsConfig` 的 `initialTarget`。
- `ModelsConfig.tsx` 新增 `initialTarget`：
  - 初始 `selection` 通过新增纯函数 `initialModelsSelection(initialTarget, remembered)` 决定：提供商目标取目标选区，否则取记忆选区；config 加载后仍按现有逻辑校验自定义 provider 是否存在。
  - 初始 `pickerOpen` 通过 `initialPickerOpen(initialTarget)` 在 `add-provider` 时为 true。
  - 提供商目标在挂载后通过一次 `useEffect` 调用 `openDetail()`，保证窄屏直接进入详情层。
  - 目标选区照常通过已有 effect 写入记忆；Add provider picker 选择后保持现有 `setSelection + openDetail()` 流程。
- 不把目标放进 URL query：那会污染会话链接并在刷新后残留；设置是一次性动作，保留在 AppShell 内存状态即可。

### 4. 提供商卡片与样式

- `ModelOnboarding.tsx` 使用 `ProviderIcon` 与提供商显示名称；每个提供商卡片按接口声明的 `oauth` / `apiKey` 显示“登录”和/或“API key”按钮（`aria-label` 含提供商名称与动作），分别调用 `onOpenModelsSettings({ type: "oauth", providerId })` / `{ type: "apikey", providerId }`；最后一张“更多提供商…”卡片调用 `{ type: "add-provider" }`。
- 请求失败时提供商数组为空，但仍渲染“更多提供商…”卡片。
- 样式加到 `ui/src/app/globals.css` 的 onboarding 区块：容器查询（宽时 4 列、窄时 2 列），图标/卡片使用 `--bg-panel`、`--border`、`--text-muted`、`--text`、`--accent`、`--bg-hover` token；按钮有明确 `:focus-visible`；不改变顶栏/侧栏高度规则（`chrome-rules.test.mjs`）。
- 所有新文案加入 `en.ts`、`zh-CN.ts`、`zh-TW.ts`、`ko.ts`、`ru.ts` 五套 locale；不再使用的旧占位文案清理前先全局确认无引用。

### 5. 默认模型表生成

- 新增 `scripts/generate-provider-default-models.mjs`，风格对齐 `scripts/generate-model-catalog.mjs`：
  - 从 `app/pi-runtime/pi/package.json` 读取 pi 版本，从 `app/pi-runtime/pi/dist/core/model-resolver.js` 导入 `defaultModelPerProvider`；支持 `--pi-runtime <dir>` 与 `--check`。
  - 输出 `crates/pi-star-core/assets/pi-provider-default-models.json`，结构 `{ "piVersion": "...", "defaults": { "<provider>": "<modelId>", ... } }`，键排序稳定并以换行结尾。
  - `--check` 与现有文件逐字节比较，不一致退出 1 并提示重新生成。
- 新增 `scripts/provider-default-models.test.mjs`（CI 已运行 `node --test scripts/*.test.mjs`）：
  - 始终校验生成资产 `piVersion` 等于 `packaging/pi-runtime.json` 的 `pi`；
  - 始终校验每个默认模型 id 存在于 `pi-model-catalog.json` 对应 provider 的聊天模型中；
  - 本地存在 `app/pi-runtime/pi/package.json` 时，实际导入其 `defaultModelPerProvider` 做完整对象比对。

### 6. Rust 默认模型选择与认证接入

- `crates/pi-star-core/src/models.rs`：
  - 用 `Lazy` 解析 `pi-provider-default-models.json`，暴露 `provider_default_model(provider, available: &[ModelListItem]) -> Option<DefaultModel>`：表中无该 provider 返回 `None`；在该 provider 的可用模型里找到表内 id 即返回；找不到且 provider 为 `radius` 时取该 provider 可用列表的第一个；否则 `None`。
  - 暴露 `has_available_models(config) -> bool`：`load_models(config, true)` 成功且 `model_list` 非空为真；加载失败按真处理。
  - 暴露 `save_first_model_default(config, provider) -> Option<DefaultModel>`：重新 `load_models(config, true)` 选择默认模型，通过 `settings::set_default_model(config, &model.provider, &model.model_id, None)` 写入；任何读取/写入错误只记录日志并返回 `None`。
  - 直接调用 `load_models` 而不是 `state.models`，并在认证成功后 `state.invalidate_models()`，避免 5 秒模型缓存窗口读到旧凭据结果。
- 服务端共享认证后辅助（放在 `models.rs` 或新的 `routes/auth_defaults.rs`），语义固定为：
  ```
  had_model = has_available_models(config)          // 读取失败视为 true
  store_credential(config, provider, credential)?   // 原 update_auth，失败则认证失败
  if !had_model {
      save_first_model_default(config, provider)    // 失败仅日志，不影响认证成功
  }
  ```
  “判断此前是否有模型”放在写入凭据的同一临界路径、紧邻写入前，而不是登录流程一开始，避免登录期间其它标签页新增模型后误覆盖默认值。
- 接线点：
  - `routes/settings.rs::set_api_key`：在同一个 `blocking` 闭包内完成判断、写凭据和可选默认模型，闭包返回后 `state.invalidate_models()`；保留原有 `apiKey is required` 校验。
  - `routes/oauth_bridge.rs::write_credential`：改为同一组合（在阻塞任务中执行），成功事件前完成，并保持 `state.invalidate_models()`。
  - `routes/auth.rs` 的 Anthropic `exchange_code`：在 `update_auth` 前判断，写入后尝试保存默认模型，成功后调用方 `state.invalidate_models()`。
  - `routes/auth.rs` 的 GitHub Copilot：写 `github-copilot` 凭据处复用同一组合，再 `invalidate_models`。
- 不修改认证成功事件/响应结构；关闭 Settings 时 `modelsRefreshKey` 刷新模型列表，或下次读取 `/api/models` 时得到新默认模型。

### 7. i18n、文档与变更记录

- 五套 locale 同步新增模型引导标题、描述、登录/API key/更多提供商按钮文案。
- 更新 `docs/agents/settings.md`：首次运行无模型提示、精选提供商与 Settings 深链、认证后默认模型写入与默认表生成校验；如新增文件，确认 `Files:` 行路径存在（`agent-docs.test.mjs` 校验）。
- `CHANGELOG.md` 的 `Unreleased` 先写英文 `### Added` 条目，再在 `### 中文` 的 `**新增**` 写对应中文，描述用户获得的效果。

## Risks / Trade-offs

- **[默认模型表与 pi 版本漂移]** 生成资产依赖 pi 的 `dist/core/model-resolver.js`；升级 `packaging/pi-runtime.json` 后忘记重新生成会导致 `--check`/本地测试失败，CI 无 runtime 时仍由 `piVersion` 与目录模型存在性测试兜底。缓解：把生成命令加入 pi 升级说明，发布前运行 `--check`。
- **[认证响应不返回 defaultModel]** 用户不关闭 Settings 时当前页面不会立刻显示新默认模型。缓解：Settings 是覆盖层，关闭时已有 `modelsRefreshKey` 刷新；如后续需要可再加可选字段，本次不扩展协议。
- **[页面记忆误判]** 页面记忆仅存在当前页面内存，首帧可能先显示模型提示，但该目录的模型列表返回后立即纠正；模型加载失败时错误横幅优先于猜测，不会把错误状态当成无模型。
- **[无项目页请求频率]** `/api/models/enabled` 仅在无项目占位且 `modelsRefreshKey` 变化时请求，关闭 Settings 重查一次，不轮询。
- **[无项目页仍不能直接开始会话]** 本次不改变项目选择流程：无项目页即使配置了模型，仍需用户从侧栏选择/打开项目目录后才能开始新会话；模型引导只确保用户已准备好模型，不把项目选择变成引导前置步骤。

## Migration Plan

1. 实现默认模型表生成脚本与测试，生成 `pi-provider-default-models.json`。
2. 实现 Rust 默认模型选择/保存辅助及四个认证入口接线，补充单元与集成测试。
3. 实现前端纯逻辑与测试（`model-onboarding.ts`、深链初始选区 helper、`useAgentSession.modelsListed`）。
4. 实现 `ModelOnboarding`、`ModelsConfig`/`SettingsPanel`/`AppShell` 深链、`ChatWindow` 与无项目页接入，补 CSS 与五套 locale。
5. 更新文档与 `CHANGELOG.md`，运行格式检查、Rust 测试、UI 测试与脚本测试。
6. 回滚策略：均为新增入口、可选状态与生成资产，未修改已有默认行为路径；按文件还原即可，无数据迁移。
