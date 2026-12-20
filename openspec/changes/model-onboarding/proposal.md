# Proposal

## Why

新安装的 pi-star 在没有任何可用模型时，只在无项目页显示两行静态文字，空新会话页仍显示无法发送消息的输入框；用户需要自己打开设置、在 40 多个提供商里寻找并完成登录。同时，首次通过 OAuth 或 API key 配好提供商后，pi-star 不会像 pi 的 `/login` 那样自动选中该提供商的默认模型，新会话仍可能没有默认模型。

模型是开始对话的阻塞条件，需要独立的引导：没有模型时明确提示配置模型，提供常见提供商快捷入口，并在第一次认证成功后自动写入该提供商的默认模型。项目目录的选择保持现有方式，不在本次改动范围内。

## What Changes

- **无模型提示与提供商入口**：在空的新会话页和无项目占位页，确认没有可用模型时显示模型配置提示与精选提供商卡片，替代空新会话的输入框；每个卡片直接打开 Settings › Models 中对应提供商的 OAuth 或 API key 面板，“更多提供商…”打开 Add provider 选择器。不实现独立登录流程。
- **显示判定防闪烁**：空新会话页在模型列表首次返回后才判断是否无模型，并用页面内存记住最近一次结果，避免选定项目/进入新会话时先闪现输入框；无项目页通过 `/api/models/enabled` 的 `availableTotal` 判断。模型错误或目录缺失优先显示原错误，不误判为无模型。
- **Settings › Models 深链**：支持从引导入口带目标打开 Models 区并定位到指定提供商的 OAuth/API key 详情面板、Add provider 选择器；窄屏直接展开详情。普通 Settings 入口清除目标并沿用上次记忆选区。
- **首次认证后写入默认模型**：OAuth 登录（含原生流程、通用桥接与 Copilot）和保存 API key 时，在写入凭据前判断此前是否已有可用模型；此前没有且凭据保存成功时，按 pi 的 `defaultModelPerProvider` 选择该提供商的默认模型并写入全局 `defaultProvider` / `defaultModel`。已有模型不修改默认；无匹配默认不写；Radius 回退该提供商第一个模型；判断或写入失败不影响认证成功。
- **默认模型表与打包 pi 一致**：从打包的 pi 运行时生成默认模型表资产与版本号，提供 `--check` 校验，并用测试覆盖版本、目录中模型存在性及与本地打包 pi 的完整比对。
- **文案、文档与变更记录**：五套 locale 同步新增提示与按钮文案；更新设置相关说明与 `CHANGELOG.md` Unreleased（英文在前、中文在后）。

## Capabilities

### New Capabilities

- `model-onboarding`: 无可用模型时的页面提示、精选提供商卡片、显示与防闪烁判定、Settings › Models 深链。
- `provider-default-model`: 认证前模型可用性判断、首次认证成功后的默认模型写入规则，以及与打包 pi 的默认模型表一致性。

### Modified Capabilities

<!-- 无：本次只新增模型引导与默认模型能力，不修改现有规格；项目目录与 Starter project 不在范围内。 -->

## Impact

- **Rust 后端**：`crates/pi-star/src/routes/auth.rs`、`routes/oauth_bridge.rs`、`routes/settings.rs`；`crates/pi-star-core/src/models.rs`、新增生成的默认模型资产；相关单元与集成测试。
- **脚本/资产**：新增从打包 pi 生成默认模型表的脚本及测试，沿用 `scripts/generate-model-catalog.mjs` 的风格；`packaging/pi-runtime.json` 仍是 pi 版本来源。
- **前端 UI**：新增 `ui/src/components/ModelOnboarding.tsx`、`ui/src/lib/model-onboarding.ts`；修改 `AppShell.tsx`、`ChatWindow.tsx`、`SettingsPanel.tsx`、`ModelsConfig.tsx`、`lib/settings-navigation.ts`、`models-config-helpers.ts`、`hooks/useAgentSession.ts`、`globals.css` 与五套 locale；新增/更新 Node 单元测试。
- **兼容性**：已有可用模型的用户不看到引导，默认模型不被覆盖；普通设置入口行为不变。
- **范围外**：不新增 Get started 编号步骤、Starter project、默认目录/`pi-cwd`、项目自动选择或项目选择流程改动；不新增登录协议或改变既有认证成功事件结构。
