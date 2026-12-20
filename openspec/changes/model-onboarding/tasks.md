# Tasks

## 1. 生成默认模型表与版本校验

- [ ] 1.1 新增 `scripts/generate-provider-default-models.mjs`（支持 `--pi-runtime` 与 `--check`），从打包 pi 的 `dist/core/model-resolver.js` 读取 `defaultModelPerProvider`，生成 `crates/pi-star-core/assets/pi-provider-default-models.json`；在已准备 `app/pi-runtime` 的环境运行 `node scripts/generate-provider-default-models.mjs --check` 验证通过且再次生成无漂移。
- [ ] 1.2 新增 `scripts/provider-default-models.test.mjs`，校验资产 `piVersion` 等于 `packaging/pi-runtime.json` 的 `pi`、所有默认模型 id 存在于 `pi-model-catalog.json` 对应 provider，并在本地存在 `app/pi-runtime/pi` 时与 pi 导出的完整表一致；运行 `node --test scripts/*.test.mjs` 验证全部通过。

## 2. Rust 默认模型选择与认证接入

- [ ] 2.1 在 `crates/pi-star-core/src/models.rs` 解析默认模型表，新增 `provider_default_model`、`has_available_models`、`save_first_model_default`，覆盖未知 provider、缺失默认模型、Radius 回退首个模型及读取/写入失败容错；补充单测并运行 `cargo test --offline -p pi-star-core` 验证。
- [ ] 2.2 在服务端新增共享认证后默认模型辅助（写入凭据前判断可用模型、成功后仅在“此前无模型”时写默认模型、再使模型缓存失效），接入 `routes/settings.rs::set_api_key`、`routes/oauth_bridge.rs`、`routes/auth.rs` 的 Anthropic 原生 OAuth 与 GitHub Copilot；新增单元/集成测试覆盖首次 API key 写入默认、已有模型不改默认、无匹配默认不写、写入失败仍认证成功；运行 `cargo test --offline -p pi-star` 验证。
- [ ] 2.3 确认既有认证/模型集成测试在新默认模型行为下仍通过，并更新 `docs/agents/settings.md` 中默认模型与首次认证说明；运行 `cargo test --offline -p pi-star-core` 与 `cargo test --offline -p pi-star` 验证。

## 3. 前端引导纯逻辑与状态

- [ ] 3.1 新增 `ui/src/lib/model-onboarding.ts`，实现 `ONBOARDING_PROVIDER_IDS`、`onboardingProviders`、带 `expectsNone` 的 `showsModelOnboarding`、页面记忆 `recordModelAvailability` / `lastSeenNoModels`；新增 `ui/src/lib/model-onboarding.test.mjs` 覆盖提供商顺序/过滤/双认证、显示判定、失败覆盖猜测与页面记忆，运行 `npm test` 验证。
- [ ] 3.2 在 `ui/src/lib/settings-navigation.ts` 增加 `ModelsSettingsTarget` 类型；在 `models-config-helpers.ts` 增加 `initialModelsSelection` / `initialPickerOpen` 纯函数并补充 `ModelsConfig.test.mjs` 用例，运行 `npm test` 验证。
- [ ] 3.3 在 `ui/src/hooks/useAgentSession.ts` 增加并在返回值暴露 `modelsListed`（成功响应对应 true，失败与切换目标重置），在 `ui/src/hooks/model-loading.test.mjs` 或新测试中覆盖成功/失败/切换场景，运行 `npm test` 与 `npm run typecheck` 验证。

## 4. 模型引导组件与 Settings 深链

- [ ] 4.1 新增 `ui/src/components/ModelOnboarding.tsx`：请求 `/api/auth/providers`、按固定顺序渲染精选提供商卡片（OAuth / API key 按钮）、渲染“更多提供商…”及请求失败回退，并提供无模型页标题/布局与 `useNoModelsAvailable` hook；在 `ui/src/app/globals.css` 添加网格与容器查询样式、补齐五套 locale 文案，新增组件/源码回归测试并以 `npm test && npm run typecheck` 验证。
- [ ] 4.2 修改 `AppShell.tsx`、`SettingsPanel.tsx`、`ModelsConfig.tsx`，传递并应用 `modelsTarget` / `initialTarget`（提供商详情、窄屏展开详情、Add provider picker、普通入口清除目标并沿用记忆选区），补充测试验证后运行 `npm test && npm run typecheck` 验证。

## 5. 空新会话页与无项目页接入

- [ ] 5.1 在 `ChatWindow.tsx` 接入无模型引导：保留品牌与 `NewSessionContextBar`，用页面记忆与 `modelsListed` 避免切换目录时闪现输入框，无模型时在输入框位置显示 `ModelOnboarding` 并隐藏输入框，模型错误/目录缺失优先显示；补充测试验证无模型、已有模型、加载中、错误/缺目录和配置后恢复输入框，运行 `npm test && npm run typecheck` 验证。
- [ ] 5.2 在 `AppShell.tsx` 无项目占位页接入 `useNoModelsAvailable(showPlaceholder && !activeCwd, modelsRefreshKey)`：无模型时显示标题与 `ModelOnboarding`，有模型或请求失败/加载中时保留现有选择项目提示；补充测试验证 `availableTotal` 为 0、>0、缺失/失败与设置关闭后刷新，运行 `npm test && npm run typecheck` 验证。

## 6. 文档、变更记录与整体验证

- [ ] 6.1 更新 `docs/agents/settings.md` 的首次无模型提示、提供商深链、默认模型写入与默认表生成说明，并确认 `Files:` 行列出新增文件且路径存在；运行 `cd ui && node --experimental-strip-types --test src/app/agent-docs.test.mjs` 验证。
- [ ] 6.2 在 `CHANGELOG.md` 的 `Unreleased` 先写英文 `### Added` 条目，再写 `### 中文` / `**新增**` 对应条目，描述用户价值；人工核对语言顺序与内容。
- [ ] 6.3 运行完整验证：`cargo fmt --all -- --check`（修复本次改动文件的格式）、`cargo test --offline -p pi-star-core`、`cargo test --offline -p pi-star`、`cd ui && npm run typecheck && npm test`、`node --test scripts/*.test.mjs`，确认全部通过。
