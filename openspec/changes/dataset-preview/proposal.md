# Proposal

## Why

Pi Star 已经能在文件查看器里把 CSV / TSV 显示成表格，但数据文件仍然只是一个很窄的
预览：只读取文件前一小段、只做前端展示，不能分页、排序、筛选或搜索；JSON / JSONL /
JSONC / JSON5 只能看源码文本，没有结构或表格视图。与此同时，preview 工作区只能打开
Web 页面和 SQLite，项目里生成的数据文件没有统一的查看入口。

数据文件预览与 `preview-expansion` 中的报告、日志、静态站点、端口发现和网络面板相互
独立：它不依赖进程、代理或测试输出，只读取项目内已有文件。把它拆成独立变更，可以先
交付一个边界清晰、可单独验收的只读数据查看能力，同时缩小 `preview-expansion` 的规模。

## What Changes

- **统一只读数据读取服务**：支持 `.csv`、`.tsv`、`.json`、`.jsonl`、`.ndjson`、
  `.jsonc`、`.json5`；服务端负责格式识别、流式/有界解析、类型与列推断、分页、排序、跨列
  搜索、列筛选和导出所需的分页结果。
- **大数据量不整体加载到前端**：服务端按页或树节点返回有界结果，前端只持有当前页表格数据
  或当前展开节点；服务端通过流式/分块读取支持大文件分页，不以“前端一次只拿一页”反向限制
  后端可处理的文件规模。绝不把整份大文件传进浏览器、整表累积在页面内存或写入本地存储。
- **共享数据查看器**：表格视图复用现有 SQLite 结果网格的交互习惯（分页、排序、列筛选、
  搜索、复制、CSV/JSON 导出、列隐藏）；JSON 家族提供结构树，并在数组对象数据上提供
  表格视图；空值、缺失值、截断值与畸形行有明确标记。
- **Preview 工作区入口**：新增 `dataset` 标签 kind、`+` 菜单与空状态入口、项目内数据文件
  发现列表和手动路径输入；标签状态与既有 preview 标签一起按项目/checkout 持久化，切换
  只隐藏不卸载。
- **文件浏览器入口**：文件查看器对受支持的数据文件增加/扩展现有的 preview 模式，默认
  打开为数据视图，源码视图保持一键可切；数据视图只读，不提供单元格编辑或写回。
- **只读与资源边界**：所有读取限定在允许的项目根内，拒绝越界与符号链接逃逸；前端单页行数、
  单元格与响应大小有展示/传输上限，后端另有独立的流式内存、解析时间、扫描预算与并发保护
  上限（不把前端 500 行/1 MiB 当作后端文件大小限制），超限返回截断标记；服务端不整文件
  载入内存，前端不保留多页或整份数据；不执行测试/构建、不启动任务、不修改文件。
- **明确不做**：不处理 XLSX / Parquet / Office 文档，不修改或新增已迁移掉的 `data` kind，
  不做单元格编辑、公式计算、图表或 SQL 查询（SQLite 已有独立能力）。

## Capabilities

### New Capabilities

- `dataset-preview`：只读数据文件的发现、解析、分页查询、结构查看、统一查看器、Preview
  工作区标签、文件浏览器集成以及路径/资源/只读安全边界。

### Modified Capabilities

<!-- 无：现有主 specs 未单独描述 CSV/TSV 文件查看器或 preview dataset 标签。 -->

## Impact

- 服务端：新增 `crates/pi-star/src/dataset/` 与 `crates/pi-star/src/routes/datasets.rs`，
  注册 `/api/datasets/*` 只读路由；复用允许根校验、`serde_json`、阻塞任务池和工作区状态
  约定。JSON5 解析需要小型解析实现或经许可证/体积评审的 Rust 依赖，结论记录在
  `design.md`。
- 前端：扩展 `ui/src/lib/preview-workspace.ts` 的标签模型与清理逻辑；新增共享
  `DatasetViewer`、表格与 JSON 树组件；接入 `PreviewWorkspace`、`PreviewTabStrip` 与
  `FileViewer`；五套 locale 文案；调整/迁移现有 `DelimitedTable` 的解析职责。
- 文档与流程：实现时更新 `docs/agents/preview.md`、`docs/agents/files.md` 的 topic note
  与 `Files:` 列表，更新 `CHANGELOG.md` 的 `Unreleased` 段落（英文在前、中文在后）。
- 范围说明：`preview-expansion` 中已有的 dataset 段落与本变更重叠，后续应另做一次文档
  整理将其从 `preview-expansion` 移除，避免重复实现。
