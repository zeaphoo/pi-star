# Proposal

## Why

Pi Star 的 preview 工作区已经把“看运行结果”收进同一个窗口：Web 页面（direct / proxy）与只读
SQLite 已经落地，并且按项目保存混合类型的标签条。但对照 VS Code Marketplace 安装量排行可以看到，
开发者在“运行结果旁边”最常需要的能力还有明显缺口：

- 测试跑完后只能回终端翻输出，没有汇总、失败定位和与上一次运行的对比（Test Explorer / 各语言
  Test Runner 一类需求）。
- 脚本或 ETL 产生的 CSV / TSV / JSONL / XLSX 没有表格查看入口（Rainbow CSV、Spreadsheet Viewer、
  Data Wrangler 一类需求）。
- 没有 dev server 的静态页面或构建产物（`dist/`、文档站）无法在窗口里热刷新预览
  （Live Server / Live Preview 一类需求）。
- 长任务和日志文件只能滚终端，缺少搜索、级别过滤和跟随（日志查看类需求）。
- dev server 绑定 `0.0.0.0` 且不打印 URL 时，现有文本规则发现不到目标；Web 预览只有 console，
  没有网络请求面板，排障仍要切到浏览器 DevTools。
- 模型里预留的 `http`（`.http` 控制台）与 `report` 两类标签仍没有主体；Postgres 与 `.http`
  控制台此前被明确暂缓。

本变更参考榜单中与“观看 / 查看运行结果”相关的插件，把下一批 preview 能力整理成一份可实施的提案；
榜单里的语言服务、格式化、lint、Git、远程开发、主题类插件不进入 preview。

## What Changes

- **测试报告标签（`report`）**：发现并解析项目已生成的 JUnit XML / TAP / Vitest-JSON 报告，
  提供汇总与失败优先树，点击 `file:line` 跳到 Code 视图，并与同一报告上一次结果对比标出新增失败。
  只读、不代跑测试。
- **数据文件标签（新增 `dataset`）**：以只读表格查看项目内的 CSV / TSV / JSONL（XLSX 作为只读
  扩展，是否启用由依赖评审决定），支持分页、排序、筛选、复制与 CSV/JSON 导出，复用 SQLite
  结果网格的交互与资源上限。新的 kind 命名为 `dataset`，不恢复已迁移掉的 `data` 名称。
- **静态站点 Live 预览**：选择项目内的 HTML 文件或静态目录，由服务端启动绑定回环地址的静态
  服务并监听文件变化自动刷新；沿用 web 标签与目标注册表的生命周期，不做 JS/TS 转换、SSR 或打包。
- **日志标签（新增 `log`）**：只读查看项目内日志文件或任务输出环，支持搜索、级别过滤、跟随尾部
  与 `file:line` / URL 跳转；不修改文件、不停止或重启任务。
- **进程到监听端口的目标发现（M4）**：从 task 运行与 PTY 进程的子孙进程解析监听端口，补足
  “服务没有打印 URL”时的目标发现；平台实现放在 trait 后面，无权限时静默降级为文本规则。
- **Web 预览网络面板与 console 增强**：代理按目标记录有上限的内存网络请求摘要（方法、路径、
  状态、耗时、字节数与 WebSocket 生命周期，不记录请求/响应体，敏感头脱敏），UI 抽屉增加
  Console / Network 切换、级别与搜索过滤；仅 proxy 模式可用。
- **边界不变**：延续“看结果，不改/不控结果”的边界与不发明格式的原则；所有新能力只读已有文件、
  已有进程输出与已有报告，不新增自有任务/报告格式，不自动运行测试或构建。
- **明确不在本变更内**：`.http` 控制台与 Postgres 延续 `app-preview` 的暂缓决定（设计留在
  `app-preview` 第 3 / 第 4 节，若解除暂缓另行评审并优先恢复）；headless 浏览器 / 截图 / 让 Agent
  读 DOM、PDF / Office 文档、SQLite ER 图、OpenAPI / GraphQL 文档、Docker 容器管理、Live Share
  以及语言服务、格式化、lint、Git、主题类插件能力均不进入 preview。

## Capabilities

### New Capabilities

- `preview-workspace`: preview 工作区的运行结果查看能力扩展——报告、数据文件、静态站点、日志、
  进程端口发现、网络面板与控制台增强，以及统一的只读/安全边界与标签兼容规则。

### Modified Capabilities

<!-- 无：主 specs 目录为空；既有 preview 实现（web / sqlite）作为本变更的基础，不在本变更内改写。 -->

## Impact

- 前端：`PreviewWorkspace`、`PreviewTabStrip`、`preview-workspace` 状态与类型、新增的
  `ReportPreviewTabView` / `DatasetPreviewTabView` / `LogPreviewTabView` 及网络面板组件，
  五套 locale 文案与单测 / e2e。
- 服务端：新增报告、数据文件、日志的读取路由，预览注册表增加静态目标与网络记录环，
  任务/终端进程端口发现（M4）；复用现有 `quick-xml`、`reqwest` 与文件监听能力，XLSX 是否引入
  只读解析依赖需单独评审。
- 安全：所有读取限制在允许的项目根内；静态服务仅监听回环与允许的 host；新增接口不允许写文件、
  执行测试或重放请求；网络记录不保存请求/响应体并脱敏敏感头。
- 文档与流程：实现时更新 `docs/agents/preview.md`（及其 `Files:` 列表）、`CHANGELOG.md` 的
  `Unreleased` 段落；本提案阶段只新增 OpenSpec 文档，不提交实现代码。
