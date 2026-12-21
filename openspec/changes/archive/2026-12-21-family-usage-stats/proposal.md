# Proposal

## Why

pi-star 的用量与时间统计现在存在三个互相叠加的问题：

1. **并发子 Agent 的时间被重复相加**。Agents 面板的「合计」直接对主 Agent 与每个子 Agent 的
   `totalActiveMs` 求和；父 Agent 等待 `Agent` 工具的时间与子 Agent 自身运行时间重叠，多个子
   Agent 并行时还互相重叠。实测一个界面显示 `24h25m` 的会话，实际墙钟跨度只有 `12h25m`。
2. **活跃时长口径不稳定且不实时**。`total_active_ms` 只按相邻日志条目的时间差累加，除了
   `user`/`bashExecution` 外都算活跃，`custom_message`（后台子 Agent 完成通知）会跨越空闲时间；
   同时 QuickPI / RPC 后端的 `state_json` 与 `get_session_stats` 把 `totalActiveMs` 写死为 `0`，
   会话信息面板只能显示最后一次快照里的旧值。结果是会话信息面板显示 `4h47m`，Agents 面板
   同一会话却显示 `12h25m`。
3. **右上角、输入框下方与会话信息的用量只统计主会话**。主会话 `14.5M tokens / $0.18` 时，
   任务族真实消耗是 `439.5M tokens / $4.89`；用户从右上角、会话信息与输入框下方的上下文/缓存
   指标看不到子 Agent 的消耗，和 Agents 面板的「合计」也不是同一口径。

本变更统一「当前会话」与「Agent 家族」两个概念：消耗类指标按家族可加求和，墙钟活跃时长按
活跃区间并集计算；当前上下文、模型、分支、消息数等仍只属于当前会话。右上角、会话信息面板、
输入框下方的 `SessionVitals` 与 Agents 面板共享同一份家族用量数据与同一时间口径。

## What Changes

- **定义两套指标范围**：
  - 家族可加用量：Token（input/output/cacheRead/cacheWrite/total）、费用、工具调用次数，按
    根会话 + 全部子 Agent 后代求和。
  - 当前会话本地状态：上下文占用、模型、思考等级、分支、项目目录、会话文件/ID、消息数量。
- **重写活跃时长**：后端按条目生成活跃区间（优先使用 assistant / toolResult 的 `durationMs`，
  旧日志回退到带空闲边界的估算），合并重叠区间后返回 `activeMs` 与 `activeSpans`；家族合计
  时间为所有成员区间并集，不再直接相加。
- **补全实时统计链路**：`state_json` / `get_session_stats` 返回真实 `totalActiveMs`，修复
  `/session` 覆盖统计后活跃时长停留在旧快照的问题；两套后端使用同一套计算与缓存。
- **统一数据源**：AppShell 持有家族用量（按 family id 拉取 `/api/sessions/stats`），提供给：
  - 右上角统计按钮与 tooltip；
  - 「会话信息」弹出面板；
  - `ChatWindow` → `ChatInput` → 输入框下方的 `SessionVitals`（上下文 / 缓存两枚指标及其弹层）；
  - Agents 面板单行与「合计」。
- **各界面口径**：
  - 右上角：费用、Token、cacheRead 显示家族合计；上下文百分比仍只显示当前会话；tooltip 给出
    本会话 / 子 Agent / 合计拆分。
  - 会话信息面板：文件、ID、项目、分支、消息列仍为当前会话；用量区域新增本会话 / 子 Agent /
    合计三组 Token、费用、活跃时长与工具调用，并显示当前会话上下文。
  - 输入框下方 `SessionVitals`：上下文指标与弹层保持当前会话；缓存指标与弹层改为家族合计
    缓存命中率、读取/写入/未缓存输入，并在弹层内给出本会话 / 子 Agent / 合计拆分。
  - Agents 面板：单行保持该 Agent 自身用量；合计中 Token / 费用 / 工具调用求和，活跃时长为
    区间并集墙钟时长。
- **服务端统计缓存**：按会话文件的指纹缓存摘要与活跃区间，避免多个子 Agent 运行时每 3 秒
  全量重读所有大日志；文件未变化时复用缓存，变化后重算。
- **兼容旧日志**：缺少 `durationMs` 的旧会话使用回退估算，不返回负值或 NaN；无子 Agent 时所有
  界面数字与现有行为一致。

## Capabilities

### New Capabilities

- `session-usage-stats`: 会话与 Agent 家族的用量/时长统计口径、活跃区间并集、后端统计 API 与
  实时状态、缓存刷新策略，以及右上角、会话信息、输入框下方 `SessionVitals`、Agents 面板的
  展示与拆分规则。

### Modified Capabilities

<!-- 无：主 specs 目录为空，本变更新增能力独立于既有会话/子 Agent 传输行为。 -->

## Impact

- `crates/pi-star-core/src/session.rs`：新增活跃区间提取与合并、`SessionActivity` 结果，替换
  `total_active_ms` 的 gap 累加；为单测导出区间计算。
- `crates/pi-star-core/src/agent/mod.rs`、`agent/harness_backend.rs`：`state_json`、
  `get_session_stats` 返回真实 `totalActiveMs`。
- `crates/pi-star/src/routes/sessions.rs`：`GET /api/sessions/:id` 与 `POST /api/sessions/stats`
  返回 `activeSpans` / `activeMs`（保留 `totalActiveMs` 兼容），并接入按文件指纹的统计缓存。
- `crates/pi-star/src/pi_rpc.rs`：`get_state` / `get_session_stats` 补齐或转发真实的活跃时长，
  使 RPC 引擎与 QuickPI 行为一致。
- `ui/src/hooks/useAgentSession.ts`：`sessionStats` 的活跃时长合并规则与 `/session` 覆盖逻辑，
  不再用旧快照压过新值。
- `ui/src/lib/session-stats.ts`、`session-stats-format.ts`、`types.ts`：家族用量类型、区间并集
  纯函数与格式化。
- `ui/src/components/AppShell.tsx`：新增共享的家族用量 hook/数据，右上角按钮、tooltip 与
  「会话信息」面板改用家族指标并显示拆分。
- `ui/src/components/AgentSessionPanel.tsx`：删除独立 `useAgentUsage`，接受 AppShell 传入的
  每会话与家族用量；合计量改为时间段并集。
- `ui/src/components/ChatWindow.tsx`、`ChatInput.tsx`、`SessionVitals.tsx`：传入家族 Token 与
  当前会话上下文；缓存指标切为家族口径并在弹层显示拆分。
- `ui/src/lib/i18n/messages/*.ts`：新增本会话 / 子 Agent / 合计 / 当前会话上下文等文案。
- 测试：新增活跃区间、区间并集、家族汇总、缓存、实时状态与 UI 渲染测试；扩展会话 stats 集成
  测试与 `SessionVitals.test.mjs`。
- 文档：必要时更新 `docs/subagents.md` 的用量口径说明与 `CHANGELOG.md`。
