# Tasks

## 1. Rust：整文件读取与编辑元数据

- [x] 1.1 `files.rs` 新增 `MAX_TEXT_EDIT_BYTES = 4 * 1024 * 1024`，与预览的
      `TEXT_PREVIEW_MAX_BYTES` 分开
- [x] 1.2 新增 `read_text_for_edit(path)`：UTF-8/BOM、二进制/NUL、UTF-16、4 MiB 上限、
      换行归一为 LF，返回 dominant `lineEnding` 与 `mixedLineEndings`
- [x] 1.3 路径检查：绝对路径、最终项常规文件且非符号链接、父目录 canonicalize、
      拒绝 `.git` / NTFS 流；返回 `external`（是否在 `AllowedRoots` 内）
- [x] 1.4 `GET /api/files/<path>?type=edit` 路由与响应类型；返回 `external`，读取本身
      不要求确认
- [x] 1.5 单测：普通/BOM/CRLF/混合/末尾无换行/空文件/4 MiB 边界/超限/二进制/非法
      UTF-8/UTF-16/符号链接/.git/工程外/只读

## 2. Rust：保存与并发

- [x] 2.1 新增 `write_text_edit(path, text, base)`：在编辑器自己的
      `file_lock::with_lock(path, true, …)` 内重新检查路径、读取当前字节、比较 sha256；
      这把锁不参与 Agent 工具，也不会让 Agent 等待
- [x] 2.2 临时文件 + `sync_all` + 保留权限 + `rename`；BOM 按原文件加回；文本按字节写入
      （允许混合换行）
- [x] 2.3 `POST /api/files/<path>?type=write&confirmExternal=1`，body
      `{ text, base }`，16 MiB 请求上限；409/403/404/413 的原因
- [x] 2.4 明确不共享锁：QuickPI 的 `edit`/`write` 保留自己的
      `with_file_mutation_queue`；在线编辑不等待 Agent，Agent 也不等待编辑器
- [x] 2.5 单测：正常/BOM/混合换行/权限/哈希冲突/符号链接/父目录链接/文件消失/超限/NUL/
      临时文件清理
- [x] 2.6 集成测试：`?type=edit` / `?type=write`、工程外确认缺失 403、认证与 Origin
- [x] 2.7 并发测试：编辑器锁被占用时直接写入（模拟 Agent）立即成功；编辑器保存等锁后
      返回 409，不覆盖 Agent 的内容

## 3. UI：草稿与编辑态（textarea 回退）

- [x] 3.1 新增 `lib/file-edit-drafts.ts`：start/set/get/use/end、dirty、revision、
      conflict、rebase、move/drop
- [x] 3.2 `FileViewer` 工具栏加 `Edit`（铅笔）；不可编辑时灰色 + 原因 tooltip
- [x] 3.3 进入编辑：请求 `?type=edit`，工程外先确认并显示 “Outside project” 标记
- [x] 3.4 编辑态工具栏 `Cancel` / `Save`；未改动 Save=Done；`Mod-s` 保存
- [x] 3.5 草稿关闭确认（tab/Cancel/页面离开）、watch 变化 notice、409 冲突、
      Reload / Copy text
- [x] 3.6 文件树 rename/move 携带草稿、delete 丢弃
- [x] 3.7 新增 `FileTextEditor`（textarea，Tab 缩进、Esc 释放 Tab、Mod-s）作为回退
- [x] 3.8 保存成功后保留编辑态：更新 base、清除 dirty/conflict，后台刷新内容与 diff；
      `Cancel`（无改动时 `Done`）退出
- [x] 3.9 单测：draft store、FileViewer 源码级请求参数与按钮条件
- [x] 3.10 编辑期间轮询 `/api/agent/running`；有会话或子 Agent 运行时显示冲突风险提示，
      不阻止 Edit/Save，也不影响 Agent

## 4. 换行保存

- [x] 4.1 读取时统计 dominant（`lineEnding`）与 `mixedLineEndings`；文本归一为 LF
- [x] 4.2 保存时校验 `text` 不含 `\r`，从当前文件统计 dominant，把 `\n` 替换为
      dominant 后写入
- [x] 4.3 单测：全 LF、全 CRLF、混用多数 LF、混用多数 CRLF、平票、空文件、孤立 `\r`、
      末尾换行、`text` 含 `\r` 被拒
- [x] 4.4 UI 对混用文件显示提示（保存将统一为多数换行）

## 5. UI：CodeMirror 6

- [x] 5.1 加入 CodeMirror 依赖（state/view/commands/language/search/autocomplete/
      lang-*/lezer highlight），确认 Vite 动态 import 分包
- [x] 5.2 新增 `FileCodeEditor`：行号、history、selection、bracket matching、
      search、indentWithTab、Mod-s；文档不进入 React state
- [x] 5.3 主题：`EditorView.theme` + `HighlightStyle` 映射 `lib/code-roles.ts` 的
      CSS 变量；跟随亮/暗与代码主题
- [x] 5.4 语言：`languageForPath` → 动态 import；未知/纯文本；>1 MiB 关闭语言解析
- [x] 5.5 wrap 与只读用 `Compartment`；Reload 用 revision 重建 EditorState
- [x] 5.6 独立模块 + 动态 `import()` + `Suspense`；加载失败回退 `FileTextEditor`
- [x] 5.7 e2e：`npm run test:editor` 覆盖打开、输入、Mod-s、主题切换、语言加载、
      >1 MiB 纯文本、CodeMirror chunk 失败时回退 textarea 并保存

## 6. 收尾

- [x] 6.1 4 MiB / 1 MiB 阈值在 UI 与 Rust 一致；超限提示
- [x] 6.2 移动端：触屏聚焦、wrap、保存；390px/320px 实测正文宽 369px/299px，
      行号保留（不隐藏）
- [x] 6.3 README/docs 安全段落：工程外编辑的权限与风险
- [x] 6.4 `CHANGELOG.md` 的 `[Unreleased]`（英/中）
- [x] 6.5 `docs/` 记录与 pi-web ADR 0009 的差异
- [x] 6.6 typecheck / 全量 UI 测试 / build / cargo fmt/test/clippy
