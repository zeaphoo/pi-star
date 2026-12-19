# Tasks

## 0. 范围确认

- [x] 0.1 评审并确认指标范围：Token / 费用 / 工具调用 / 活跃时长为家族口径；上下文、模型、
      分支、项目目录、会话文件/ID、消息数为当前会话口径；确认以「家族」为根会话加全部
      `relation.kind = "subagent"` 后代，fork 会话各自独立成族
- [x] 0.2 确认 UI 展示方案：右上角显示家族合计并在 tooltip 拆分；会话信息显示本会话 / 子 Agent /
      合计；输入框下方 `SessionVitals` 的上下文保持当前会话、缓存指标切为家族口径；Agents 面板
      单行保持单 Agent、合计时间为并集

## 1. 活跃区间与时间口径

- [x] 1.1 在 `crates/pi-star-core/src/session.rs` 新增活跃区间计算：
      - assistant 条目使用 `[entry.timestamp - message.durationMs, entry.timestamp]`；
      - toolResult 使用 `[entry.timestamp - message.durationMs, entry.timestamp]`；
      - 对缺少 `durationMs` 的旧日志回退为带边界的 gap 估算，`user` / `bashExecution` /
        `custom_message` 视为空闲边界，忽略非单调时间戳；
      - 返回合并后的 `activeSpans: Vec<[i64; 2]>`、`activeMs`，不产生负数或 NaN
      验证：单测覆盖正常条目、字段缺失、时间戳乱序、跨用户消息空闲、后台子 Agent 报告后的长空闲
- [x] 1.2 用新计算替换 `total_active_ms` 的单值 gap 累加，并保持名为 `total_active_ms` 的
      兼容入口（返回 `activeMs`）；验证：现有调用方与测试仍可编译，新单测覆盖父 Agent 等待
      区间与子 Agent 区间重叠时各自的值
- [x] 1.3 新增区间并集纯函数（Rust 与前端各自实现并在测试中保持同一预期）：合并重叠/相邻区间，
      输出去重后的总时长；验证：并发 2 个子 Agent + 父等待、完全嵌套、完全不重叠、空列表场景

## 2. 后端统计接口与实时状态

- [x] 2.1 `GET /api/sessions/:id` 返回 `activeSpans` 与 `activeMs`，保留 `totalActiveMs` 为兼容
      字段；验证：集成测试断言字段存在且三者一致
- [x] 2.2 `POST /api/sessions/stats` 为每个会话返回 `activeSpans` 与 `activeMs`（保留
      `totalActiveMs`）；验证：多会话请求、未知 id、损坏文件行为不变，新增区间字段断言
- [x] 2.3 新增服务端统计缓存：按会话路径记录文件指纹（size + mtime，或 entryCount + lastEntryId），
      未变化时复用摘要与活跃区间；文件增长/重写时重算；缓存有容量上限并按 LRU 淘汰；验证：
      文件不变时不重复解析、追加条目后刷新、截断/重写后重算、并发读取不串值
- [x] 2.4 修复 QuickPI 的 `state_json` / `get_session_stats`：从内存条目或缓存计算真实的
      `totalActiveMs` 与活跃区间；验证：运行中追加条目后 state 返回值单调增加，`/session` 命令
      返回与 `/api/sessions/stats` 一致
- [x] 2.5 修复 RPC 引擎的 `get_state` / `get_session_stats`：从会话文件缓存或宿主扩展读取真实
      活跃时长，不再缺失或返回 `0`；验证：标准 PI 与 QuickPI 两个后端在相同日志上的活跃时长一致
- [x] 2.6 修正前端 `useAgentSession`：`sessionStats` 的活跃时长取实时值与快照较大者，但
      `/session` 覆盖后必须触发重新读取或使用覆盖中的新活跃时长，不得保留旧快照值；验证：
      单元测试（补充 `session-active-time.test.mjs`）覆盖快照较旧、实时较新、`/session` 覆盖三种
      场景

## 3. 家族用量数据层

- [x] 3.1 定义前端类型与纯函数：
      - `SessionUsageSummary` 增加 `activeSpans`、`activeMs`，保留 `totalActiveMs`；
      - `FamilyUsage` 包含每会话摘要、可加合计（tokens / cost / toolCalls）、墙钟活跃时长
        （所有成员 `activeSpans` 并集）与子 Agent 数量；
      - 提供 `sumFamilyUsage(summaries)` 与 `mergeActiveSpans(spans)`；
      验证：单测覆盖无子 Agent、单子 Agent、并发子 Agent、父等待重叠、缺失字段与零值
- [x] 3.2 在 AppShell 抽出共享家族用量 hook（替换 `AgentSessionPanel` 内私有 `useAgentUsage`）：
      - 按 `activeSessionFamily` 的 `[root.id, ...subagents.id]` 拉取 `/api/sessions/stats`；
      - 任一成员运行时每 3 秒轮询，页面不可见时暂停，全部空闲时停止；
      - 切换根会话时清空/标记旧 family 数据，避免短暂混用；
      - 请求失败保留上一次有效数据，不使用 0 覆盖；
      验证：hook 单测或组件测试覆盖轮询开关、family 切换、并发请求取消、失败保留旧值
- [x] 3.3 确保家族用量与当前会话 `sessionStats` 分别存在且不会互相覆盖：当前会话字段用于文件、
      上下文与消息列，家族字段用于消耗量与合计时间；验证：组件测试中主会话 `$0.18`、子 Agent
      `$4.71` 时合计为 `$4.89`，当前会话值仍为 `$0.18`

## 4. 右上角与会话信息面板

- [x] 4.1 右上角紧凑按钮（桌面与移动端）：
      - 费用、cacheRead、Token tooltip 改用家族合计；
      - 上下文百分比与上下文 tooltip 仍只使用当前会话 `contextUsage`；
      - tooltip 显示本会话 / 子 Agent / 合计的 Token 与费用拆分；
      验证：组件测试覆盖有/无子 Agent、移动端折叠文案、上下文仍为当前会话
- [x] 4.2 「会话信息」弹出面板：
      - 会话文件、ID、项目目录、分支、消息数量保持当前会话；
      - Token / 费用 / 活跃时长 / 工具调用新增「本会话」「子 Agent」「合计」拆分；
      - 合计活跃时长使用区间并集；本会话活跃时长使用当前会话区间并集；
      - 上下文占用保持当前会话，缓存命中率按合计 Token 重新计算并展示公式；
      验证：组件测试断言 `24h25m` 场景显示为约 `12h25m` 并集，Token/费用为三行拆分
- [x] 4.3 更新 i18n 文案（en / zh-CN / zh-TW / ko / ru）：本会话、子 Agent、合计、当前会话上下文、
      家族用量等；验证：`npm test` 中的 i18n 完整性测试通过

## 5. 输入框下方 SessionVitals

- [x] 5.1 `SessionVitals` / `SessionVitalsBody` 接口扩展：接收当前会话 `contextUsage`、当前会话
      `tokens` 与家族 `familyTokens`（无子 Agent 时两者相同）；验证：类型与现有调用方编译通过
- [x] 5.2 上下文指标与弹层保持当前会话：百分比、已用/剩余、自动压缩提示不变；tooltip 或标题
      明确为当前会话上下文，不累加子 Agent；验证：现有 `SessionVitals.test.mjs` 更新后覆盖
- [x] 5.3 缓存指标与弹层切换为家族口径：
      - 芯片显示家族合计缓存命中率；
      - 弹层条形图与读取/写入/未缓存输入使用家族合计；
      - 弹层新增本会话 / 子 Agent / 合计拆分（无子 Agent 时可隐藏拆分）；
      - 缓存公式保持 `cacheRead ÷ (input + cacheRead + cacheWrite)`；
      验证：单测覆盖有/无子 Agent、无数据、公式与拆分文案
- [x] 5.4 `ChatWindow` / `ChatInput` 传递家族 Token 数据；移动端隐藏 `SessionVitals` 的行为保持
      不变；验证：`ChatWindow` 相关测试与移动端布局断言通过

## 6. Agents 面板

- [x] 6.1 `AgentSessionPanel` 接收 AppShell 传入的每会话摘要与家族合计，删除私有
      `useAgentUsage` 与重复请求；验证：面板单测无重复 fetch
- [x] 6.2 单行用量保持该 Agent 自身 Token / 费用 / 活跃时长；合计中 Token / 费用 / 工具调用
      求和、活跃时长使用家族区间并集；验证：并发父子 Agent 测试中合计时间等于并集而非相加，
      且单行数值不变
- [x] 6.3 正在运行的子 Agent 行与合计在轮询后同步更新；会话结束后的最终条目能在下一次轮询
      或结束刷新中体现；验证：模拟运行→结束的 stats 响应序列

## 7. 兼容、性能与边界

- [x] 7.1 旧会话文件（缺少 `durationMs`、包含 `custom_message`/`compaction`/多分支）：
      验证：活跃区间估算不产生负数，后台子 Agent 报告前的空闲不计入父 Agent 活跃时长
- [x] 7.2 无子 Agent 的会话：所有界面显示与变更前一致（右上角、会话信息、SessionVitals、
      Agents 面板单行）；验证：回归快照或组件测试
- [x] 7.3 大量并发子 Agent：40+ 会话、每个日志数 MB 时，stats 轮询在有缓存时不重复全量解析，
      响应时间不随未变化文件线性增长；验证：单元/集成基准或断言缓存命中次数
- [x] 7.4 错误与离线：`/api/sessions/stats` 失败、文件暂时不可读、单个 id 缺失时不显示 0 或
      闪烁，保留上一次有效值；验证：hook 与组件测试

## 8. 文档与验收

- [x] 8.1 更新 `docs/subagents.md`：补充用量与活跃时长的家族口径、区间并集规则与展示位置
- [x] 8.2 更新 `CHANGELOG.md` 的 `Unreleased`（英文在前、中文在后），记录用户可见的统计口径
      变化与修复
- [x] 8.3 运行 `cargo test`、`npm test`（或项目对应测试命令）与 `openspec validate`，确认新增
      单测、集成测试与 UI 测试全部通过
