# Tasks

## 0. 范围确认

- [ ] 0.1 评审本变更范围：确认 `report` / `dataset` / 静态站点 / `log` / 端口发现 / 网络面板
      进入实现；确认 `.http` 控制台与 Postgres 继续暂缓并另开变更；验证：评审结论记录在
      `design.md` 或变更说明中
- [ ] 0.2 评审 XLSX 只读解析依赖（如 `calamine`）是否引入；验证：明确结论写入 `design.md`，
      未批准时 `dataset` 先只支持 CSV / TSV / JSONL

## 1. 标签模型与通用 UI

- [ ] 1.1 扩展 `ui/src/lib/preview-workspace.ts`：在保持 `web` / `sqlite` 不变的前提下加入
      `dataset`、`log` 标签状态与 `report` 标签的完整读写，补充 `sanitizePreviewWorkspace()` 的
      兼容分支与上限；验证：旧状态（含 `data`→`sqlite` 迁移）仍能读取，新 kind 往返序列化单测，
      未知 kind 被拒绝
- [ ] 1.2 扩展 `PreviewTabStrip` 的 `+` 菜单、空状态与图标，加入报告 / 数据文件 / 日志 / 静态站点
      入口；所有新文案进入五套 locale；验证：`tsc`、i18n 类型检查、菜单定位与键盘单测通过
- [ ] 1.3 在 `PreviewWorkspace` 中挂载新标签主体，保持“切换只隐藏不卸载”和每项目独立工作区；
      验证：`PreviewWorkspace` 单测 + 切换 tab 不丢状态

## 2. 测试报告标签（report）

- [ ] 2.1 服务端实现报告发现：扫描允许根内的 JUnit XML / TAP / Vitest-JSON，限制深度、文件大小
      与数量；验证：发现接口单测覆盖忽略依赖/构建目录、越界路径被拒
- [ ] 2.2 实现 JUnit / TAP / Vitest-JSON 解析并归一化为统一结果模型（suite / name / status /
      durationMs / file / line / message / stdout），失败/截断不崩溃；验证：三种格式样例单测 +
      畸形文件错误用例
- [ ] 2.3 实现 `ReportPreviewTabView`：汇总、失败优先树、`file:line` 打开 Code 视图，
      与同一报告上一次结果对比并标出新增失败；验证：组件单测 + 跳转 e2e
- [ ] 2.4 确认只读边界：报告接口不运行测试、不写文件；验证：路由测试断言仅读取允许根内文件

## 3. 数据文件标签（dataset）

- [ ] 3.1 服务端实现 CSV / TSV / JSONL 读取：流式解析、表头推断、类型推断、行/列/单元格/字节/
      超时上限，路径必须在允许项目根内；验证：单测覆盖大文件分页、截断标记、路径穿越拒绝
- [ ] 3.2 （若 0.2 批准）实现 XLSX 只读解析：单文件多 sheet、同套资源上限与只读约束；
      验证：样例工作簿单测 + 损坏文件错误用例
- [ ] 3.3 实现 `DatasetPreviewTabView`：复用 `SqliteResultGrid` 的分页/排序/筛选/复制/导出，
      列类型与 `NULL`/空值显示清晰，状态按项目保存；验证：组件单测 + 打开 CSV 并导出 e2e
- [ ] 3.4 确认只读边界：不提供单元格编辑与写回；验证：路由与 UI 均无写入入口

## 4. 静态站点 Live 预览

- [ ] 4.1 服务端实现静态目标：注册允许根内的 HTML 文件或静态目录，启动绑定回环地址的临时端口
      静态服务，仅接受 GET/HEAD，MIME 白名单，目录默认 `index.html`，拒绝越界与符号链接逃逸；
      验证：注册/读取单测覆盖 `dist/`、单 HTML、`..` 与符号链接越界
- [ ] 4.2 实现文件变化监听与自动刷新：改动后只注入/通知预览页刷新，防抖并忽略依赖与构建缓存；
      验证：修改 CSS/HTML 后页面自动重载 e2e，未改动时不反复刷新
- [ ] 4.3 将静态目标接入现有 web tab 与目标注册表生命周期（上限、关闭行为、port 排除 pi-star
      自身端口），`+` 菜单提供“静态站点”入口；验证：在预览中看到 `dist/index.html` 并通过
      现有设备尺寸切换

## 5. 日志标签（log）

- [ ] 5.1 服务端提供只读日志源：允许根内的日志文件（按路径/发现列表）与现有 task 运行输出环，
      支持游标增量读取、行/字节上限与截断标记；验证：接口单测覆盖增量、超大文件、越界路径
- [ ] 5.2 实现 `LogPreviewTabView`：搜索、级别过滤、跟随尾部、暂停跟随、URL 与 `file:line`
      可点击；隐藏时不抢焦点，内存条目有上限；验证：组件单测 + 跟随任务输出 e2e
- [ ] 5.3 确认不修改文件、不停止或重启任务；验证：路由无写操作，任务控制器不受日志请求影响

## 6. 进程到监听端口发现（M4）

- [ ] 6.1 抽象 `ListeningPorts` trait 并实现平台适配（Linux `/proc`、macOS `lsof`、Windows
      `GetExtendedTcpTable`）；验证：各平台解析单测或可注入 fixture 测试，失败返回空结果
- [ ] 6.2 从 task 运行 pid / PTY pid 的后代进程收集监听端口，合并进现有候选发现并去重，
      排除 pi-star 自身端口与非本任务进程的无关服务；验证：输出无 URL 的 `0.0.0.0` 服务
      仍被发现，无关监听端口不出现
- [ ] 6.3 权限或平台能力缺失时静默降级为现有文本 URL 规则，不阻塞预览工作区；验证：模拟
      读取失败时既有发现单测仍全部通过

## 7. 网络面板与控制台增强

- [ ] 7.1 代理按目标记录内存网络环：方法、路径、状态、耗时、请求/响应字节数、WebSocket
      打开/关闭/错误；不记录请求/响应体，`Cookie` / `Authorization` / `Set-Cookie` 等敏感头
      只记名称或脱敏值，环大小与条目字段有上限；验证：单测覆盖记录、截断、脱敏与目标隔离
- [ ] 7.2 提供只读网络记录查询接口（支持游标/增量），不提供重放或修改请求能力；验证：路由
      单测 + 安全断言响应不含敏感值
- [ ] 7.3 扩展控制台抽屉：Console / Network 两个视图、级别过滤、搜索、清空与条目计数，
      仅 proxy 模式提供；direct 模式隐藏并说明原因；验证：组件单测 + proxy 页面请求出现在
      Network 列表 e2e

## 8. 文档、验收与收尾

- [ ] 8.1 更新 `docs/agents/preview.md`（含 `Files:` 列表）与 `AGENTS.md` 若有新 topic note，
      更新 `CHANGELOG.md` 的 `Unreleased` 段落（英文在前、中文在后）；验证：
      `ui/src/app/agent-docs.test.mjs` 与相关检查通过
- [ ] 8.2 补齐安全与回归测试：越界路径、无需任何自动执行、上限与超时、旧 localStorage 状态
      兼容；验证：`cargo test`、前端单测、`tsc --noEmit`、`npm run build` 通过
- [ ] 8.3 e2e 验收：测试报告失败跳转、CSV 打开与导出、静态站点热刷新、日志跟随、无 URL 的
      端口发现、proxy 网络面板；验证：`npm run test:e2e` 全绿
- [ ] 8.4 手工验收矩阵：桌面壳（Linux / macOS / Windows）与浏览器页面各执行一次新增标签流程；
      验证：无端口冲突、无越界读取、无焦点/布局回归

## Workflow follow-up

- 实现完成并全部验证后运行 `openspec archive preview-expansion`，把 `preview-workspace` 能力写入
  主 specs。
- 若后续解除 `.http` 控制台与 Postgres 的暂缓决定，另开变更，直接恢复
  `openspec/changes/app-preview/design.md` 第 3 / 第 4 节设计，不要在本变更上继续扩张。
