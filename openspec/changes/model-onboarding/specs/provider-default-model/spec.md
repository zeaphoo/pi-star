# Spec Delta

## Purpose

在用户第一次通过认证获得可用模型时，自动按 pi 的默认模型规则写入全局默认模型，让新会话立即可用；默认规则随打包 pi 版本生成并可自动校验一致性。

## ADDED Requirements

### Requirement: 认证前判断是否已有可用模型
所有 OAuth 登录与保存 API key 的入口 SHALL 在写入新凭据前判断当前是否已有可用模型；可用模型包括已保存凭据、环境变量或 models.json 配置的可用模型，判断读取失败时 MUST 视为已有模型。

#### Scenario: 保存凭据前已有模型
- **WHEN** 用户已有至少一个可用模型时完成 OAuth 登录或保存 API key
- **THEN** 本次认证记录“此前已有模型”，后续不修改默认模型

#### Scenario: 保存凭据前没有任何可用模型
- **WHEN** 用户没有可用模型时完成 OAuth 登录或保存 API key
- **THEN** 本次认证记录“此前无模型”，允许在凭据保存成功后选择默认模型

#### Scenario: 可用模型判断失败
- **WHEN** 读取可用模型列表失败
- **THEN** 按已有模型处理，认证仍正常继续且不写入默认模型

### Requirement: 首次认证成功后写入提供商默认模型
当且仅当认证前没有可用模型、凭据保存成功且该提供商的默认模型当前可用时，系统 SHALL 把该模型写入全局设置 `defaultProvider` 与 `defaultModel`；所有 OAuth 入口（含原生流程、通用桥接和设备码流程）与 API key 保存入口 MUST 采用同一规则。

#### Scenario: 首次 API key 认证写入默认模型
- **WHEN** 用户此前无可用模型，保存某提供商 API key 成功，且该提供商的默认模型在可用列表中存在
- **THEN** 全局设置写入该提供商的 `defaultProvider` 与默认 `defaultModel`，新会话自动使用它

#### Scenario: 首次 OAuth 认证写入默认模型
- **WHEN** 用户此前无可用模型，通过任一 OAuth 入口完成认证，且该提供商的默认模型可用
- **THEN** 全局设置写入该提供商的 `defaultProvider` 与默认 `defaultModel`

#### Scenario: 认证过程有其他标签页先添加了模型
- **WHEN** 登录开始时无可用模型，但写入凭据前已有其它入口添加的可用模型
- **THEN** 按“此前已有模型”处理，不覆盖现有默认模型

#### Scenario: 认证前已有模型
- **WHEN** 认证前已有可用模型且认证成功
- **THEN** 不修改现有默认模型设置

### Requirement: 默认模型选择与异常处理
默认模型 SHALL 取该提供商在可用列表中的 pi 默认模型；提供商不在默认表中、默认模型当前不可用或读取可用列表失败时 MUST NOT 写入默认模型，Radius 例外回退到该提供商可用列表的第一个模型；认证成功后写入默认模型失败只记录日志，不影响认证成功。

#### Scenario: 提供商没有默认模型或默认模型不可用
- **WHEN** 认证的提供商不在默认模型表中，或其默认模型不在当前可用列表里
- **THEN** 认证仍成功，不写入 `defaultProvider` / `defaultModel`

#### Scenario: Radius 没有表内默认模型时回退
- **WHEN** Radius 认证后可用列表中没有其表内默认模型的 id，但至少有一个 Radius 模型
- **THEN** 写入该提供商可用列表中的第一个模型

#### Scenario: 写入默认模型失败
- **WHEN** 凭据已保存但写入默认模型设置失败
- **THEN** 认证结果仍报告成功并记录错误日志，原有设置内容不被破坏

### Requirement: 默认模型表与打包 pi 一致
仓库内置的提供商默认模型表 SHALL 从打包版本对应的 pi 运行时生成并携带该 pi 版本号；升级打包 pi 版本时 MUST 同步更新该表，自动校验 MUST 能发现与打包 pi 的 `defaultModelPerProvider` 不一致。

#### Scenario: 默认模型表匹配打包 pi
- **WHEN** 校验脚本或测试比较仓库默认模型表与打包 pi 的默认模型定义
- **THEN** 所有提供商及模型 id 完全一致，且记录的 pi 版本与当前打包版本一致

#### Scenario: 升级 pi 后默认模型发生变化
- **WHEN** 打包 pi 版本的默认模型定义与仓库表不一致
- **THEN** 校验失败并提示重新生成默认模型表

#### Scenario: 默认模型 id 不在内置模型目录中
- **WHEN** 默认模型表包含某个 pi 版本已移除的模型 id
- **THEN** 脚本测试失败，避免首次认证因默认模型不可用而静默不写入
