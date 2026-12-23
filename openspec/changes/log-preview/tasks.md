# Tasks

## 0. 范围与契约确认

- [ ] 0.1 评审并确认本变更边界：只读 `log` 标签、只覆盖任务运行输出环与项目 `*.log` 文件、
  游标增量读取、搜索/级别过滤/跟随 UI；确认不做 PTY 回滚、不写日志、不新建日志存储、不做整文件
  搜索/导出/ANSI 模拟；验证：结论与本规格及 `design.md` 一致
- [ ] 0.2 确认 API 契约与上限：`/api/logs/sources`、`/api/logs/file`、`/api/logs/task/{runId}`
  的查询/响应字段、不透明游标格式、单次 1000 行 / 256 KiB、单行 64 KiB、前端 2000 行上限与
  错误状态码；验证：契约写入 `design.md` 与实现一致，现有 `/api/tasks/*` 响应不变

## 1. 服务端：任务输出游标读取

- [ ] 1.1 扩展 `pi-star-core/src/tasks.rs` 的 `TaskRun`：在输出锁内维护单调游标与环起点，
  保留现有 256 KiB 上限、`\r` 清理与字符边界裁剪；实现 `read_from(cursor, maxBytes, maxLines)`
  返回完整行、`partial`、新游标、环淘汰 `truncated` 与追加中快照；验证：Rust 单测覆盖初始尾部、
  增量追加、环淘汰截断、partial 行不推进、超长行截断、多字节字符边界与并发 append
- [ ] 1.2 保持现有 `TaskRun::view(tail_lines)`、`GET /api/tasks/runs`、`/api/tasks/runs/{id}`、
  `POST /api/tasks/run` 与 URL 发现轮询的响应/行为兼容；验证：现有 `cargo test -p pi-star` 与
  tasks 相关单测/集成测试全部通过
- [ ] 1.3 确认 `TaskRunner` 的 `MAX_RUNS` 淘汰与进程重启后 run 不存在/过期状态可被日志路由
  明确区分，前端可停止轮询；验证：单测/集成测试覆盖过期 run 读取返回 404 或 `expired`

## 2. 服务端：项目日志文件与只读路由

- [ ] 2.1 新增 `crates/pi-star/src/logs/` 模块：在允许项目根内发现 `*.log`（跳过
  node_modules/target/dist/build/.git 等依赖/构建/缓存目录，限制遍历深度 4 层与最多 200 个
  文件，按 mtime 降序），返回相对路径、大小与修改时间；验证：Rust 单测覆盖发现、跳过目录、
  数量上限与根外路径不列出
- [ ] 2.2 实现手动路径解析与安全校验：规范化后必须位于允许根内，拒绝 `..`、根外绝对路径、
  指向根外的符号链接以及目录/非普通文件；验证：单测覆盖 `..`、绝对路径、根外符号链接、目录、
  不存在文件与合法相对路径
- [ ] 2.3 实现文件日志有界增量读取模块：首次尾部窗口（默认/上限 256 KiB）、游标读取、
  UTF-8 与 incomplete 尾部回退、单行 64 KiB 截断、单次 1000 行/256 KiB 上限、未换行尾部
  `partial` 不推进游标、NUL/非法 UTF-8 返回非文本错误；验证：单测覆盖大文件不整读、追加增量、
  超长行、多字节边界、二进制拒绝与响应体上限
- [ ] 2.4 实现文件轮转/截断检测：不透明游标携带 offset 与文件身份（size/mtime/inode 或平台
  等价信息），大小回退、身份变化或元数据不匹配时返回 `reset/truncated` 并从新文件窗口重读；
  验证：单测覆盖截短、替换、rename 轮转、删除后读取与游标格式非法（400）
- [ ] 2.5 新增 `crates/pi-star/src/routes/logs.rs` 并注册路由：`GET /api/logs/sources?cwd=`、
  `GET /api/logs/file?cwd=&path=&cursor=&tail=&maxLines=`、
  `GET /api/logs/task/{runId}?cwd=&cursor=&maxLines=`；全部沿用允许根校验、鉴权与 `no_store`，
  阻塞文件读取放入阻塞任务池，任务路由校验 run.root 与 cwd 匹配；验证：集成测试覆盖鉴权拒绝、
  403 越界、404 缺失/过期、400 游标/参数、跨项目 run 拒绝、响应无缓存头且仅存在 GET 路由

## 3. 前端：标签模型、API 客户端与纯逻辑

- [ ] 3.1 扩展 `ui/src/lib/preview-workspace.ts`：`PreviewTabKind`/`PreviewTab` 增加 `log`、
  定义 `LogPreviewTab`、`newLogPreviewTab()`、来源/标题更新与重复来源聚焦，扩展
  `sanitizeTab`/`sanitizePreviewWorkspace`；验证：新增/既有 `*.test.mjs` 覆盖 log 往返序列化、
  非法 source/path/runId 丢弃、`MAX_PREVIEW_TABS`、旧缓存兼容与项目隔离
- [ ] 3.2 新增日志 API 客户端（如 `ui/src/lib/log-client.ts`）：`fetchLogSources`、
  `fetchLogFile`、`fetchLogTask`、游标传递、错误类别映射与 AbortSignal 支持；验证：纯逻辑/请求
  单测覆盖查询参数编码、参数上限、错误与取消
- [ ] 3.3 新增日志级别/搜索/展示纯逻辑（如 `ui/src/lib/log-level.ts` / `log-view.ts`）：
  `stripAnsi` 后按行首/时间戳/方括号 token 识别 ERROR/WARN/INFO/DEBUG/其它，大小写不敏感搜索
  过滤与匹配区间，URL 与 `path:line[:col]` 解析；验证：单测覆盖各种前缀格式、ANSI 行、未识别行、
  空搜索、大小写、链接边界与无效路径不误报
- [ ] 3.4 新增日志视图状态/轮询状态纯逻辑（如 reducer/helper）：active/follow/paused/cursor、
  首次 tail、增量追加、truncated/reset/expired/错误退避、2000 行/2 MiB 丢弃最旧行与提示、
  清空视图语义；验证：单测覆盖追加不重复、截断/重置替换、暂停不请求、恢复跳最新、过期停止、
  超限丢弃与清空不改游标语义

## 4. 前端：LogPreviewTabView UI

- [ ] 4.1 实现 `ui/src/components/LogPreviewTabView.tsx` 空白/来源选择视图：`source === ""`
  时拉取 `/api/logs/sources`（仅 active），显示任务运行列表（label/command/状态/退出码）与
  项目日志文件列表（相对路径/大小/mtime），支持刷新、点击打开与手动路径输入；验证：组件/逻辑
  单测覆盖加载、空列表、错误、手动路径成功/失败与点击切换来源
- [ ] 4.2 实现查看工具栏与过滤：来源标题/状态、搜索输入与匹配高亮、级别过滤
  （全部/ERROR/WARN/INFO/DEBUG/其它）、清空视图；按 chrome 规则复用 `preview-bar` 高度与
  设计 token（状态色用 `--danger`/`--warning`/`--success`）；验证：组件/逻辑单测覆盖组合过滤、
  高亮、清空与无障碍标签
- [ ] 4.3 实现跟随/暂停/轮询生命周期：默认跟随到底部；用户向上滚动暂停轮询与自动滚动并显示
  恢复/跳到最新；隐藏/非 active 停止轮询；重新可见且仍在底部时恢复；请求完成后再排下一次，
  请求 id/AbortController 丢弃过期响应；错误有限退避并支持重试；验证：单测用假定时器/假 API
  覆盖轮询调度、暂停恢复、隐藏停止、过期响应丢弃、错误退避与清理定时器
- [ ] 4.4 实现日志行渲染与上限/状态提示：安全文本展示（ANSI 剥离、不执行 HTML）、等宽行、
  自动滚动仅跟随底部、2000 行/约 2 MiB 上限丢旧行并提示、truncated/reset/expired/非文本/越界
  可读提示、任务结束/文件删除提示、空状态；验证：组件/逻辑单测与手工长日志滚动检查
- [ ] 4.5 实现行内链接：URL 走 `onOpenPreview`，可识别 `path:line` 走 `onOpenFile` 并定位行；
  回调缺失、路径不存在或格式不完整时保持普通文本且不报错；验证：单测覆盖 URL、文件行号、
  相对路径、无效链接与回调缺失
- [ ] 4.6 补齐五套 locale 文案（en / zh-CN / zh-TW / ko / ru）：入口/标签标题、工具栏、过滤级别、
  跟随/暂停/跳最新、清空、空状态与全部错误/截断提示；验证：`cd ui && npm run typecheck` 与
  locale 完整性测试通过

## 5. 工作区与 AppShell 集成

- [ ] 5.1 扩展 `PreviewTabStrip.tsx`：`NewPreviewKind` 增加 `"log"`、`PreviewKindIcon` 增加
  log 图标、`+` 菜单增加日志入口、标签标题缺省文案处理；扩展 `PreviewWorkspace.tsx` 空状态
  日志卡片与 `tab.kind === "log"` 主体挂载（`active={selected && active}`）；验证：
  `PreviewWorkspace` 相关单测与类型检查通过
- [ ] 5.2 将 `onOpenFile` / `onOpenPreview` 回调从 `AppShell` 沿主视图与右侧 dock 的
  `PreviewWorkspace` 透传（复用现有 `onAtMention`/`handleOpenArtifactFile`/`openWebPreviewTab`
  打开路径），日志标签点击链接时打开 Code 视图定位或 Web 预览；验证：预览主视图与 dock 预览
  两条路径均有实现并通过组件/逻辑测试
- [ ] 5.3 回归既有 preview 行为：web/sqlite/dataset 标签的创建、切换不卸载、关闭/重开、上限、
  旧 localStorage 缓存、dock 预览与主视图状态互不干扰；验证：既有 preview 单测/e2e 通过

## 6. 文档与记录

- [ ] 6.1 更新 `docs/agents/preview.md`（含 `Files:` 列表）：记录 log 标签、两个来源、游标增量
  读取、搜索/过滤/跟随边界、上限与只读安全规则；验证：`ui/src/app/agent-docs.test.mjs` 通过
- [ ] 6.2 更新 `CHANGELOG.md` 的 `Unreleased` 段落（英文在前、中文在后）：描述日志标签与
  搜索/过滤/跟随的用户可见效果；验证：发布脚本 CHANGELOG 检查通过
- [ ] 6.3 在本变更说明或后续文档整理中记录 `preview-expansion` 的 log 段落与本变更重叠、需从
  后者移除，避免重复实现；验证：文档记录明确可追溯

## 7. 测试与验收

- [ ] 7.1 跑服务端测试：`cargo test --workspace` 与 `cd app && cargo test`，确认新增日志模块、
  TaskRun 游标、路由与既有 tasks/preview 测试全部通过且无新增警告回归
- [ ] 7.2 跑前端测试：`cd ui && npm test`、`npm run typecheck`、`npm run build`；验证：新增单测
  与既有 preview/workspace 测试全绿
- [ ] 7.3 补齐 e2e：从 `+` 菜单和空状态打开日志标签、选择 `.log` 文件搜索/过滤/跟随/暂停/
  清空；运行输出日志的任务并跟随追加；隐藏标签停止轮询；越界/非文本/截断/轮转提示；旧缓存
  兼容；验证：`npm run test:e2e` 相关用例通过
- [ ] 7.4 只读与安全验证：浏览/过滤/暂停/清空/刷新前后日志文件内容/大小不变、任务状态不变；
  localStorage/session 状态不出现日志内容；越界路径、根外符号链接、跨项目 run 均被拒绝；验证：
  集成测试 + 手工/代码检查
- [ ] 7.5 手工验收矩阵：浏览器与三平台桌面壳（Linux/macOS/Windows）验证大日志滚动性能、
  2000 行上限提示、搜索/级别筛选高亮、标签切换保留内容、任务过期提示、文件轮转提示与 dock
  预览入口；验证：验收结果记录在变更或 `docs/status.md`
- [ ] 7.6 确认实现与验收完成后可运行 `openspec archive log-preview`，把 `log-preview` 能力写入
  主 specs；验证：归档前全部任务完成且 `openspec validate --all` 通过
