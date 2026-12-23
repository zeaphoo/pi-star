# Proposal

## Why

Web 预览目前主要靠“从终端/任务输出文本里匹配 URL”来发现目标（`ui/src/lib/preview-urls.ts`）。
开发服务器经常只打印 `Listening on 0.0.0.0:5173`、只打印端口、完全不打印地址，或者把地址
藏在启动日志之外；此时用户只能在预览标签的地址栏里手动输入 `http://localhost:5173`。同时，
主机上还可能存在大量不是 HTTP 的监听端口，不能把所有监听端口都当成可预览目标。

本变更提供**项目级进程端口自动发现**：自动扫描与当前项目关联的进程所拥有的 TCP 监听端口，
通过短超时 HTTP 探测只保留 HTTP 服务，并在预览的候选目标列表中提供一键选择打开。它不替代
现有文本 URL 规则，而是与之合并去重；手动输入仍然保留作为兜底。该能力对应原
`preview-expansion` 中未完成的“进程到监听端口发现（M4）”；`preview-expansion` 已废止，本变更
作为其独立替代。

## What Changes

- **项目进程与监听端口扫描**：服务端按当前项目 `cwd` 收集“项目关联进程”——该项目的任务运行
  进程及其子孙、cwd 属于项目的终端 PTY 及其子孙，以及平台可可靠读取 cwd 时同一用户下工作目录
  位于项目根内的进程——并读取它们拥有的 TCP LISTEN 套接字。
- **HTTP 端口过滤**：将 `0.0.0.0` / `::` 等绑定地址规范化为本机可访问的回环地址，合并同一端口
  的多协议/多地址监听，排除 pi-star 自身服务端口与预览代理端口；对候选端口做短超时、无代理、
  不跟随重定向的 HTTP 探测，只有返回合法 HTTP 响应的端口才列为候选。非 HTTP 的 TCP 服务
  （数据库、Redis、原始 TCP、TLS-only 等）不显示。扫描不自动注册预览目标，也不启动代理。
- **只读发现 API**：新增 `GET /api/previews/ports?cwd=`，校验允许根，仅接受项目 `cwd`（不接受
  用户指定 pid/端口/主机以避免探测任意本地端口），返回候选、进程名/状态等最小元数据与截断标记；
  带每项目短 TTL 缓存与并发/数量/超时上限，结果不缓存到客户端存储。
- **预览选择打开**：前端在预览工作区可见时轮询发现接口，把进程发现候选与现有文本 URL 候选按
  origin 合并去重；Web 预览空白标签（以及入口空状态）显示可点击的检测服务列表（地址、可选
  进程名/状态），点击即按现有流程创建/聚焦 Web 预览标签并加载页面。端口关闭/服务消失后候选
  自动从列表移除；最近历史与手动输入保持现状，不自动打开任何页面。
- **平台与降级**：Linux 读取 `/proc`（TCP 表、fd inode、进程树、cwd）；macOS 使用 `lsof`/
  `ps` 或等价系统 API；Windows 使用 `GetExtendedTcpTable` 与 Toolhelp 进程树（不依赖读取其他
  进程 cwd 的未公开接口，基线只覆盖任务/终端进程树，平台可读时再扩展项目 cwd 进程）。权限
  不足、工具缺失或调用失败时静默降级为已能发现部分/空结果，不影响现有文本发现与预览。
- **明确不做**：不自动打开或自动注册候选，不扫描/探测非 HTTP 端口，不枚举与项目无关的系统服务，
  不做局域网/端口段扫描，不读取或返回进程命令行/环境变量，不杀死/重启任何进程，不做 UDP 或
  HTTPS 证书探测，不替换现有文本 URL 发现与手动地址输入。

## Capabilities

### New Capabilities

- `preview-port-discovery`：Web 预览的项目关联进程 TCP 监听端口发现、HTTP 过滤、只读发现 API、
  候选与文本 URL 合并展示及一键选择打开，以及平台降级与安全/资源边界。

### Modified Capabilities

<!-- 无：现有主 specs 未单独描述预览端口发现；preview-expansion 已废止，不产生主 spec 增量。 -->

## Impact

- **服务端**：新增 `crates/pi-star/src/preview/ports*.rs`（平台适配 trait 与实现、进程关联、
  地址归一、HTTP 探测、缓存）与 `crates/pi-star/src/routes/preview.rs` 的
  `GET /api/previews/ports` 路由；`TerminalManager` 需要暴露 PTY pid/cwd/初始目录信息；
  复用 `PreviewRegistry` 的 reqwest no-proxy 客户端与允许根校验。Windows 需评审并补充
  `windows-sys` 网络/进程枚举 feature；不引入新的大依赖，不新增外部服务。
- **前端**：扩展 `ui/src/lib/preview-urls.ts`（或新增候选模块）的候选类型与合并逻辑；新增
  ports API 客户端与工作区可见时的轮询（带 AbortController/过期响应丢弃）；`PreviewWorkspace`
  与 `WebPreviewTabView` 空白标签的检测列表展示进程来源与状态；五套 locale 文案与单测/e2e。
- **文档与流程**：实现时更新 `docs/agents/preview.md`（含 `Files:` 列表）与 `CHANGELOG.md`
  的 `Unreleased` 段落；记录各平台能力差异与降级行为。
