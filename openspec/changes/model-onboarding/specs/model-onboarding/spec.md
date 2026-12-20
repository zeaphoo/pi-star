# Spec Delta

## Purpose

在没有可用模型时，向用户明确提示配置模型，并提供常见提供商的快捷入口直达现有 Settings › Models 面板；已有模型时不打扰用户，不依赖项目选择流程。

## ADDED Requirements

### Requirement: 空新会话页无模型时提示配置模型
当已选定目录的新会话页没有任何消息、没有运行中的任务且确认没有可用模型时，系统 SHALL 保留品牌标题与项目上下文栏，并在输入框位置显示“先配置一个模型”的提示与提供商入口，同时隐藏消息输入框。

#### Scenario: 空新会话页没有可用模型
- **WHEN** 新会话已选定项目、消息为空且模型列表已返回为空，同时没有模型错误或目录缺失错误
- **THEN** 页面保留品牌与项目上下文栏，在输入框位置显示模型配置提示和提供商入口，不显示消息输入框

#### Scenario: 配置模型后恢复输入框
- **WHEN** 用户在设置中完成认证并关闭设置，模型列表随后返回至少一个可用模型
- **THEN** 页面隐藏模型提示并恢复消息输入框，可以发送消息

#### Scenario: 已有可用模型
- **WHEN** 新会话的模型列表返回至少一个可用模型
- **THEN** 页面显示正常的新会话布局与消息输入框，不显示模型配置提示

### Requirement: 无项目页无模型时提示配置模型
当无项目占位页显示且确认没有可用模型时，系统 SHALL 在页面中显示模型配置提示与提供商入口；已有可用模型时保持现有的选择项目目录提示，不改变项目目录的选择方式。

#### Scenario: 无项目且没有可用模型
- **WHEN** 页面处于无项目占位状态，且 `/api/models/enabled` 返回 `availableTotal` 为 `0` 且没有模型错误
- **THEN** 无项目页显示模型配置提示与提供商入口

#### Scenario: 无项目但已有可用模型
- **WHEN** 页面处于无项目占位状态，且 `/api/models/enabled` 返回 `availableTotal` 大于 `0`
- **THEN** 无项目页保持现有的选择项目目录提示，不显示模型提供商入口

### Requirement: 空新会话页的模型引导显示判定
空新会话页 SHALL 仅在模型列表请求成功返回空列表且不存在模型错误或目录缺失错误时显示模型引导；列表尚未返回、请求失败、存在模型错误或目录缺失时 MUST NOT 将其当作“无可用模型”。

#### Scenario: 模型列表成功返回空
- **WHEN** `/api/models` 成功返回且 `modelList` 为空，`modelError` 与目录缺失均为空
- **THEN** 空新会话页显示模型配置提示

#### Scenario: 模型加载中
- **WHEN** 空新会话页的模型请求尚未返回且没有被页面记忆覆盖
- **THEN** 页面不显示模型配置提示

#### Scenario: 模型加载出错或目录缺失
- **WHEN** 模型请求失败、响应带模型错误或项目目录已不存在
- **THEN** 页面显示原有错误提示，不显示模型配置提示

### Requirement: 无项目页的模型引导显示判定
无项目页 SHALL 仅在 `/api/models/enabled` 返回数字 `availableTotal` 等于 `0` 且没有模型错误时显示模型引导；请求尚未返回、失败或 `availableTotal` 大于 `0` 时不显示。

#### Scenario: 可用总数为零
- **WHEN** `/api/models/enabled` 返回 `availableTotal: 0` 且没有模型错误
- **THEN** 无项目页显示模型配置提示

#### Scenario: 请求中或失败
- **WHEN** `/api/models/enabled` 尚未返回、请求失败或返回结构不含数字 `availableTotal`
- **THEN** 无项目页不显示模型配置提示，也不误报无模型

### Requirement: 切换目录时不闪现输入框
已选目录的新会话页在模型列表返回前，系统 SHALL 使用本页最近一次“无可用模型”的结论决定是否先显示模型提示；该列表自身的实际返回结果 MUST 覆盖推断，失败结果也 MUST 覆盖推断。

#### Scenario: 无模型用户切换目录
- **WHEN** 页面最近确认没有可用模型，用户进入另一目录的空新会话且模型列表尚未返回
- **THEN** 页面直接显示模型配置提示，不先闪现消息输入框

#### Scenario: 实际列表恢复可用模型
- **WHEN** 页面记忆推断为无模型，但新目录的模型列表返回至少一个模型
- **THEN** 页面以实际列表为准恢复普通空新会话布局

#### Scenario: 切换目录后模型加载失败
- **WHEN** 页面记忆推断为无模型，但新目录的模型请求失败或返回模型错误
- **THEN** 页面显示错误提示而不是模型提供商入口

### Requirement: 精选提供商列表与顺序
模型引导 SHALL 按固定顺序列出 OpenRouter、OpenAI、Google、OpenCode Go、DeepSeek、Kimi For Coding、Z.AI Coding CN，并只保留 `/api/auth/providers` 当前声明支持的提供商；显示名称优先使用接口返回的名称，缺失时回退为提供商 id。

#### Scenario: 列出常见且可登录的提供商
- **WHEN** `/api/auth/providers` 返回上述部分提供商及其 OAuth / API key 支持
- **THEN** 引导按固定顺序显示被支持的提供商，并为每个提供商显示对应可用的登录与 API key 按钮

#### Scenario: 运行时不再提供某个提供商
- **WHEN** `/api/auth/providers` 的 OAuth 与 API key 列表都不包含某个精选提供商
- **THEN** 引导中不显示该提供商

#### Scenario: 提供商同时支持两种认证
- **WHEN** 一个精选提供商同时在 OAuth 和 API key 列表中
- **THEN** 同一张提供商卡片同时显示登录和 API key 两个操作

### Requirement: 提供商列表包含更多提供商入口
模型引导 SHALL 始终显示“更多提供商…”入口；当 `/api/auth/providers` 请求失败时，仍显示该入口，不出现空白区域或阻断进入完整设置。

#### Scenario: 提供商接口失败
- **WHEN** `/api/auth/providers` 请求失败
- **THEN** 引导仍显示“更多提供商…”入口，用户可由此打开 Add provider

### Requirement: 提供商按钮只打开设置深链
提供商卡片上的 OAuth、API key 与“更多提供商…”按钮 SHALL 只把用户带到 Settings › Models 中对应的现有面板，不在引导页内直接发起认证或复制登录流程。

#### Scenario: 点击 OAuth 登录
- **WHEN** 用户点击某提供商的登录按钮
- **THEN** 系统打开 Settings › Models 并定位到该提供商的 OAuth 详情面板

#### Scenario: 点击 API key
- **WHEN** 用户点击某提供商的 API key 按钮
- **THEN** 系统打开 Settings › Models 并定位到该提供商的 API key 详情面板

#### Scenario: 点击更多提供商
- **WHEN** 用户点击“更多提供商…”
- **THEN** 系统打开 Settings › Models 并展示 Add provider 选择器

### Requirement: Settings › Models 应用深链目标
Settings 打开 Models 区且收到深链目标时，SHALL 以目标提供商面板或 Add provider 选择器作为初始内容，并在窄屏上直接展开详情层；不带目标的普通 Settings 入口 MUST 清除目标并沿用上次记忆的选区。

#### Scenario: 带提供商目标打开设置
- **WHEN** Settings 以 Models 区和某个提供商的 OAuth 或 API key 目标打开
- **THEN** Models 初始选中该提供商的对应详情面板，窄屏下详情层处于展开状态

#### Scenario: 带 Add provider 目标打开设置
- **WHEN** Settings 以 Models 区和 Add provider 目标打开
- **THEN** Models 初始打开 Add provider 选择器

#### Scenario: 普通设置入口
- **WHEN** 用户通过侧栏或其他普通入口打开 Settings
- **THEN** 不携带模型深链目标，Models 面板继续使用上次记忆的选区
