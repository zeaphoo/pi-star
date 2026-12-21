# app-data-directory Specification

## Purpose
定义 pi-star 独立数据目录的解析顺序、与 pi agent 目录和桌面壳数据目录的职责边界、文件布局、
权限、旧文件迁移，以及与 pi CLI 共享文件（尤其是 `trust.json`）的保留规则。

## Requirements

### Requirement: pi-star 独立数据目录的解析

pi-star SHALL 拥有与 `agent_dir` 解耦的独立数据目录 `data_dir`，解析顺序 MUST 为：
`--data-dir <path>` → `PI_STAR_DATA_DIR` 环境变量 → 平台默认目录。平台默认目录 MUST 为：

- Linux：`$XDG_DATA_HOME/pi-star`，`XDG_DATA_HOME` 未设置或为空时回落 `~/.local/share/pi-star`；
- macOS：`~/Library/Application Support/pi-star`；
- Windows：`%LOCALAPPDATA%\pi-star`。

解析 MUST NOT 依赖 `PI_CODING_AGENT_DIR` 或 `agent_dir`；当 `agent_dir` 指向只读、临时或另一份
pi 配置目录时，pi-star MUST 仍能正常读写自己的 `data_dir`。`--data-dir` 与
`PI_STAR_DATA_DIR` 为空字符串时 MUST 按未设置处理。

#### Scenario: 独立于 pi 配置目录

- **WHEN** 用户把 `PI_CODING_AGENT_DIR` 指向一个只读目录并启动 pi-star
- **THEN** pi-star 只在 `data_dir` 下创建/更新自有状态，pi 目录不出现新的 pi-star 文件

#### Scenario: 命令行覆盖优先

- **WHEN** 同时设置 `PI_STAR_DATA_DIR` 并传入 `--data-dir /tmp/ps-data`
- **THEN** pi-star 使用 `/tmp/ps-data` 作为唯一数据目录

#### Scenario: 平台默认目录

- **WHEN** 未传入 `--data-dir` 且未设置 `PI_STAR_DATA_DIR`
- **THEN** 解析结果与当前平台的 XDG / Application Support / LOCALAPPDATA 规则一致

### Requirement: 目录职责划分

pi-star 自有数据 MUST 只写入 `data_dir`；`agent_dir` MUST 只保留与 pi CLI 共享协议的文件
（`settings.json`、`models.json`、`models-store.json`、`auth.json`、`trust.json`、
`agents/settings.json`、`sessions/`、`skills/`、`mcp.json` 等）。桌面壳的 Tauri `app_data_dir`
（`net.quadhub.pi-star`）MUST 只保存桌面壳自己的 `desktop.toml` 与壳日志。桌面壳启动的
`pi-star` 子进程 MUST 使用 pi-star 自己的 `data_dir`，MUST NOT 把 `net.quadhub.pi-star` 目录
作为 `--data-dir` 传入；独立启动与桌面启动 MUST 默认读写同一个 `data_dir`。

#### Scenario: 自有状态不写入 pi 目录

- **WHEN** pi-star 在运行中更新会话 UI 状态、工作区布局或索引缓存
- **THEN** 这些写入只发生在 `data_dir` 下，`agent_dir` 不新增任何 `pi-star-*` 文件

#### Scenario: 桌面与独立启动共用服务端数据目录

- **WHEN** 用户先通过桌面应用运行 pi-star，随后关闭桌面再在终端直接启动 pi-star
- **THEN** 两次启动读写同一份 `data_dir` 状态与工作区文件，桌面壳只在 `net.quadhub.pi-star`
      中写 `desktop.toml` 与壳日志

### Requirement: 信任决定继续与 pi CLI 共享

`trust.json` MUST 继续留在 `agent_dir`，并保持与 pi CLI 相同的 `{path: boolean}` 格式、路径
规范化、父目录继承规则与 `proper-lockfile` 兼容锁；pi-star MUST NOT 把它迁入 `data_dir`。

#### Scenario: 信任决定与 pi CLI 共享

- **WHEN** 在 pi-star 中信任某项目并在 pi CLI 中打开同一项目
- **THEN** 两边读取同一个 `agent_dir/trust.json` 并得到同一信任决定

### Requirement: 数据目录布局与权限

`data_dir` MUST 使用如下布局：

```text
<data_dir>/
├── state/
│   ├── session-state.json
│   └── workspaces/<sha256(projectKey)[:16]>.json
├── cache/
│   └── session-index.json
└── locks/
```

`state/` 与 `locks/` 目录权限 MUST 为 `0700`（Unix），其中的状态文件 MUST 为 `0600`；写入 MUST
使用临时文件 + `fsync` + `rename` 的原子方式。`cache/` 下文件 MUST 可随时删除并可从会话文件
重建，pi-star MUST NOT 把缓存当作唯一事实来源。`data_dir` 中 MUST NOT 存放 API key、OAuth
token 等凭据（继续由 `agent_dir/auth.json`、`models-store.json` 管理）。

#### Scenario: 全新数据目录首次启动

- **WHEN** 以空的 `data_dir` 启动 pi-star
- **THEN** 自动创建 `state/`、`state/workspaces/`、`cache/`、`locks/`（按需或启动时），权限符合
      上述要求，且 `agent_dir` 不新增 pi-star 文件

#### Scenario: 删除缓存后恢复

- **WHEN** 删除 `<data_dir>/cache/session-index.json` 后重启
- **THEN** 会话列表仍正确，索引被重新生成

### Requirement: 旧文件迁移

启动时若 `<data_dir>/state/session-state.json` 不存在而 `<agent_dir>/pi-star-session-state.json`
存在，pi-star MUST 把旧文件内容原子复制到新路径并校验可读，随后 MUST 删除旧文件；新路径已存在时
MUST 以新路径为准并忽略旧文件。`<agent_dir>/pi-star-session-index.json` MUST NOT 迁移，直接
丢弃并由新路径重建。迁移失败 MUST 保留旧文件并在日志中报告，且不影响服务启动。

#### Scenario: 一次性搬迁会话 UI 状态

- **WHEN** 升级后首次启动，`agent_dir` 中存在旧 `pi-star-session-state.json`，`data_dir` 为空
- **THEN** 新 `state/session-state.json` 内容与旧文件等价，旧文件被删除，pin/archive/项目排序与
      别名保持生效

#### Scenario: 新路径已存在不覆盖

- **WHEN** `state/session-state.json` 与旧文件同时存在
- **THEN** pi-star 使用新文件，不覆盖它，也不因旧文件改变行为

#### Scenario: 迁移失败可回退

- **WHEN** 写入新路径失败（如磁盘只读或空间不足）
- **THEN** 旧文件仍保留，服务记录错误并继续运行，pi-star 仍能从旧路径读取状态或使用默认状态
