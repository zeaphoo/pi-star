# session-usage-stats Specification

## Purpose
定义 pi-star 的会话与 Agent 家族用量/时长统计：消耗类指标按家族可加汇总，活跃时长按活跃区间
并集计算；右上角用量按钮、会话信息面板、输入框下方 `SessionVitals` 与 Agents 面板共享同一
数据源和口径；后端统计接口、实时状态与缓存刷新保持正确、实时且高效。

## Requirements

### Requirement: 指标范围按可加性与会话归属区分

系统 SHALL 将家族可加用量与当前会话本地状态分开统计。Token（input/output/cacheRead/
cacheWrite/total）、费用、工具调用次数与活跃时长 MUST 按家族口径计算；上下文占用、
contextWindow、模型、思考等级、分支、项目目录、会话文件/ID、消息数量 MUST 保持当前会话口径。

#### Scenario: 有子 Agent 的会话
- **WHEN** 当前根会话有 3 个子 Agent，主会话消耗 14.5M Token / $0.18，子 Agent 合计 425M Token / $4.71
- **THEN** 用量指标显示家族合计 439.5M Token / $4.89，上下文百分比仍只反映当前主会话

#### Scenario: 无子 Agent 的会话
- **WHEN** 当前会话没有任何子 Agent
- **THEN** 家族合计与当前会话自身数值完全相等，所有界面显示与变更前一致

### Requirement: 活跃区间计算与合并

系统 SHALL 按条目记录的真实执行耗时生成活跃区间，并 MUST 合并重叠或相邻区间后计算时长。
assistant 与 toolResult 条目 MUST 优先使用 `[timestamp - durationMs, timestamp]`；缺少
`durationMs` 的旧日志 MAY 使用带空闲边界的估算回退。`user`、`bashExecution` 与后台
`custom_message` MUST 作为空闲边界，不得把跨空闲时间计入活跃时长；结果 MUST NOT 为负数或 NaN。

#### Scenario: 父 Agent 等待子 Agent
- **WHEN** 父 Agent 的 `Agent` 工具调用区间覆盖子 Agent 的全部运行区间
- **THEN** 父 Agent 的活跃时长包含等待时间，子 Agent 的活跃时长包含自身运行时间；家族活跃时长为两者区间并集，只计一次

#### Scenario: 两个子 Agent 并发运行
- **WHEN** 两个子 Agent 在同一小时内同时运行
- **THEN** 该小时在家族活跃时长中只贡献一小时，而不是两小时

#### Scenario: 后台子 Agent 报告前空闲
- **WHEN** 父 Agent 空闲 3 小时后收到后台子 Agent 的 `custom_message` 报告
- **THEN** 这 3 小时不计入父 Agent 或家族的活跃时长

#### Scenario: 旧日志缺少 durationMs
- **WHEN** 会话文件中的条目没有 `durationMs`
- **THEN** 系统使用带空闲边界的回退估算，返回非负的活跃区间，不因乱序时间戳产生负值

### Requirement: 会话统计接口返回活跃区间

`GET /api/sessions/:id` 与 `POST /api/sessions/stats` SHALL 为每个会话返回 `activeMs` 与
`activeSpans`（区间数组），并保留 `totalActiveMs` 为等值兼容字段。响应 MUST NOT 让家族时间
在服务端直接相加。

#### Scenario: 获取单个会话统计
- **WHEN** 客户端请求 `GET /api/sessions/:id`
- **THEN** 响应的 `activeMs`、`totalActiveMs` 与 `activeSpans` 合并结果一致

#### Scenario: 批量获取家族成员统计
- **WHEN** 客户端携带根会话与所有子 Agent 的 id 请求 `POST /api/sessions/stats`
- **THEN** 每个会话返回各自的 `activeSpans` 与可加用量，客户端据此计算家族并集与家族合计

### Requirement: 实时活跃时长与 `/session` 覆盖一致

两套后端（QuickPI 与标准 PI RPC）的 `state_json` 与 `get_session_stats` SHALL 返回真实的
`totalActiveMs`，MUST NOT 恒为 `0` 或缺失。执行 `/session` 命令覆盖统计后，会话信息面板的
活跃时长 MUST 与当前会话最新统计一致，MUST NOT 停留在旧快照值。

#### Scenario: 长回合运行中的会话信息
- **WHEN** 主会话已运行 12 小时且期间只加载过一次快照
- **THEN** 会话信息面板的活跃时长随实时状态更新到最新值，而不是停在快照时的 4h47m

#### Scenario: 执行 /session 命令
- **WHEN** 用户执行 `/session` 打开会话信息
- **THEN** Token、费用与活跃时长均显示当前最新值，且与 Agents 面板单行一致

### Requirement: 家族用量共享数据源

前端 SHALL 在 AppShell 层为当前 `activeSessionFamily` 维护唯一的家族用量数据源，并根据
family 的 `[root, ...subagents]` 拉取 stats；Agents 面板、右上角、会话信息面板与输入框下方
`SessionVitals` MUST 消费同一份数据，不得各自请求出不同口径的数值。

#### Scenario: 切换根会话
- **WHEN** 用户从会话 A 切到会话 B
- **THEN** 旧家族用量不会短暂混入会话 B；新家族数据到达前保留安全的当前会话回退值

#### Scenario: 统计请求失败
- **WHEN** `/api/sessions/stats` 请求失败或某个子 Agent 会话暂时不可读
- **THEN** 界面保留上一次有效用量，不把缺失项显示为 0，也不闪烁清空

### Requirement: 右上角统计按钮使用家族用量

右上角的 Token、cacheRead 与费用 SHALL 显示当前根会话家族的合计；上下文百分比与上下文
tooltip MUST 只使用当前会话的 `contextUsage`。统计 tooltip MUST 显示本会话 / 子 Agent / 合计
的拆分。移动端紧凑栏的用量口径 MUST 与桌面端一致。

#### Scenario: 桌面端查看统计
- **WHEN** 主会话与子 Agent 都有消耗
- **THEN** 右上角显示家族合计费用与 cacheRead；上下文仍显示主会话百分比；tooltip 列出三组拆分

#### Scenario: 移动端窄栏
- **WHEN** 页面为移动端布局
- **THEN** 费用显示家族合计，上下文显示当前会话百分比，点击后打开同一口径的会话信息面板

### Requirement: 会话信息面板展示拆分

「会话信息」面板中的会话文件、ID、名称、项目目录、分支与消息列 SHALL 保持当前会话口径；
Token、费用、活跃时长与工具调用 MUST 展示本会话、子 Agent、合计三组数据。合计活跃时长 MUST
为家族活跃区间并集；本会话活跃时长 MUST 为当前会话区间并集；上下文与消息相关字段 MUST NOT
混入子 Agent。

#### Scenario: 24h 假象的修复
- **WHEN** 主会话活跃 12h25m，子 Agent 自身活跃合计 12h，实际墙钟并集 12h25m
- **THEN** 会话信息面板的合计活跃时长显示约 12h25m，而不是 24h25m

#### Scenario: 缓存命中率
- **WHEN** 家族存在子 Agent 且两侧缓存读取/输入不同
- **THEN** 合计缓存命中率按家族合计 Token 重新计算，不使用两个百分比的简单平均

### Requirement: 输入框下方 SessionVitals 区分上下文与缓存口径

输入框下方的 `SessionVitals` 中，上下文指标与其弹层 SHALL 保持当前会话口径，MUST NOT 累加
子 Agent；缓存指标与其弹层 SHALL 使用家族合计 Token 计算命中率与读取/写入/未缓存输入，并在
有子 Agent 时 MUST 展示本会话 / 子 Agent / 合计拆分。缓存公式 MUST 保持
`cacheRead ÷ (input + cacheRead + cacheWrite)`。

#### Scenario: 主会话打开上下文弹层
- **WHEN** 用户点击输入框下方的上下文指标
- **THEN** 百分比、已用/剩余与自动压缩提示均只描述当前会话上下文窗口

#### Scenario: 主会话打开缓存弹层
- **WHEN** 家族有子 Agent，用户点击输入框下方的缓存指标
- **THEN** 芯片与弹层显示家族合并命中率、条形图与读取/写入/未缓存输入；弹层同时给出本会话 / 子 Agent / 合计拆分

#### Scenario: 无子 Agent
- **WHEN** 会话没有子 Agent
- **THEN** 缓存芯片与弹层的数值与变更前一致，不出现多余的空子 Agent 拆分

### Requirement: Agents 面板合计时间使用区间并集

Agents 面板单行 SHALL 显示该 Agent 自身用量；「合计」中的 Token、费用与工具调用 SHALL 为
家族求和，活跃时长 MUST 为所有成员活跃区间并集。运行中的子 Agent MUST 随轮询更新，运行结束
后 MUST 刷新到最终落盘条目。

#### Scenario: 并发 Agents 合计
- **WHEN** 主 Agent 正在等待且 3 个子 Agent 同时运行
- **THEN** 单行显示各自自身用量，「合计」时间是并集墙钟时长，不随并发数线性放大

### Requirement: 统计缓存与性能

服务端 SHALL 按会话文件指纹缓存摘要与活跃区间；文件未变化时 MUST 复用缓存，不得重复解析
JSONL；文件追加或重写时 MUST 重算；缓存 MUST 有容量上限并按最近访问淘汰。前端 MUST 按事件
按需读取，不得用固定间隔轮询 `/api/sessions/stats`：无子 Agent 时直接使用实时会话摘要，有子 Agent
时在转录推进、子 Agent 启动/结束或页面重新可见时刷新。

#### Scenario: 单会话运行中
- **WHEN** 一个没有子 Agent 的会话持续运行
- **THEN** 界面使用实时会话摘要更新用量，不周期请求 `/api/sessions/stats`

#### Scenario: 大量并发子 Agent 刷新
- **WHEN** 一个家族有 40 个子 Agent 日志共计数百 MB，且大多数文件在两次按需刷新间没有变化
- **THEN** 未变化的会话直接命中缓存，仅重算发生变化的文件，响应时间不随未变化文件数量线性增长

#### Scenario: 子 Agent 运行结束
- **WHEN** 一个子 Agent 从运行中变为完成并写入最终结果条目
- **THEN** 随后的按需刷新（转录推进或运行状态变化）返回最终 Token、费用与活跃时长
