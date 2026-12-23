# model-onboarding Specification

## Purpose
没有可用模型时，向用户明确提示并提供进入 Settings › Models 的唯一入口；模型可用后自动恢复输入框或项目提示，让用户开始执行任务。

## Requirements

### Requirement: 可用模型判定
系统 SHALL 以 `/api/models` 成功返回的 `modelList` 作为当前可用模型来源；只有当请求成功、没有 `modelError`、没有目录缺失且 `modelList` 为空时，才判定为无可用模型。

#### Scenario: 成功返回空列表
- **WHEN** `/api/models` 成功返回且 `modelList` 为空，`modelError` 与目录缺失均为空
- **THEN** 系统判定当前没有可用模型

#### Scenario: 存在可用模型
- **WHEN** `/api/models` 成功返回且 `modelList` 至少包含一个模型
- **THEN** 系统判定存在可用模型，显示正常输入框或项目提示

#### Scenario: 加载中或请求失败
- **WHEN** `/api/models` 尚未返回或请求失败
- **THEN** 系统 MUST NOT 将其判定为无可用模型

#### Scenario: 模型错误或目录缺失
- **WHEN** 响应带 `modelError` 或项目目录缺失
- **THEN** 系统 MUST NOT 显示模型配置引导，按原有错误提示处理

#### Scenario: 模型全部被禁用
- **WHEN** 用户有凭据但 `enabledModels` 排除了所有模型，`/api/models` 成功返回空列表
- **THEN** 系统按无可用模型显示引导，用户可在 Models 中配置或启用模型

### Requirement: 空新会话页模型引导
当新会话已选定项目、消息为空、没有运行中的任务且判定无可用模型时，系统 SHALL 保留品牌标题与项目上下文栏，并在输入框位置显示模型配置提示与「配置模型」按钮，同时隐藏消息输入框。

#### Scenario: 无可用模型
- **WHEN** 空新会话页的模型列表已返回为空且没有模型错误或目录缺失
- **THEN** 页面隐藏输入框，显示模型配置提示与「配置模型」按钮

#### Scenario: 模型加载中
- **WHEN** 空新会话页的模型列表尚未返回且没有错误
- **THEN** 页面 MUST NOT 显示输入框或模型配置提示

#### Scenario: 配置模型后恢复输入框
- **WHEN** 用户在 Settings 中完成认证并关闭 Settings，刷新后的模型列表至少包含一个模型
- **THEN** 页面隐藏模型配置提示并恢复消息输入框

#### Scenario: 已有可用模型
- **WHEN** 模型列表至少包含一个模型且没有模型错误或目录缺失
- **THEN** 页面显示正常的新会话布局与消息输入框，不显示模型配置提示

#### Scenario: 加载出错或目录缺失
- **WHEN** 模型请求失败、响应带 `modelError` 或项目目录缺失
- **THEN** 页面显示原有错误提示，不显示模型配置提示

### Requirement: 无项目占位页模型引导
当无项目占位页显示且判定无可用模型时，系统 SHALL 显示模型配置提示与「配置模型」按钮；有可用模型、加载中或请求失败时 MUST 保留现有选择项目目录提示。

#### Scenario: 无项目且没有可用模型
- **WHEN** 无项目占位页显示，`/api/models` 成功返回空列表且没有 `modelError`
- **THEN** 页面显示模型配置提示与「配置模型」按钮

#### Scenario: 无项目但已有可用模型
- **WHEN** 无项目占位页显示，`/api/models` 返回至少一个模型
- **THEN** 页面保留现有选择项目目录提示，不显示模型配置提示

#### Scenario: 无项目页加载中或请求失败
- **WHEN** 无项目页的 `/api/models` 请求尚未返回或失败
- **THEN** 页面保留现有选择项目目录提示，不误报无可用模型

#### Scenario: 配置后刷新
- **WHEN** 用户在 Settings 中完成认证并关闭 Settings，模型列表随后返回至少一个模型
- **THEN** 页面刷新判定并保留选择项目目录提示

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
