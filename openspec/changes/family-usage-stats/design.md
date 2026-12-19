# Design

## Context

当前 pi-star 的用量与时间统计分散在四条链路里：

- 右上角统计按钮与「会话信息」弹出面板读 `AppShell` 的 `sessionStats`，来源是 `ChatWindow`
  推送的当前会话 `sessionStats`（`useAgentSession` 基于 `GET /api/sessions/:id` 快照与实时
  `get_state` 合并）；
- 输入框下方的 `SessionVitals` 由 `ChatInput` 传入 `contextUsage` 与 `sessionStats.tokens`；
- Agents 面板在 `AgentSessionPanel` 内自己调用 `POST /api/sessions/stats` 拉取
  `[root, ...subagents]` 的摘要并直接相加；
- 活跃时长后端只有 `total_active_ms(&entries)`：按相邻条目时间差累加，只有 `user` /
  `bashExecution` 作为边界，且 `state_json` / `get_session_stats` 的 `totalActiveMs` 被写死为
  `0`（`crates/pi-star-core/src/agent/mod.rs`、`agent/harness_backend.rs`）。

真实会话的核算结果（`2026-12-18T13-35-27-596Z_554fd8c4-...jsonl`）：

- 主会话 `total_active_ms` 约 `12h25m`，恰好等于日志首尾跨度；其中 39 次 `Agent` 工具调用
  的等待时长约 `11h45m`；
- 子 Agent 自身活跃时长合计约 `12h`；
- Agents 面板「合计」把两者相加得到 `24h25m`，而所有会话活跃区间的并集只有约 `12h25m`；
- 会话信息面板停在 `4h47m`，因为最后一次 `/session` 命令覆盖了 Token / 费用，但
  `totalActiveMs` 仍取自旧快照，实时值又是 `0`；
- Token 与费用本身是可加的：主会话 `14.5M / $0.18` 与文件一致，子 Agent 合计约
  `425M / $4.71`，总计 `439.5M / $4.89`；问题在于右上角、会话信息与输入框下方只展示主会话，
  与 Agents 面板的「合计」口径不一致。

## Goals / Non-Goals

**Goals:**

- 明确区分两类指标：**家族可加用量**与**当前会话本地状态**，所有界面使用同一口径与同一份数据源。
- 活跃时长改用真正可合并的活跃区间：父子 Agent 等待重叠、并发子 Agent 重叠只计一次；后台
  子 Agent 空闲通知不污染父 Agent 活跃时长。
- 修复快照与实时活跃时长不一致，`/session` 命令后数字也保持正确。
- 右上角、会话信息、输入框下方 `SessionVitals`、Agents 面板四处数字一致，且都能看到本会话 /
  子 Agent / 合计拆分。
- 多子 Agent 并发与长日志下 stats 轮询不再每次都全量解析所有文件。

**Non-Goals:**

- 不把上下文占用、contextWindow、模型、思考等级、分支、项目目录、会话文件/ID、消息数量改为
  家族合计：这些属于当前会话，合并没有物理意义。
- 不改变 pi 会话文件格式，不新增必须由 pi CLI 理解的字段；`durationMs` 缺失时只在 pi-star
  侧做回退估算。
- 不改变子 Agent 的只读（read-only）查看方式：点击子 Agent 仍打开父会话上的只读弹窗，不把
  子 Agent 设为主 chat；只读弹窗若展示用量，只展示该子 Agent 自身。
- 不改变 fork 语义：fork 会话是独立家族根，不把 fork 来源计入当前家族。
- 不做跨机器/跨项目聚合，也不做持久化历史统计数据库；统计来自会话文件与内存缓存。

## Decisions

### 1. 家族与指标范围

**家族（family）** = 当前根会话 + 所有 `relation.kind = "subagent"` 的后代会话（递归追溯
`parentSessionId`）。fork 会话不折叠，是独立根；`side` 等未来隐藏关系若重新引入，按
`ownEntries` 规则单独处理。

| 指标 | 口径 | 原因 |
| --- | --- | --- |
| Token input/output/cacheRead/cacheWrite/total | 家族求和 | 逐次模型调用的计费量，可加 |
| 费用 cost | 家族求和 | 同上 |
| 工具调用次数 toolCalls | 家族求和 | 消耗量 |
| 活跃时长 | 家族为区间并集墙钟时长；单会话为其自身区间并集 | 区间会重叠，不能直接相加 |
| 上下文占用 / contextWindow | 当前会话 | 每个 Agent 有独立上下文窗口 |
| 模型 / 思考等级 / 分支 / 项目目录 | 当前会话 | 会话状态而非消耗量 |
| 会话文件 / ID / 名称 | 当前会话 | 标识 |
| 消息数量（用户/助手/工具调用/工具结果/总计） | 当前会话 | 描述当前 transcript；其中 toolCalls 不参与家族求和展示，家族工具调用在用量区单独展示 |
| 缓存命中率 | 用合计 Token 按同一公式重算 | 合计命中率不是两会话命中率的算术平均 |

### 2. 活跃区间算法

在 `crates/pi-star-core/src/session.rs` 实现 `session_active_spans(entries) -> SessionActivity`：

```jsonc
{
  "activeSpans": [[startMs, endMs], ...],
  "activeMs": 1234567
}
```

区间来源：

- assistant 条目：`[entry.timestamp - message.durationMs, entry.timestamp]`。
  日志中 assistant 的 entry timestamp 是请求结束时间，`message.timestamp` 是请求开始时间，
  两者差值即 `durationMs`；已在真实会话中核对。
- toolResult 条目：`[entry.timestamp - message.durationMs, entry.timestamp]`。
  `Agent` 工具调用的区间与子 Agent 的开始/结束时间吻合，因此父 Agent 等待区间天然与子 Agent
  活跃区间重叠，家族并集自动去重。
- 只有 `durationMs` 有效（有限且 `> 0`）时使用区间；不改变文件中的字段。
- 旧日志（整个文件没有任何 `durationMs`）回退到基于时间戳间隔的估算：保留现有
  `message | compaction | branch_summary | custom_message` 条目筛选，但把
  `user` / `bashExecution` / `custom_message` 作为空闲边界，忽略非单调时间戳，且不跨越
  `user` 边界累加；该结果标记为估算。混合文件按条目处理：有 `durationMs` 的用区间，没有的
  回退 gap，但必须保证结果非负。
- 合并重叠或首尾相接的区间（`next.start <= current.end` 视为同一段），输出排序后的不重叠
  区间；`activeMs = Σ(end - start)`。
- 不按文件顺序直接累加；条目分支/乱序不影响区间合并结果。

**家族活跃时长** = 对家族所有成员的 `activeSpans` 做同样的合并后求总时长。前端在
`sumFamilyUsage` 中完成；服务端只负责每个会话自己的区间与时长，避免为了 UI 组合新增复杂的
家族查询接口。

**父 Agent 行显示的时长**：仍为该会话自身活跃区间并集（包含等待子 Agent 的时间，因为该会话
确实在运行/等待）；「合计」才是家族墙钟并集，避免把 `12h25m` 误显示成 `24h25m`。若未来需要在
行内展示「净工作（不含等待子 Agent）」，作为独立字段另加，不改变现有语义。

### 3. 统计接口与实时状态

- `GET /api/sessions/:id` 增加 `activeSpans` 与 `activeMs`；`totalActiveMs` 保留为兼容别名，
  值等于 `activeMs`。
- `POST /api/sessions/stats` 每个会话摘要增加 `activeSpans` 与 `activeMs`（保留
  `totalActiveMs`）。响应结构保持 `{ stats: { [id]: ... } }`，不新增家族接口。
- 前端 `SessionUsageSummary` 增加字段；`FamilyUsage` 由 `sumFamilyUsage` 计算。家族 id 列表
  来自 `activeSessionFamily`（`session-family.ts` 已有根与子 Agent 解析）。
- `state_json` / `get_session_stats`：
  - QuickPI 从内存条目计算（与文件读到的条目一致）；
  - RPC 引擎由 Rust 侧通过会话文件缓存计算，或通过 agent extension 上报内存条目；
  - 两者返回同一结构，字段非零且随条目增长单调增加。
- `/session` 命令的 `sessionStatsOverride`：保留它对 Token / 费用的覆盖，但活跃时长不得使用
  旧快照；覆盖后触发一次会话统计刷新，或覆盖前把当前值替换为最新实时值。`useAgentSession`
  的 `Math.max(snapshot, live)` 规则保留，但前提是 live 不再总是 `0`。
- `useAgentSession` 的 `sessionStats` 仍表示当前会话；家族用量不塞进这个对象，避免当前会话
  的上下文/消息/文件被家族值污染。

### 4. 共享家族用量数据层

在 `AppShell` 新增 `useFamilyUsage(family, runningSessionIds)`：

- 输入：当前 `activeSessionFamily`（没有则仅当前选中会话）、`runningSessionIds`。
- 请求：`POST /api/sessions/stats`，body `{ ids: [root.id, ...subagents.map(id)] }`。
- 轮询：任一成员在运行中时每 3 秒请求一次；`document.visibilityState !== "visible"` 时跳过；
  全部空闲时只请求一次，不轮询。
- 请求取消：依赖变化、组件卸载时 `AbortController.abort()`；同一时刻最多一个 in-flight 请求。
- 失败处理：保留上一次有效 `byId` / `familyUsage`，不清零、不把缺失 id 当 0；首次失败时回退
  到当前会话 `sessionStats`，避免界面闪空。
- 切换根会话：把 `usage` 按 family key（root id 或 idsKey）隔离，旧 family 响应落地时按
  idsKey 丢弃。
- 输出：
  - `bySession: Record<id, SessionUsageSummary>`（用于 Agents 面板单行）；
  - `family: FamilyUsage`（本会话 / 子 Agent / 合计的 tokens、cost、toolCalls、activeMs、
    activeSpans、子 Agent 数量）。
- `AgentSessionPanel` 不再自己 `useAgentUsage`，改为接收 `bySession` 与 `family`；AppShell 同时
  把它传给右上角、会话信息与 `ChatWindow` → `ChatInput` → `SessionVitals`。

### 5. 四处 UI 的统一展示

| 位置 | 当前会话 / 家族口径 |
| --- | --- |
| 右上角紧凑按钮（桌面） | 费用、cacheRead 用家族合计；上下文 `% / window` 用当前会话；tooltip 拆分本会话 / 子 Agent / 合计 Token 与费用，并附当前会话上下文 |
| 右上角紧凑按钮（移动端） | 费用用家族合计；上下文用当前会话；tooltip 同上 |
| 「会话信息」弹出面板 | 文件/ID/项目/分支/消息列保持当前会话；Token、费用、活跃时长、工具调用展示本会话 / 子 Agent / 合计三组；上下文与当前会话缓存命中率保持当前会话；合计缓存命中率按合计 Token 重算 |
| 输入框下方 `SessionVitals` 上下文指标 | 保持当前会话：百分比、已用/剩余、自动压缩提示不变；文案/tooltip 标明当前会话上下文 |
| 输入框下方 `SessionVitals` 缓存指标 | 改用家族合计：芯片显示家族合并命中率；弹层条形图与读取/写入/未缓存输入用家族合计，并显示本会话 / 子 Agent / 合计拆分；公式不变 |
| Agents 面板单行 | 该 Agent 自身 Token、费用、活跃时长 |
| Agents 面板「合计」 | Token、费用、工具调用求和；活跃时长用家族区间并集；tooltip 说明口径 |

无子 Agent 时：`family === currentSession`，所有位置显示的数值与现在完全一致；`SessionVitals`
的拆分行可隐藏或只显示合计。没有 Token/费用数据时维持现有的空态（不显示 0 或 `No data yet`
之外的假数据）。

「会话信息」与右上角共享同一 `family` 对象；`SessionVitals` 的缓存数据来自 `family.tokens`，
上下文来自当前会话 `contextUsage`。这样同一屏内不会出现两个不同口径的“Token 合计”。

### 6. 统计缓存与刷新

在 `crates/pi-star/src/routes/sessions.rs`（或 `pi-star-core` 独立模块）增加按会话路径的缓存：

```text
CacheEntry {
  fingerprint: (size, mtimeNs) | (entryCount, lastEntryId),
  summary: SessionUsageSummary { tokens, cost, toolCalls, activeMs, activeSpans, ... },
  lastAccess: Instant
}
```

- 读取前 `stat` 文件；指纹一致直接返回缓存，不解析 JSONL。
- 指纹变化（追加、压缩重写、fork）时重新 `read_session` 并一次遍历同时计算 `compute_stats`
  与 `session_active_spans`，避免当前两条路径重复扫描。
- 容量上限（例如 512 个会话）按 LRU 淘汰；损坏/被删除的会话移除缓存并保持现有“缺失 id 不
  返回”的响应语义。
- 正在被写入的文件若末尾有半行，沿用现有解析器跳过坏行；下一次指纹变化后自然补齐。
- 统计缓存不改变会话列表缓存、`session_index` 或 `GET /api/sessions/:id` 的响应语义。
- 前端只轮询运行中的 family；会话结束后补一次刷新以拿到最终落盘条目（子 Agent 完成状态与
  结果条目可能在上一次轮询后写入）。

### 7. 缓存命中率公式

沿用现有公式但输入改为对应范围：

```text
hitRate = cacheRead / (input + cacheRead + cacheWrite)
```

- 本会话命中率：当前会话 `tokens`。
- 合计命中率：家族 `tokens` 求和后按同一公式计算（不是两个百分比的平均）。
- `SessionVitals` 的缓存面板展示的 `cacheRead` / `cacheWrite` / `input` 与百分比必须来自同一
  范围（合计），并在有子 Agent 时给出本会话与子 Agent 的拆分值。

## Risks / Trade-offs

- **旧日志回退精度有限**：没有 `durationMs` 的会话仍依赖时间戳估算，可能把长时间空转算入或
  少算；在 UI 中属于估算口径，新日志（pi 1.1+ 记录 `durationMs`）为精确区间。测试固定旧日志
  行为，避免回归。
- **`activeSpans` 响应体积**：区间按重叠合并后通常很少；极端大量不连续工具调用的会话可能返回
  数百段，仍远小于完整会话 JSONL。必要时只返回合并后区间，不返回原始每条目区间。
- **父行时间仍包含等待子 Agent**：若用户把主行 `12h25m` 理解为净工作会疑惑；通过 tooltip 与
  「合计 = 墙钟并集」文案说明，后续可按需另加净工作字段。
- **缓存一致性**：文件 `mtime` 精度在部分文件系统较低；用 `size + mtime` 双指纹，必要时在
  `size` 相同但内容重写（如压缩重写通常改变大小）时仍以 size 变化触发重算；测试覆盖。
- **RPC 后端的实时条目**：pi 进程可能先写内存再落盘；统计以落盘文件为准，轮询间隔内可能短暂
  落后一个条目；`get_state` 若使用 extension 内存条目则与文件缓存保持一致。验收要求最终值
  与 `GET /api/sessions/:id` 一致。
