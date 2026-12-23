# Spec Delta

## Purpose

无可用模型时的引导页保持单一按钮与原有可用性判定；点击后直接进入 Models 的「添加模型服务」
视图，帮助用户完成第一次连接。其余引导判定、加载中隐藏输入框与关闭设置后的恢复行为保持不变。

## MODIFIED Requirements

### Requirement: 引导只跳转现有 Models 设置

模型配置引导 SHALL 只显示提示文案与唯一按钮「配置模型」，引导页本身 MUST NOT 直接发起认证、
展示提供商卡片或请求 `/api/auth/providers`。点击按钮 MUST 打开 Settings › Models 并直接落在
「添加模型服务」视图的一条路径（有可用推荐时默认「推荐」，否则「本地」）；普通入口打开
Models 时 MUST 仍进入服务概览，品牌标题、项目上下文栏与关闭设置后的刷新行为不变。

#### Scenario: 点击配置模型
- **WHEN** 用户在引导页点击「配置模型」按钮
- **THEN** 系统打开 Settings › Models 的「添加模型服务」视图，显示推荐、本地与自定义路径，
  引导页本身不请求 `/api/auth/providers`

#### Scenario: 普通设置入口不受影响
- **WHEN** 用户通过侧栏或其他普通入口打开 Settings › Models
- **THEN** 打开的是已连接服务概览或原有默认内容，不强制进入添加视图

#### Scenario: 引导内不发起认证
- **WHEN** 模型配置引导显示
- **THEN** 引导页不请求 `/api/auth/providers`，不渲染 OAuth 或 API key 按钮

#### Scenario: 关闭设置后恢复
- **WHEN** 用户在添加流程完成连接并关闭设置，刷新后的模型列表至少包含一个模型
- **THEN** 引导消失并恢复消息输入框或项目提示，行为与现有引导一致
