# project-settings Specification

## Purpose
定义按项目保存的个性化设置及其迁移、API、颜色调色板与 UI 显示约束。

## Requirements

### Requirement: 项目设置文件与 API

服务端 MUST 在 `<data_dir>/state/project-settings.json` 保存项目设置，顶层为 `version`、`revision`、
`projects`；每个 `projectKey` MUST 至少支持 `appearance.name`（最多 80 字符）与 `appearance.color`
（`PROJECT_COLORS` 白名单内的语义 id 或 `null`），并保留未知字段。`GET /api/project-settings` MUST
返回完整文档；`PATCH /api/project-settings` MUST 接受 `{projectKey, patch}` 并原子合并 `appearance`
字段、递增 `revision`、返回该项目最新设置。非法颜色、未知字段、空 patch 或超限 MUST 返回 4xx 且
不改变文件；文件写入 MUST 使用原子写与锁，损坏文件 MUST 隔离且不影响其他项目默认读取。

#### Scenario: 修改项目颜色后读取

- **WHEN** 客户端 PATCH `{projectKey: "/repo", patch: {appearance: {color: "blue"}}}`
- **THEN** 响应返回新 revision 和带 `appearance.color = "blue"` 的项目设置，随后 GET 读到相同结果

#### Scenario: 只改颜色不清除名称

- **WHEN** 项目已有 `appearance.name = "Frontend"`，客户端只 PATCH color
- **THEN** 服务端保留名称并只改变颜色

#### Scenario: 非法颜色被拒绝

- **WHEN** 客户端 PATCH `appearance.color = "#ff0000"` 或未知 section
- **THEN** 服务端返回 400，既有设置文件保持不变

### Requirement: 旧项目名称迁移

服务启动时 MUST 把会话 UI 状态中的旧 `projectNames` 迁移到 `project-settings.json` 的
`appearance.name`，只在目标项目尚无名称时写入；随后 MUST 从会话状态移除 `projectNames`。
重复启动 MUST 幂等；写入项目设置失败时 MUST 保留旧名称不丢失。

#### Scenario: 升级后保留项目重命名

- **WHEN** 旧 `session-state.json` 含 `projectNames: {"/repo": "Legacy Name"}` 并启动新版本
- **THEN** 项目设置中 `/repo` 的显示名为 `Legacy Name`，会话状态不再含 `projectNames`

#### Scenario: 新设置优先

- **WHEN** 项目设置中已有名称而旧会话状态仍有同名 key
- **THEN** 迁移不覆盖现有名称

### Requirement: 项目颜色调色板

项目设置 MUST 接受 `blue`、`green`、`orange`、`purple`、`pink`、`teal`、`red`、`gray` 八个语义
颜色 id 及默认（`null`）；颜色 MUST 通过每套主题的 `--project-*` token 着色，MUST NOT 存储 hex，
且每个颜色在所有主题的主要表面 MUST 达到 WCAG AA 文本对比度。项目色 MUST NOT 复用状态色
`--danger` / `--warning` / `--success`。

#### Scenario: 各主题可读

- **WHEN** 项目使用任一合法颜色 id
- **THEN** 该主题的 `--bg`、`--bg-panel`、`--tool-bg`、`--assistant-bg` 上文本对比度均不低于 4.5:1

#### Scenario: 默认色不着色

- **WHEN** 项目没有设置颜色或清除颜色
- **THEN** 项目名称使用主题默认文本色，不附带 `data-project-color`

### Requirement: 项目名称着色与设置入口

项目名称在侧边栏项目分组标题、归档分组、按日期列表项目标签、项目上下文栏、项目选择器触发按钮和
会话搜索结果中 MUST 使用项目颜色；项目菜单 MUST 提供快捷调色板与“项目设置”入口，项目设置弹层
MUST 支持编辑显示名称与颜色。客户端 MUST 以 localStorage 缓存首屏状态、向服务端 PATCH 并在失败时
回滚；窗口重新聚焦时 MUST 重新读取服务端设置。

#### Scenario: 侧栏分组名称着色

- **WHEN** 项目 `/repo` 的颜色为 `blue`
- **THEN** 其侧栏分组名称带 `data-project-color="blue"` 并使用该主题的蓝色 token

#### Scenario: 从菜单快速选色

- **WHEN** 用户在项目菜单打开颜色并点击绿色色块
- **THEN** 侧栏立即显示新的项目色并发送 PATCH；失败时恢复原色并提示

#### Scenario: 项目设置弹层改名

- **WHEN** 用户在项目设置弹层输入新名称并保存
- **THEN** 弹层通过 PATCH 保存名称，侧栏分组与项目上下文栏更新显示
