# Tasks

## 实施顺序

按可合并的垂直切片推进，不要求严格按编号顺序：

- **M1 运行时与适配层**（1、2）：内置 fodelta、版本/哈希校验、命令白名单、capped runner。
  完成后可以用 `FODELTA_BIN` 在临时目录跑通 init/commit/diff。
- **M2 目录仓库、轮次与 API**（3、4、5）：`.fodelta` 管理、baseline/自动 commit、
  `afterEntryId` 映射、状态/diff/blob 接口、会话生命周期接入。
- **M3 对话内展示**（6、7）：回答下方 chips、artifacts `diffSource`、`.fodelta` 过滤。
- **M4 验证与发布**（8、9）：并发/性能/只读验证、文档、打包。

建议的第一个垂直切片：

```text
1.1-1.5  固定并校验 fodelta
2.1-2.5  适配层 + 白名单 + 超时/上限
3.1-3.5  init + baseline + 每轮 commit + 会话条目
4.1-4.5  列表/状态/diff API
6.1-6.4  TurnChangedFiles + artifacts diff
```

验收标准：同一会话跑两轮，回答下方分别出现两轮 chips；点击文件在 artifacts 看到该轮
patch；工作区文件哈希不变；`.fodelta/` 不出现在 pi-star 的 Changes/文件树。

依赖与并行：

- fodelta 0.3.2 三平台产物与 `SHA256SUMS` 已存在，打包任务无上游阻塞。
- 1（打包）与 2-4（核心）可并行；6（前端）在 4 的 JSON 形状确定后开始。
- 7（过滤）与 6 可并行；9（文档）随每个切片更新，不必留到最后。

## 1. 运行时分发

- [x] 1.1 `packaging/pi-runtime.json` 固定 fodelta 0.3.2 与各平台 SHA256；
      `scripts/prepare-pi-runtime.mjs` 下载/解压/校验 `fodelta`/`fodelta.exe` 到 `bin/`，
      支持 `PI_RUNTIME_FODELTA` 本地调试
- [x] 1.2 `prepare-pi-runtime.mjs` 的 `required` 与 fresh 检查加入 fodelta；版本不符或
      默认 `init` 不可用时 staging 失败
- [x] 1.3 三平台打包脚本的必需文件、resources、portable/安装包断言加入 fodelta；macOS
      嵌套签名列表包含它
- [x] 1.4 `TOOLS-NOTICE.txt`、`FODELTA-LICENSE` 记录 Apache-2.0、版本与来源
- [ ] 1.5 CI 在三平台运行 `fodelta --version` 与 `fodelta init --help` 探测，并断言打包产物
      含 fodelta

## 2. fodelta 进程适配（只读工作区）

- [x] 2.1 新增 `crates/pi-star-core/src/checkpoints/fodelta.rs`：二进制解析
      （`FODELTA_BIN` → `pi-runtime/bin` → `PATH`）、版本探测、固定
      `--color never --jobs 2`
- [x] 2.2 命令白名单枚举：只允许 `init/commit/diff/log/show/status`；不存在
      `restore`/`rollback` 分支，新增命令需显式改代码；`init` 使用默认 Git exclude 行为
- [x] 2.3 无 shell 的 capped runner：stdout/stderr 上限、超时杀进程、`-z` 尾部半条记录
      丢弃、退出码与 stderr 尾部 8 KiB 保留
- [x] 2.4 设置 `FODELTA_AUTHOR_NAME/EMAIL`，清理继承的 `FODELTA_*`；错误脱敏
- [ ] 2.5 单测：正常/超时/超字节/非零退出/二进制/`-z` 截断/版本过旧；断言命令白名单没有
      restore/rollback；工作区文件哈希前后一致
- [x] 2.6 增加一个静态断言/测试：全仓库 `checkpoints` 代码不出现 `restore`/`rollback` 调用

## 3. 目录级仓库与生命周期

- [x] 3.1 新增 per-cwd checkpoint manager：`<cwd>/.fodelta/`；默认 `init`（Git 工作区写
      `.git/info/exclude`）；写 `.fodelta/pi-star.json` 标记；per-cwd `tokio::sync::Mutex` 串行
- [x] 3.2 标记校验：缺标记/格式未知/非目录 → `foreign-repository`；祖先 `.fodelta/` →
      `ancestor-repository`；两种情况均不写
- [x] 3.3 baseline：无 HEAD 用 `commit --allow-empty`；有 HEAD 且干净则复用；有未提交变化则
      先 commit `pi-star: session start`；写入会话条目
- [x] 3.4 自动 commit：`AgentEnd`/`agent_settled` 入队；先 `diff HEAD --name-only -z`，
      无变化跳过；message `pi-star: <session-short> turn <N>`；中止也提交
- [x] 3.5 会话文件追加 `pi-star:checkpoints` 条目（baseline/turn、oid、parent、turn、
      afterEntryId、createdAt）；AgentEnd 入队时同步捕获最终 assistant entry id；启动/打开
      对账，补写 commit 成功但条目缺失的记录
- [x] 3.6 重置 helper：仅当 `.fodelta/pi-star.json` 存在时删除整个 `.fodelta/`，再 init +
      baseline；不触碰工作区；不自动删除会话共享仓库
- [ ] 3.7 会话删除只移除会话文件，不删除 `.fodelta/`；不自动裁剪历史
- [ ] 3.8 单测：首次默认 init、exclude 幂等、exclude 写入失败降级、复用、共享 cwd 两会话、
      无变化跳过、中断对账、外来/祖先仓库、标记被删、重置只动 `.fodelta`、工作区哈希不变

## 4. HTTP API（只读 + commit）

- [x] 4.1 新增 `crates/pi-star/src/routes/checkpoints.rs` 并挂载：
      `GET /api/sessions/{id}/checkpoints`、`/status`、`/diff`、`/blob`
- [x] 4.2 所有 handler 通过 session 文件解析 cwd，校验 `AllowedRoots`；不接收客户端 cwd/store；
      session 不存在 404，越权 403
- [x] 4.3 列表：`enabled/state/cwd/baseline/latest/turn/turns/truncated/error`，最近 500 条，
      倒序，只返回会话条目中的 oid/afterEntryId
- [x] 4.4 状态：`rev=worktree|baseline|<oid>`，映射 A/M/D/R/T，返回 `source=checkpoint`；
      行数/字节上限；非法 revision 400
- [x] 4.5 diff：复用 `GitFileDiffResponse`，支持 context 0–500、whitespace、2 MiB 截断、
      rename/type change；验证 `parseUnifiedPatch` 可解析
- [x] 4.6 blob：仅图片 MIME，before/after，24 MiB 上限，非图片 400；只走 `show`/工作区读取
- [x] 4.7 明确不实现 restore/discard 路由；README/API 文档不出现恢复承诺
- [ ] 4.8 集成测试：列表/状态/diff/blob、rename、二进制、超大 patch、路径穿越、非法 rev、
      外来仓库、工作区文件不被修改

## 5. 会话接入

- [x] 5.1 `new_session` 在创建会话文件后、发送首条 prompt 前调用 `ensure_baseline`；失败只
      记录状态，不阻断会话
- [x] 5.2 已有会话首次 prompt 前建立 baseline；`ensure_session` 不强制创建 `.fodelta/`
- [x] 5.3 RPC 和 Quick 两个后端的 `AgentEnd`/`agent_settled`/`prompt_done` 接入自动 commit；
      abort 路径同样入队
- [ ] 5.4 会话删除时只移除会话条目；应用启动时恢复 per-cwd manager 并对账
- [x] 5.5 checkpoint 失败通过独立状态接口报告，不进入 prompt/new_session 的阻塞返回

## 6. 前端：回答下方 chips 与 artifacts

- [x] 6.1 `TurnWrittenFiles` 扩展/重命名为 `TurnChangedFiles`：有 turn 数据时显示完整
      A/M/D/R/T 列表，没有时回退 written files；状态色、tooltip、文件多时折叠
- [x] 6.2 `ChatWindow`/`MessageView` 在 `agent_settled`/`prompt_done` 后拉
      `/checkpoints`，按最终 assistant 的 `entryId` 匹配 `afterEntryId`；历史轮次同样匹配；
      commit 未完成时先显示 written files，完成后替换
- [x] 6.3 新增 `onOpenTurnFile(filePath, { sessionId, oid, status })`；AppShell 打开 artifacts
      面板，tab id `turn:<oid>:<path>`，`Tab` 增加 `diffSource`
- [x] 6.4 `FileViewer` 增加 `diffSource`：diff 模式请求
      `/api/sessions/{id}/checkpoints/diff?rev=<oid>&path=...`，不再只请求 `/api/git/diff`；
      支持 deleted/rename/type change 和 2 MiB 截断
- [x] 6.5 图片 diff：`FileViewer` 的 checkpoint 模式请求 checkpoint blob 的 before/after，
      复用现有 `ImagePreview` 并排；非图片 400
- [x] 6.6 同一文件不同 turn 使用不同 tab/revision，不串 patch；tab 关闭/切换/滚动状态正常
- [x] 6.7 刷新与状态：agent 结束 500ms 后刷新 turn 映射；foreign/unsupported/error 只降级
      chips，不影响聊天；无变化不显示 chips
- [x] 6.8 不新增 Git `Turns` 标签、不修改 `GitTab`/`DiffTab`；无 restore/discard/rollback 入口
- [x] 6.9 五套 i18n（en/zh-CN/zh-TW/ko/ru）新增 key；`tsc` 全绿
- [ ] 6.10 前端测试：chips 完整列表/回退、entryId 映射、点击打开 artifacts、同文件多轮、
      deleted patch、图片、错误/截断、无 restore 文案

## 7. 隐藏 `.fodelta`

- [x] 7.1 `crates/pi-star-core/src/git.rs` 的 status/untracked 结果过滤 cwd 根 `.fodelta/`
      （作为 exclude 失败/非 Git 的兜底）
- [x] 7.2 `FileExplorer`、`@` 文件索引、搜索、Git Changes 过滤 `.fodelta/`
- [x] 7.3 单测/前端测试：默认 init 后 `git status` 干净；exclude 写入失败时 pi-star UI 仍不
      显示 `.fodelta/`；其他未跟踪文件正常显示；文件树和搜索不出现 `.fodelta/`
- [x] 7.4 不修改 `.gitignore`；允许默认 init 写 `.git/info/exclude`；确认 exclude 失败时
      git status 可能显示 `.fodelta/`，但 pi-star UI 过滤

## 8. 验证与性能

- [ ] 8.1 手工场景：首轮/多轮、无变化、abort、同 cwd 两会话交错、非 Git 目录、4k/20k 文件、
      rename、删除、二进制、图片、symlink/type change、超大 patch、空会话
- [ ] 8.2 记录 baseline/自动 commit 的 P50/P95 与峰值内存；确认 20k 文件不阻塞事件循环
- [ ] 8.3 只读验证：status/diff/commit 前后工作区所有文件（除 `.fodelta/` 和 `.git/`）哈希
      一致；`.git/info/exclude` 只允许 init 追加一次
- [ ] 8.4 故障注入：fodelta 缺失/版本过旧/超时/非零退出/commit 后崩溃/外来仓库，确认聊天
      不断、状态可恢复
- [ ] 8.5 `cargo fmt`、`cargo test`、`npm run typecheck`、`npm test` 全绿

## 9. 文档与发布

- [x] 9.1 新增 `docs/agents/checkpoints.md`：目录级共享、只写 `.fodelta/` 与 Git 本地
      exclude、无 restore、每轮 commit、外来仓库、重置、故障排查
- [x] 9.2 `AGENTS.md` Topic notes 链接 checkpoints 文档；更新
      `packaging/README(.zh-CN).md` 的运行时内容
- [x] 9.3 `CHANGELOG.md` 的 `Unreleased` 按英文在前、中文在后的顺序记录用户可见变化
- [ ] 9.4 更新 fodelta 集成说明（0.3.2、默认 init 的 Git exclude、许可证），确认 macOS 嵌套
      签名
