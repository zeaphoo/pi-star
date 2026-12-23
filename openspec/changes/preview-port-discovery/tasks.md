# Tasks

## 0. 范围与契约确认

- [ ] 0.1 评审并确认本变更边界：只发现当前项目关联进程的 TCP LISTEN 端口、只保留经短超时 HTTP
      探测的可达服务、只读 `GET /api/previews/ports?cwd=`、浏览器/桌面同样适用、点选打开走既有
      Web 预览流程；确认不做 UDP/TLS/局域网扫描、不自动注册/打开、不返回命令与环境变量；验证：
      结论与 `specs/preview-port-discovery/spec.md` 及 `design.md` 一致
- [ ] 0.2 完成 Windows/macOS 平台依赖评审：Windows 使用 `GetExtendedTcpTable`/Toolhelp 所需
      `windows-sys` feature 清单、macOS `lsof`/`ps` 或 libproc 实现选择与性能/权限评估；验证：
      结论与依赖版本记录在 `design.md`，不引入不必要的新依赖

## 1. 服务端：平台端口/进程适配与项目关联

- [ ] 1.1 在 `pi-star-core/src/terminal.rs` 补充只读终端元数据：`TerminalRecord` 保存 shell
      `pid: Option<u32>` 与 `initial_cwd`，提供按项目/id 列出 `(id, pid, initialCwd, currentCwd,
      exited)` 的只读接口；不改变终端创建/输入/关闭/回放行为；验证：现有终端测试通过，新单测
      断言 pid/初始 cwd 可取且在终端退出/关闭后清理
- [ ] 1.2 定义 `ListeningPorts`/进程快照平台 trait 与最小数据结构
      （`{ pid, processName, bindAddr, port }`），实现 Linux 适配器：
      `/proc/net/tcp{,6}` LISTEN（state `0A`）inode ↔ `/proc/<pid>/fd/*`、
      `/proc/<pid>/stat` 进程树、`/proc/<pid>/cwd` 与 `/proc/<pid>/comm`；跳过无权限/已退出
      条目；验证：Rust 单测用可注入假适配器覆盖映射/过滤，Linux 集成测试用真实监听套接字验证
- [ ] 1.3 实现 macOS 适配器（基于 `lsof`/`ps` 或经评审的 libproc 等价方案）与 Windows 适配器
      （`GetExtendedTcpTable` + `CreateToolhelp32Snapshot` 进程树）；为系统命令设置输出/时间
      上限，权限不足或命令失败返回空/部分结果；验证：各平台适配可编译，假适配器单测覆盖进程树、
      失败降级；macOS/Windows 验证步骤写入验收清单
- [ ] 1.4 实现项目关联进程集合：项目根匹配的 `TaskRun` pid 及其子孙、项目终端 shell pid 及其
      子孙、平台可读 cwd 时同用户 cwd 在项目根内的进程（Windows 基线为任务/终端树）；递归构造
      子孙并限制深度/数量；排除 pi-star 自身 pid、主服务端口与预览代理端口；验证：单测覆盖
      任务/终端/外部 cwd/无关进程/自身排除/跨项目隔离/异常进程树上限

## 2. 服务端：地址归一与 HTTP 端口过滤

- [ ] 2.1 实现候选地址规范化与去重：只保留 TCP LISTEN、loopback/未指定/私网绑定（忽略公网），
      `0.0.0.0`/`::` 归一为回环、同端口多地址/双栈合并去重、候选数量上限与 truncated；
      验证：单测覆盖 `0.0.0.0`、`::`、`127.0.0.1`、`[::1]`、私网、公网排除、IPv4/IPv6 重复
      监听与上限
- [ ] 2.2 实现 HTTP 探测：复用 `PreviewRegistry` 同款 no-proxy/不重定向 reqwest 客户端，
      短超时（约 600–800ms）、总预算（约 2s）、并发上限（约 8）、响应读取上限（64 KiB），
      `GET /` 返回任意合法 HTTP 状态即判定为 HTTP 并返回可选 status/title；非 HTTP、超时、
      连接拒绝、TLS-only 排除；不注册目标/不启动代理；验证：单测/集成测试覆盖临时 HTTP 服务
      （含 404/JSON 根路径）、原始 TCP 静默服务、TLS/非 HTTP 响应、探测后 registry 目标数不变
- [ ] 2.3 实现服务端结果缓存与并发单飞：按项目短 TTL（约 2 秒）缓存扫描/探测结果，并发的同
      项目请求合并为一次扫描，过期后重新探测；缓存仅内存不落盘；验证：单测用可注入时钟/扫描器
      断言 TTL、单飞、端口关闭后过期移除与不同项目互不串扰

## 3. 服务端：只读 API 与安全边界

- [ ] 3.1 新增 `GET /api/previews/ports?cwd=` 路由：校验 `cwd` 为目录且在允许根内；不接受
      host/port/pid 参数；调用扫描模块返回 `{ candidates, truncated, scannedAt }`，字段仅含
      url/host/port/可选 processName/status/title；响应 `Cache-Control: no-store`；验证：路由
      集成测试覆盖 400/403、参数忽略/拒绝、响应字段白名单、no-store 与仅 GET
- [ ] 3.2 确保所有阻塞枚举/系统命令/文件读取在阻塞任务池执行并受超时、候选/进程树/响应上限
      保护；适配器失败静默降级为部分/空结果，不返回错误堆栈/命令行/环境变量/完整路径；验证：
      单测覆盖失败降级、截断标记与大候选集不阻塞/不溢出
- [ ] 3.3 保持现有 `POST /api/previews`、Proxy 注册/探活与 `GET /api/tasks/*` 行为不变；验证：
      既有预览/任务相关测试全部通过

## 4. 前端：候选合并、轮询与选择打开

- [ ] 4.1 扩展候选模型与合并纯逻辑（`ui/src/lib/preview-urls.ts` 或新增模块）：候选支持
      source 元数据，实现进程候选与文本 URL 候选按 origin/端口去重（文本带 path 优先）、
      新成功扫描中消失的进程候选移除、失败保留旧文本候选、历史仅在用户打开后记录、不写
      localStorage；验证：新增纯逻辑单测覆盖合并/去重/移除/历史/失败与空结果
- [ ] 4.2 新增 ports API 客户端与预览工作区轮询：仅在 `active && root` 时轮询
      `/api/previews/ports?cwd=`（间隔约 3–5 秒，可与任务轮询共享调度或独立），带递增请求 id/
      AbortController、丢弃过期响应、隐藏/卸载/切换项目停止并清理；失败静默；验证：单测用假
      定时器/假 API 覆盖 active/隐藏/切换/abort/过期响应与错误降级
- [ ] 4.3 更新空白 Web 预览标签与入口列表展示：在 `WebPreviewTabView` 检测列表与
      `PreviewWorkspace` 空状态展示合并候选（地址、可选进程名/状态/标题），点击调用现有
      `open(url)` 流程注册/打开 Web 标签；不自动打开；手动地址输入与最近历史保持可用；验证：
      组件/逻辑单测覆盖进程候选显示、点击打开、端口消失更新与无候选空状态
- [ ] 4.4 补齐五套 locale 文案与新样式（检测服务/进程端口/状态提示），使用现有设计 token 与
      `preview-bar`/空状态规则；验证：`cd ui && npm run typecheck` 与 chrome/locale 测试通过

## 5. 文档与验收

- [ ] 5.1 更新 `docs/agents/preview.md`（含 `Files:` 列表）：记录进程端口发现范围、平台差异与
      降级、HTTP 过滤、候选合并、缓存/轮询与安全边界；验证：`ui/src/app/agent-docs.test.mjs`
      通过
- [ ] 5.2 更新 `CHANGELOG.md` 的 `Unreleased` 段落（英文在前、中文在后）：描述自动发现当前
      项目 HTTP 服务并可一键选择打开的体验；验证：发布脚本 CHANGELOG 检查通过
- [ ] 5.3 跑完整回归：`cargo test --workspace`、`cd app && cargo test`、`cd ui && npm test`、
      `npm run typecheck`、`npm run build`；验证：全部通过且无新增警告回归
- [ ] 5.4 补齐 e2e：e2e 项目目录启动不打印 URL 的真实临时 HTTP 服务与一个原始 TCP 非 HTTP
      监听，打开空白 Web 预览标签验证仅 HTTP 服务自动出现在检测列表、点击可打开并加载；验证
      隐藏预览停止轮询、文本候选与进程候选去重、手动输入与最近历史回归；`npm run test:e2e`
      通过
- [ ] 5.5 手工验收矩阵：浏览器与三平台桌面壳验证任务/终端启动服务、外部项目 cwd 服务（平台
      支持时）、非 HTTP 服务排除、端口关闭消失、无权限/工具缺失静默降级与文本/手动输入不受
      影响；验证：结果记录在变更或 `docs/status.md`
