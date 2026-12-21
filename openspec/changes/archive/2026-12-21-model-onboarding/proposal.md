# Proposal

## Why

新安装的 pi-star 没有可用模型时，空的新会话页仍显示无法发送消息的输入框，无项目页只显示静态文字；用户需要自己找到 Settings › Models 才能配置模型。模型可用后，用户应直接回到输入框开始任务。

## What Changes

- **统一可用模型判定**：以 `/api/models` 成功返回的 `modelList` 为准；列表为空且没有 `modelError`、目录缺失时视为无可用模型。模型被 `enabledModels` 全部禁用也属于无可用模型。
- **无模型时显示引导**：空的新会话页在模型列表返回前隐藏输入框；确认无可用模型时，保留品牌与项目上下文栏，在输入框位置显示提示和「配置模型」按钮。已有模型时恢复普通输入框。
- **无项目页同样引导**：无项目占位页确认无可用模型时显示同一提示和按钮；有模型、加载中或请求失败时保留现有「选择项目目录」提示。
- **只跳转现有设置面板**：引导按钮只打开 Settings › Models，不新增提供商卡片、不请求 `/api/auth/providers`、不做设置深链、不实现第二套登录流程。
- **关闭设置后刷新**：沿用现有 `modelsRefreshKey`，关闭 Settings 时重新加载模型；列表出现模型后隐藏引导并恢复输入框或项目提示。
- **不改变后端**：不做首次认证自动写默认模型，不生成默认模型表，不改认证路由。现有 `/api/models` 已能回退到可用模型。

## Capabilities

### New Capabilities

- `model-onboarding`: 无可用模型时的可用性判定、空新会话页与无项目页引导、跳转 Settings › Models 及配置后恢复。

### Modified Capabilities

<!-- 无 -->

## Impact

- **前端 UI**：新增 `ui/src/components/ModelOnboarding.tsx`；修改 `ui/src/components/ChatWindow.tsx`、`ui/src/components/AppShell.tsx`、`ui/src/hooks/useAgentSession.ts`、`ui/src/lib/model-onboarding.ts`、`ui/src/app/globals.css` 与五套 locale；更新相关 Node 测试。
- **文档与记录**：更新 `docs/agents/settings.md`、`CHANGELOG.md`。
- **后端与脚本**：无改动。
- **兼容性**：已有可用模型的用户不看到引导；普通 Settings 入口行为不变。
