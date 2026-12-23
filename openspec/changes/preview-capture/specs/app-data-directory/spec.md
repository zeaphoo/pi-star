# Spec Delta

## MODIFIED Requirements

### Requirement: 数据目录布局与权限

`data_dir` MUST 使用如下布局：

```text
<data_dir>/
├── state/
│   ├── session-state.json
│   └── workspaces/<sha256(projectKey)[:16]>.json
├── cache/
│   └── session-index.json
├── tmp/
│   └── preview-captures/*.png
└── locks/
```

`state/`、`locks/` 与 `tmp/` 目录权限 MUST 为 `0700`（Unix），其中的状态文件与临时截图文件
MUST 为 `0600`；写入 MUST 使用临时文件 + `fsync` + `rename` 的原子方式。`cache/` 下文件 MUST
可随时删除并可从会话文件重建；`tmp/` 下文件 MUST 可随时整体删除并可由后续操作按需重建，
pi-star MUST NOT 把临时截图当作唯一事实来源、会话状态或索引来源，也不得把截图写入 `agent_dir`。
`data_dir` 中 MUST NOT 存放 API key、OAuth token 等凭据（继续由 `agent_dir/auth.json`、
`models-store.json` 管理）。

#### Scenario: 全新数据目录首次启动

- **WHEN** 以空的 `data_dir` 启动 pi-star
- **THEN** 自动创建 `state/`、`state/workspaces/`、`cache/`、`locks/`（按需或启动时），权限符合
      上述要求，且 `agent_dir` 不新增 pi-star 文件

#### Scenario: 删除缓存后恢复

- **WHEN** 删除 `<data_dir>/cache/session-index.json` 后重启
- **THEN** 会话列表仍正确，索引被重新生成

#### Scenario: 临时截图目录按需创建

- **WHEN** 用户首次在桌面端保存预览截图为临时文件
- **THEN** pi-star 按需创建 `<data_dir>/tmp/preview-captures/`，以 `0700` 目录与 `0600` 文件
      权限原子写入，路径不越出 `data_dir`

#### Scenario: 删除临时截图目录

- **WHEN** 用户删除 `<data_dir>/tmp/preview-captures/` 后重启或再次保存截图
- **THEN** 服务正常运行，后续保存按需重建目录，删除临时文件不影响会话、缓存或其他数据
