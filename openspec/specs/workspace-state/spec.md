# workspace-state Specification

## Purpose
定义按项目持久化的工作区状态：文件格式与 section 划分、读写 API 与并发控制、终端布局与实时
目录语义、服务端校验与清理，以及客户端缓存和旧 `localStorage` 数据迁移。

## Requirements

### Requirement: 每项目工作区文件命名与键

每个项目 MUST 在 `<data_dir>/state/workspaces/` 下拥有一个独立 JSON 文件，文件名 MUST 为
`sha256(projectKey)` 前 16 字节 hex 加 `.json`。文件内 MUST 保存 `version`、`projectKey`、
`updatedAt` 与 `sections`。项目键 MUST 使用服务端返回的 `projectKey`，客户端 MUST NOT 自行
拼接项目身份；`projectKey` MUST 与 `crates/pi-star-core/src/project.rs` 的 `project_key()`
结果一致。

#### Scenario: 文件名与 projectKey 对应

- **WHEN** 服务端为 `/home/me/repo` 保存工作区状态
- **THEN** 文件名为该 `projectKey` 的 sha256 前 16 字节 hex 加 `.json`，且文件内 `projectKey`
      与请求键完全一致

### Requirement: section 划分与持久化内容

工作区文件 MUST 包含 `terminal`、`code`、`git`、`preview`、`dock`、`recentTasks` 六个 section；
每个 section MUST 独立维护 `revision` 与 `state`。持久化内容 MUST 只包含布局、`terminalId`、
`cwd`、标签/选择状态、任务元数据与最近任务列表，MUST NOT 包含终端输出、scrollback 或进程控制
状态。

#### Scenario: 不同 section 独立更新

- **WHEN** 客户端只更新 `terminal` 中一个 pane 的 `cwd`
- **THEN** 服务端只递增 `terminal.revision` 并保留 `code`/`git`/`preview`/`dock`/`recentTasks`
      的内容与 revision 不变

#### Scenario: 项目隔离

- **WHEN** 两个项目各自保存终端与代码标签状态
- **THEN** 两个项目落在不同文件，切换项目只读取/恢复对应文件，互不影响

#### Scenario: 不持久化进程输出

- **WHEN** 终端产生输出并在布局保存后重启 pi-star
- **THEN** 恢复的是 pane 的 `terminalId`、`cwd`、分屏结构与任务元数据，不包含上次的终端输出

### Requirement: 工作区状态 API 与条件写入

服务端 MUST 提供 `GET /api/workspace-state?projectKey=<key>` 返回该项目的 section 状态与各
section revision（无记录时返回 404 或空状态，实现须固定一种）。服务端 MUST 提供
`PUT /api/workspace-state`，接受 `{ projectKey, section, baseRevision, state }`；仅当
`baseRevision` 与该 section 当前 revision 相等时写入并递增 revision，否则 MUST 返回 `409`
与服务端当前该 section 状态。

#### Scenario: 成功读取项目状态

- **WHEN** 客户端请求 `GET /api/workspace-state?projectKey=<已保存键>`
- **THEN** 返回该项目各 section 的状态与 revision，客户端可据此显示工作区

#### Scenario: 项目不存在

- **WHEN** 客户端请求一个从未保存过工作区的项目键
- **THEN** 返回固定约定的 404 或空状态，不创建文件

### Requirement: 工作区写入校验、原子性与节流

服务端 MUST 在写入时校验 `projectKey` 与哈希文件匹配、section 在白名单内、`state` 结构与
资源上限（tab ≤ 6、pane ≤ 4、字符串长度、单文件大小上限）；非法输入 MUST 返回 4xx 且不改变
文件。写入 MUST 在进程内互斥，并在多实例可能时通过 `<data_dir>/locks/` 串行化，采用临时文件 +
`fsync` + `rename` 原子落盘。客户端 MUST 对高频变更（终端 `cwd`、分屏拖拽等）做 300–1000ms
debounce，并在页面关闭时尽力提交最后一次变更。

#### Scenario: 正常条件写入

- **WHEN** 客户端带当前 `terminal.revision` 提交新的终端布局
- **THEN** 服务端原子写入文件，返回新 revision，随后读取得到新布局

#### Scenario: 过期 revision 冲突

- **WHEN** 两个客户端都基于 `terminal.revision = 12` 提交修改，第一个已成功
- **THEN** 第二个请求得到 `409` 和服务端当前 `terminal` 状态，文件保留第一个写入的结果

#### Scenario: 不同 section 互不冲突

- **WHEN** 客户端 A 更新 `terminal`、客户端 B 并发更新 `git`，两者都基于各自的 revision
- **THEN** 两个写入都成功，互不返回 409，两个 section 都保留更新

#### Scenario: 服务端拒绝越界状态

- **WHEN** 客户端提交超过 pane 上限或包含非法 section 的请求
- **THEN** 服务端返回 4xx，原文件内容不变

### Requirement: 终端工作区的目录与失效恢复

终端 section MUST 按现有布局模型保存：每个项目一个工作区，含 tabs（每 tab 为分屏树，叶子为
pane，pane 保存 `terminalId`、`cwd`、可选 `task` 与 `restored` 标记）。Linux 上 shell 的
`cwd` 变化 MUST 经现有 `cwd` 事件更新对应 pane 并持久化；其他平台保持创建时的 `cwd`。服务端
重启后旧 `terminalId` 不再存活时，恢复 MUST 保留分屏布局与 `cwd`，并按保存的 `cwd` 重建该
pane 的 shell、写回新的 `terminalId`；MUST NOT 因重建 shell 丢弃其余 pane 或改写分屏结构。
`cwd` 更新必须遵守 debounce，避免每次目录变化都重写整个项目文件。

#### Scenario: 终端 cd 后保存目录

- **WHEN** 用户在 Linux 的终端中 `cd /tmp` 且该 pane 所在项目状态已加载
- **THEN** 该 pane 的 `cwd` 更新为 `/tmp` 并持久化到 `terminal` section，其他 pane 的 `cwd`
      保持不变

#### Scenario: 服务重启后恢复布局

- **WHEN** pi-star 重启后浏览器加载一个含三个 pane 的项目工作区
- **THEN** 分屏结构、各 pane 的 `cwd` 与任务标签仍在，旧 `terminalId` 对应的 pane 按保存目录
      重建 shell 并写回新 id，布局不被丢弃

### Requirement: 清理与容量

工作区存储 MUST 按 `updatedAt` 执行 LRU 清理，项目数或总字节数超过上限时优先淘汰最久未更新的
项目文件；清理 MUST NOT 仅因项目目录当前不存在而删除记录（移动硬盘、网络盘可能暂时不可用）。
损坏的项目文件 MUST 被隔离/忽略并记录警告，MUST NOT 导致其他项目无法读取或服务启动失败。

#### Scenario: 超出项目数上限

- **WHEN** 已保存项目数超过上限并写入一个新项目
- **THEN** 最久未更新的项目文件被删除，其余项目仍可正常读取

#### Scenario: 单个文件损坏

- **WHEN** 一个项目的工作区文件包含非法 JSON
- **THEN** 读取该项目返回空/默认状态并记录警告，其他项目不受影响

### Requirement: 客户端职责与 localStorage 范围

工作区状态 MUST 以服务端为唯一权威；`localStorage` 只允许保存设备/浏览器偏好（主题、字体、
语言、终端外观、面板宽度、diff 选项、移动端设置、侧边栏展开/折叠、最近打开会话等）以及
工作区的首屏缓存。终端、代码、Git、
预览、dock 与最近任务的服务端状态 MUST 在加载时覆盖本地缓存；服务端不可用时 MAY 先渲染缓存。
写入 MUST 先更新界面与缓存，再提交服务端；收到 `409` 时 MUST 以服务端对应 section 为准重新
加载或重放本次修改。

#### Scenario: 换浏览器恢复工作台

- **WHEN** 用户在另一个浏览器打开同一项目
- **THEN** 终端分屏与目录、代码/Git/预览标签、dock 布局与最近任务从服务端恢复，不依赖原浏览器
      的 `localStorage`

#### Scenario: 本地缓存过期

- **WHEN** 浏览器缓存中有旧终端布局而服务端有更新版本
- **THEN** 加载后显示服务端版本并用其覆盖本地缓存

### Requirement: 旧 localStorage 工作区迁移

首次加载某项目且服务端无该项目工作区记录时，客户端 MAY 把旧 `localStorage` 中的
`pi-star:terminal-workspaces:v1`、`pi-star:code-workspaces:v1`、`pi-star:git-workspaces:v1`、
`pi-star:preview-workspaces:v1`、`pi-star:dock:v1`、`pi-star:recent-project-tasks:v1` 状态以
`createOnly`（`baseRevision: 0`）迁移到服务端。服务端 MUST 只在项目记录不存在时接受该写入；
并发迁移 MUST 只有一个成功，其余返回 `409` 并采用服务端结果。迁移成功后客户端 MAY 清除对应旧
key；保留期间只能作为缓存读取。

#### Scenario: 单端首次升级

- **WHEN** 用户升级后首次打开一个原有 `localStorage` 工作区且服务端无该项目记录
- **THEN** 原有终端/代码/Git/预览/dock/最近任务状态被写入服务端项目文件，界面保持与升级前一致

#### Scenario: 两端同时迁移

- **WHEN** 两个浏览器同时首次打开同一项目并提交各自旧状态
- **THEN** 服务端接受先到的一份并返回 409 给后到者，后到者显示服务端状态，不产生混合或损坏文件
