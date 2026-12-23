# Spec Delta

## Purpose

定义 preview 工作区在既有 Web 与 SQLite 能力之上的扩展：新的标签 kind、测试报告、数据文件、
静态站点 Live 预览、日志、进程端口发现、Web 预览网络面板与控制台增强，以及统一的只读、安全与
兼容边界。

## ADDED Requirements

### Requirement: 预览标签模型的扩展与兼容

App SHALL 在既有 `web` / `sqlite` 标签保持不变的前提下，扩展预览标签模型以支持 `report`、
`dataset` 与 `log`，并保留已暂缓的 `http` 占位。新增标签 MUST 按项目（及 checkout）与既有标签
一起持久化、受 `MAX_PREVIEW_TABS` 上限约束、在切换时保持挂载与状态；`sanitizePreviewWorkspace()`
MUST 兼容旧状态，继续把旧的 `kind: "data"` 读作 `sqlite`，并拒绝未知 kind。数据文件标签的
kind 名称 MUST 为 `dataset`，MUST NOT 复用 `data`。

#### Scenario: 从加号菜单打开新标签

- **WHEN** 用户打开预览标签条的 `+` 菜单
- **THEN** 菜单提供 Web、SQLite、测试报告、数据文件、日志与静态站点入口，并沿用既有菜单定位与
  键盘行为

#### Scenario: 旧本地状态兼容

- **WHEN** 浏览器存储中存在包含 `kind: "data"`、`kind: "sqlite"` 或未知 kind 的旧预览工作区状态
- **THEN** `data` 被迁移为 `sqlite`，已知 kind 正常恢复，未知 kind 被安全丢弃且不导致工作区损坏

#### Scenario: 项目之间隔离

- **WHEN** 用户在两个项目之间切换并分别打开报告 / 数据文件 / 日志标签
- **THEN** 各项目恢复自己的标签集合与激活标签，不互相泄漏标签或文件状态

### Requirement: 测试报告标签（report）

App SHALL 只读发现并解析允许项目根内已经生成的 JUnit XML、TAP 与 Vitest/Jest JSON 报告，
并 MUST NOT 运行测试、生成报告或写回报告文件。解析结果 SHALL 归一化包含套件、用例、状态、耗时、
可选文件与行号、错误消息与标准输出，并在 UI 中显示通过/失败/跳过/耗时汇总与失败优先树。
点击 `file:line` MUST 在 Code 视图打开对应文件并定位；当同一报告存在上一次结果时，UI MUST 标出
新增失败、修复与仍失败。畸形、超限或非报告文件 MUST 返回可展示的错误或截断标记，且 MUST NOT
使服务或界面崩溃。

#### Scenario: 解析测试失败并跳转

- **WHEN** 用户选择一个包含失败用例的 JUnit / TAP / Vitest 报告
- **THEN** 汇总显示失败数量，失败用例排在前面，点击其 `file:line` 打开 Code 视图并定位到该位置

#### Scenario: 与上一次运行对比

- **WHEN** 同一报告文件第二次被读取且结果中出现了上次通过的失败用例
- **THEN** UI 把该用例标为新增失败，并区分修复与仍失败的用例

#### Scenario: 畸形或超大报告

- **WHEN** 报告文件格式错误、超出大小上限或不是可识别格式
- **THEN** 标签显示明确错误或截断提示，应用不崩溃，且不执行任何测试命令

### Requirement: 数据文件标签（dataset）

App SHALL 以只读表格查看允许项目根内的 CSV、TSV 与 JSONL 文件（XLSX 若经依赖评审启用则同样
遵守本要求），并 MUST NOT 修改文件或提供写回入口。读取 MUST 在服务端流式进行并受行数、列数、
单元格大小、响应大小与时间上限约束，超限 MUST 截断并标记；路径 MUST 规范化后校验，拒绝越界与
符号链接逃逸。UI SHALL 复用/对齐 SQLite 结果网格的分页、排序、列过滤、搜索、复制列与 CSV/JSON
导出交互，并清晰区分空值、缺失值与普通文本；空白或畸形 JSONL 行 MUST 局部标记错误而不使整份
文件失败。

#### Scenario: 打开大 CSV 分页浏览

- **WHEN** 用户打开一个行数超过单页上限的 CSV 文件
- **THEN** 首屏只返回分页行并带有可翻页与截断信息，排序、筛选和搜索基于服务端结果工作

#### Scenario: JSONL 字段推断

- **WHEN** 用户打开包含字段并集且个别行畸形/缺字段的 JSONL 文件
- **THEN** 表格显示推断出的列并对缺少字段的单元格留空，畸形行有可辨识的错误标记

#### Scenario: 越界路径被拒绝

- **WHEN** 用户输入或请求项目允许根之外的文件路径（含 `..` 或符号链接逃逸）
- **THEN** 服务端拒绝读取并返回错误，不返回任何文件内容

#### Scenario: 只读导出

- **WHEN** 用户点击导出 CSV 或 JSON
- **THEN** 导出内容来自当前服务端返回的页数据，原文件保持不变

### Requirement: 静态站点 Live 预览

App SHALL 允许用户选择允许项目根内的 HTML 文件或静态目录，并由服务端启动绑定回环或与主服务
相同 host 的独立临时端口静态服务进行预览。静态服务 MUST 仅接受 GET/HEAD、默认映射目录的
`index.html`、使用显式 MIME 类型表，并拒绝 `..`、绝对路径与指向根外的符号链接；它 MUST NOT
占用 pi-star 自身端口或挂载到主服务路径下，MUST NOT 做 JS/TS 转换、SSR、打包或请求代理。
预览页 MUST 在所选目录内文件变化后自动刷新（防抖，跳过依赖与缓存目录），且发送刷新通知 MUST NOT
修改磁盘文件。创建后的预览 SHALL 使用现有 `web` 标签与目标生命周期（设备尺寸、刷新、外部打开、
上限与关闭行为）。

#### Scenario: 预览静态目录并在修改后刷新

- **WHEN** 用户选择项目的 `dist/` 目录并修改其中的 CSS 或 HTML 文件
- **THEN** 预览加载 `dist/index.html` 及其 root-relative 资产，修改保存后页面自动刷新

#### Scenario: 静态服务越界请求

- **WHEN** 页面或用户向静态服务请求 `../` 路径或指向根外的符号链接
- **THEN** 请求被拒绝，不返回项目根之外的文件

#### Scenario: 不占用 pi-star 端口

- **WHEN** 用户打开多个静态站点预览
- **THEN** 每个目标使用各自独立的临时端口，pi-star 主服务端口不被复用或监听

### Requirement: 日志标签（log）

App SHALL 提供只读日志标签，查看允许项目根内的日志文件或现有任务运行的输出环。读取 MUST 支持
基于游标的增量获取，并受行数、字节数与行长上限约束，超限 MUST 截断并标记。UI SHALL 提供搜索、
级别过滤、跟随尾部与暂停跟随；跟随在标签不可见时应暂停；URL 与可识别的 `file:line` SHOULD 可
点击并走既有打开逻辑；前端条目数 MUST 有上限。日志标签 MUST NOT 修改或写回日志文件，MUST NOT
停止、重启或向任务发送输入。

#### Scenario: 跟随任务输出

- **WHEN** 任务仍在运行并持续输出新日志
- **THEN** 日志标签在可见且跟随开启时按游标追加新行，条目超过上限时丢弃最旧行并提示；隐藏标签时停止强制滚动

#### Scenario: 搜索与级别过滤

- **WHEN** 用户输入搜索词并选择只显示 ERROR 级别
- **THEN** 列表只保留匹配搜索词且级别识别为 ERROR 的行，未识别级别的行按“其它”处理

#### Scenario: 不修改日志与任务

- **WHEN** 用户在日志标签中浏览、搜索、暂停或清空视图
- **THEN** 对应磁盘日志文件与任务进程状态均不发生变化

### Requirement: 进程到监听端口的目标发现

App SHALL 从任务运行进程与终端 PTY 进程的子孙进程发现其拥有的监听端口，并把符合本地条件的
候选（回环、`0.0.0.0`、`::`）与文本 URL 候选去重合并到预览目标发现中。发现 MUST 排除 pi-star
自身端口，MUST NOT 把与这些任务/终端进程无关的系统服务列为预览目标；平台能力不足、权限不足或
读取失败时 MUST 静默降级为现有文本 URL 规则，不得报错或阻塞工作区。候选仍需经过既有探活
语义后才作为可用目标显示。

#### Scenario: dev server 未打印 URL

- **WHEN** 任务启动的 dev server 绑定 `0.0.0.0` 且输出中没有打印访问地址
- **THEN** 预览发现列表出现该监听端口对应的本地地址，点击可在预览中打开

#### Scenario: 无关服务不被列出

- **WHEN** 主机上存在并非由该项目任务或终端进程启动的监听服务
- **THEN** 该服务不会仅因监听端口而被加入当前项目的预览候选

#### Scenario: 平台读取失败

- **WHEN** 进程/端口枚举因权限或平台能力而失败或命令不可用
- **THEN** 发现静默返回空结果，原有文本 URL 发现与预览功能保持正常

### Requirement: Web 预览网络面板与控制台增强

在 proxy 模式下，代理 SHALL 按目标在内存中记录有上限的网络条目：方法、路径、状态码、耗时、
请求/响应字节数与 WebSocket 打开/关闭/错误事件。记录 MUST NOT 包含请求体或响应体；
`Authorization`、`Cookie`、`Set-Cookie` 等敏感头 MUST 在服务端脱敏或仅记录存在性，MUST NOT 把
原始值发回前端。客户端 SHALL 能只读获取增量摘要，UI 抽屉 SHALL 提供 Console 与 Network 两个
视图，Console 支持级别过滤与搜索，Network 显示受限条目列表与摘要。两者 MUST 仅在 proxy 模式
可用，在 direct 模式隐藏并说明原因；条目与视图状态 MUST NOT 跨目标/跨项目串扰或落盘。网络
面板 MUST NOT 提供重放、修改或导出请求的能力。

#### Scenario: 代理页面请求出现在网络面板

- **WHEN** 用户在 proxy 模式的预览页面中触发 HTTP 请求与 WebSocket 连接
- **THEN** Network 视图显示对应的请求摘要与 WebSocket 生命周期条目，并保持总量上限

#### Scenario: 敏感头脱敏

- **WHEN** 被预览页面发送携带 `Authorization` 或 `Cookie` 的请求，或响应包含 `Set-Cookie`
- **THEN** 网络记录与接口响应中不出现这些头的原始值

#### Scenario: 控制台过滤

- **WHEN** 页面输出 info、warning 与 error 日志，用户选择只看 error 或输入搜索词
- **THEN** Console 视图只显示匹配条目，条目总数仍受既有上限约束

#### Scenario: direct 模式不可用

- **WHEN** Web 标签以 direct 模式加载页面
- **THEN** 界面不提供网络面板与注入式 console 抽屉，并说明这些能力仅在 proxy 模式可用

### Requirement: 只读、安全与资源边界

所有新增能力 MUST 保持“看结果”边界：只能读取允许项目根内已有文件、已有报告、已有任务输出与
本地静态内容，MUST NOT 自动运行测试、构建、启动 dev server 或写回被查看文件。所有新接口 MUST
校验路径落在允许根内并拒绝越界与符号链接逃逸；读取 MUST 受大小、条目数与时间上限约束。静态
服务 MUST 仅绑定回环或与主服务相同的 host；网络记录 MUST 仅驻留内存并脱敏敏感值。新增外部
依赖 MUST 经评审确认许可证与体积，并 MUST NOT 引入 JS 引擎或浏览器引擎。

#### Scenario: 不自动执行

- **WHEN** 用户打开报告、数据文件、日志或静态站点预览
- **THEN** 服务端不会运行测试、构建或任务命令，也不会修改所选文件

#### Scenario: 路径越界统一拒绝

- **WHEN** 任何新接口收到指向允许项目根之外的路径或符号链接逃逸参数
- **THEN** 请求被拒绝并返回错误，不泄漏根外内容

#### Scenario: 超限资源截断

- **WHEN** 报告、数据文件、日志或网络请求超过配置的大小/条目/时间上限
- **THEN** 响应被截断并带有可展示的截断标记，服务保持可用且不无限占用内存
