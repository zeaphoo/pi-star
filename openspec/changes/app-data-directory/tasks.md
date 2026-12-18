# Tasks

## 0. 范围确认

- [x] 0.1 评审本变更：确认 pi-star 自有数据迁出 `agent_dir`、工作区状态上服务端、桌面壳目录
      保持独立；确认 `trust.json` 与 pi 协议文件继续留在 `agent_dir`；验证：评审结论记录在
      `design.md` 或变更说明中
- [x] 0.2 确认"最近打开会话"与侧边栏折叠是否纳入服务端工作区状态；验证：结论写入 `design.md`，
      未纳入的继续留在 `localStorage` 并在 spec 中列明

## 1. 独立数据目录与配置

- [x] 1.1 在 `crates/pi-star-core/src/config.rs` 为 `Config` 增加 `data_dir` 与
      `resolve_data_dir(option)` / 平台默认实现（Linux XDG、macOS Application Support、Windows
      LOCALAPPDATA），补充 `data_state_dir()`、`workspaces_dir()`、`cache_dir()`、`locks_dir()`；
      验证：单测覆盖 `--data-dir` > `PI_STAR_DATA_DIR` > 平台默认、空值回落、与 `PI_CODING_AGENT_DIR`
      无关（用只读/临时 agent_dir 启动不写新文件）
- [x] 1.2 在 `crates/pi-star/src/main.rs` 增加 `--data-dir` 参数并传给 `AppState::new`；更新
      所有 `Config::new` 调用与测试辅助，使测试同时准备独立临时 `data_dir`；验证：
      `cargo test -p pi-star-core -p pi-star` 通过
- [x] 1.3 `crates/pi-star/src/state.rs` 的 `UiStateStore` 改用
      `data_dir/state/session-state.json`；`crates/pi-star-core/src/session_index.rs` 改用
      `data_dir/cache/session-index.json`；验证：集成测试断言两文件出现在 `data_dir` 而
      `agent_dir` 中不存在 `pi-star-*` 文件

## 2. 旧文件迁移

- [x] 2.1 实现启动迁移：`agent_dir/pi-star-session-state.json` → `data_dir/state/session-state.json`，
      新文件不存在才迁移，成功后删旧文件；失败保留旧文件、记录警告并回退读取；验证：单测覆盖
      正常迁移、新文件已存在不覆盖、写入失败保留旧文件三种分支
- [x] 2.2 确认 `agent_dir/pi-star-session-index.json` 被忽略并删除，缓存从新路径重建；验证：
      放一个旧索引文件启动后 `agent_dir` 不再出现该文件且会话列表正确
- [x] 2.3 更新目录权限：创建 `state/`、`locks/` 时设 `0700`，写入状态文件 `0600`；验证：Unix
      下断言目录和文件 mode

## 3. 工作区存储服务端

- [x] 3.1 新增工作区状态模块（建议 `crates/pi-star-core/src/workspace_state.rs`）：每项目文件
      读写、哈希文件名、`projectKey` 校验、未知字段保留、section 白名单与各 section 结构/上限
      校验；验证：单测覆盖哈希路径、projectKey 不匹配视为损坏、非法 section/超限被拒、未知
      字段保留
- [x] 3.2 实现 section 级原子写与 revision：进程内互斥、可选锁文件、`baseRevision` 冲突返回
      409 与当前状态、`createOnly` 语义、临时文件 + fsync + rename；验证：并发测试覆盖过期
      revision、不同 section 并行成功、两台客户端 createOnly 只有一台成功
- [x] 3.3 实现 LRU 清理（项目数/总字节上限）与损坏文件隔离；验证：单测覆盖超限淘汰最旧、项目
      目录不存在不删除、损坏文件不影响其他项目
- [x] 3.4 新增路由 `GET /api/workspace-state` 与 `PUT /api/workspace-state` 并注册到 app router，
      统一 no-store 与错误码；验证：路由集成测试覆盖读取、写入、409、4xx、路径/键校验

## 4. 客户端接入与迁移

- [x] 4.1 新增客户端 API 封装与缓存层：启动先渲染 `localStorage` 缓存再拉服务端覆盖；按
      section 提交并处理 409（以服务端对应 section 为准）；高频变更 debounce 并在 pagehide 用
      keepalive 提交；验证：单测覆盖缓存覆盖、409 重载、debounce 合并
- [x] 4.2 把终端工作区从 `terminal-workspace.ts` 的 localStorage 读写切到服务端状态，保留
      `localStorage` 仅作首屏缓存；Linux `cwd` 事件写回 pane 并走 debounce 持久化；验证：单测 +
      修改 `cd` 后刷新/换浏览器恢复目录与分屏
- [x] 4.3 把代码、Git、预览、dock、最近任务状态接入服务端 section；设备偏好（主题/字体/语言/
      终端外观/面板宽度/diff 选项/移动端设置）继续检测为留在 `localStorage`；验证：单测 + 换
      浏览器恢复工作台、设备偏好仍本地生效
- [x] 4.4 实现旧 `localStorage` 工作区首迁：服务端无记录时拼装 `createOnly` 请求，成功后清理旧
      key；验证：单端升级迁移、两端并发只接受一份、失败时保留本地缓存可继续使用
- [x] 4.5 处理服务重启后的 stale `terminalId`：保留布局与 `cwd`，将失效 pane 标为可重开，用户
      重开时按保存目录创建新 shell 并写回新 id；验证：重启服务后加载项目看到失效提示且其余
      pane 不受影响，点击重开恢复终端

## 5. 桌面壳与文档

- [x] 5.1 确认桌面壳 `app/src/config.rs` 仍使用 Tauri `app_data_dir()` 保存 `desktop.toml` 与
      日志，且启动子进程不传 `--data-dir`（不传 `net.quadhub.pi-star`）；验证：桌面与命令行分别
      启动后 `net.quadhub.pi-star` 只含桌面前缀文件，pi-star 状态在独立 `data_dir`
- [x] 5.2 更新 `docs/development.md`、`docs/development.zh-CN.md`：数据目录解析、布局、迁移，
      修正旧的 `pi-web-session-state.json` 路径描述；更新 `docs/agents/terminal.md`：终端工作区
      状态从 localStorage 改到 `<data_dir>/state/workspaces/`，并说明服务重启后的失效 pane 行为
- [x] 5.3 更新 `CHANGELOG.md` 的 `Unreleased`（英文在前、中文在后）记录本次用户可见变化；验证：
      按 `AGENTS.md` 的 changelog 规则检查 Bilingual 条目

## 6. 集成验收

- [x] 6.1 以只读/临时 `PI_CODING_AGENT_DIR` 启动 pi-star，验证 pi 目录不产生任何 `pi-star-*` 文件，
      `data_dir` 生成 `state/`、`cache/`、`locks/` 且权限正确
- [x] 6.2 在旧版本数据上升级：验证 `pi-star-session-state.json` 迁移后项目排序/别名/置顶保留、
      旧文件删除、旧索引重建；再验证 `localStorage` 工作区只迁移一次
- [x] 6.3 运行 `cargo fmt --check`、`cargo clippy`、`cargo test` 及 `cd ui && npm run typecheck && npm test`，
      并在 `openspec validate app-data-directory --strict` 通过
