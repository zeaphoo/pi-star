# Design

## Context

### 现状

- `crates/pi-star-core/src/files.rs`
  - `TEXT_PREVIEW_MAX_BYTES = 256 KiB`，`read_text_chunk(path, offset)` 按块读取；
  - `FileViewer` 只拿到已加载的前缀（`content` / `truncated` / `nextOffset`）。
- `crates/pi-star/src/routes/files.rs`
  - 所有 `list/read/download/meta/preview` 都先过 `state.roots.is_allowed_existing()`；
  - `POST` 支持 `upload / upload-check / rename / mkdir / move / allow-link`，没有
    “写回已有文件”。
- `crates/pi-star-core/src/file_access.rs`
  - `AllowedRoots` 由会话 cwd、项目根和 `allow-link` 组成；`is_allowed_existing()` 会解析
    符号链接后再比较。
- `crates/pi-star-core/src/file_lock.rs`
  - 目录锁（`<path>.lock`），带 10s 过期、2s 等待、线程内重入；设置/信任文件已在用。
  - 就地编辑也用它，但只串行编辑器自己的保存；Agent 工具不参与、不等待。
- `ui/src/components/FileViewer.tsx`
  - 工具栏有 Source/Preview/Diff、wrap、mention；正文只读；
  - 读取走 `/api/files/...?type=read&offset=`，分块加载。
- `ui/src/lib/code-roles.ts` / `lib/code-theme.ts`
  - Prism 的 token 角色映射到 CSS 变量（`--code-*`），主题切换只换变量。
- 草稿模式参考 pi-web ADR 0009 与 pi-star 的 `lib/draft-store.ts`（聊天草稿）：
  页面级、按 key、跨组件重挂载保留、不跨刷新。

### 目标

在文件查看器里直接编辑**一个已有的文本文件**，保存后立即在 Source/Diff 中看到结果；
覆盖 typo、配置值、`.env`、Markdown、撤销 agent 刚改错的一行等小改动。

### 与 pi-web ADR 0009 的对照（参考，不是规范）

| 项目 | pi-web | pi-star |
| --- | --- | --- |
| 大小 | 256 KiB（一个读取块） | **4 MiB** |
| 工程外 | 不允许 | **允许**，但拒绝符号链接 |
| 换行 | 只允许全 LF 或全 CRLF | **允许混用**，保存时统一为原文件的多数换行 |
| 编辑器 | `<textarea>` | **CodeMirror 6**（按需加载，失败回退 textarea） |
| 并发 | 与 Agent 共用进程内 mutation queue | **各自独立加锁，不共享**；运行中提示，冲突由用户处理 |

## 决策

### 1. 单独的编辑读写接口

不复用 `?type=read` 的 256 KiB 分块，也不放宽它的根目录检查：

- `GET /api/files/<path>?type=edit` → `EditTextResponse`
  ```jsonc
  {
    "editable": true,
    "text": "…归一化为 LF 的全文…",
    "sha256": "…原始字节…",
    "size": 12345,
    "bom": false,
    "lineEnding": "lf",
    "mixedLineEndings": true,
    "external": false
  }
  ```
  不可编辑时 `{ "editable": false, "reason": "size" | "binary" | "encoding" | "symlink" | "access" }`。
- `POST /api/files/<path>?type=write&confirmExternal=1` body
  ```jsonc
  { "text": "…最终文件内容，只含 \\n…", "base": "…读取时的 sha256…" }
  ```
  返回 `{ "sha256": "…", "size": 12345 }`；冲突返回 409
  `{ "reason": "conflict", "sha256": "…" }`。

读取与保存都在 blocking 线程里做文件 IO，路由层只做参数与权限判断。

### 2. 大小、编码、换行

- **4 MiB**：`MAX_TEXT_EDIT_BYTES = 4 * 1024 * 1024`；读取超限返回 `reason:"size"`，
  保存正文超过 4 MiB 返回 413。JSON 请求体上限 16 MiB（转义留余量）。
- **UTF-8**：带/不带 BOM 均可；BOM 在返回的 `text` 中去掉，`bom:true` 记录，保存时
  原样加回。非法 UTF-8、UTF-16 返回 `reason:"encoding"`；含 NUL 视为二进制。
- **换行**：读取时把 `\r\n`（以及孤立的 `\r`）归一为 `\n` 放入 `text`，同时统计
  原文件的换行，返回：
  - `lineEnding: "lf" | "crlf"`：原文件的**多数换行**（dominant）；
  - `mixedLineEndings: boolean`：原文件是否同时存在两种换行，供 UI 提示。
- **保存时的换行**：客户端只发送 LF 文本（`text` 中出现 `\r` 直接 400）。服务端在锁内
  从**当前文件**统计 dominant，把每个 `\n` 替换成 dominant 后再写入。
  - 全 LF 文件：dominant 是 LF，保存还是全 LF；
  - 全 CRLF 文件：dominant 是 CRLF，保存还是全 CRLF；
  - 混用文件：多数是 LF 就全写 LF，多数是 CRLF 就全写 CRLF，**不再逐行保留混用**。

  这样没有逐行映射、没有行级 diff，也不存在“编辑多少才改变换行策略”的问题；编辑多少
  都一样，保存结果只由原文件的多数换行决定。

  | 原文件 | 任意编辑后保存 |
  | --- | --- |
  | 全 LF | 全 LF |
  | 全 CRLF | 全 CRLF |
  | 混用（多数 LF） | 全 LF |
  | 混用（多数 CRLF） | 全 CRLF |

- 末尾换行：编辑器里的文本是什么就写什么；原文末尾没有换行、用户也没加，就仍然没有；
  用户加了末尾空行，就写 dominant 换行。
- 平票（LF 与 CRLF 数量相同）与没有任何换行的文件按 LF 处理。

### 3. 工程外文件与符号链接

- 编辑读写**跳过** `AllowedRoots`，但必须满足：
  - 绝对路径；
  - 最终项是**已存在的常规文件**，`symlink_metadata` 不是符号链接；
  - 父目录 `canonicalize` 后写入（允许 `/home` 之类的祖先链接，但最终文件本身不能是
    链接）；保存前在锁内再次检查；
  - 仍拒绝 `.git` 内部路径和 NTFS 流写法（沿用现有 `is_git_name` / 流检查）。
- 读取响应带 `external: true/false`（是否在任一 `AllowedRoots` 内）。编辑读取本身只读，
  不要求确认；保存请求带 `confirmExternal=1`，服务端对工程外路径要求该参数，否则 403。
- UI 对 `external` 文件在进入编辑前确认一次（每个路径每个浏览器会话一次），并在编辑器
  上显示 “Outside project” 标记。
- 安全说明：LAN/远程访问时这等于“已登录用户可以写任意文本文件”；沿用密码/Basic Auth、
  Host/Origin 检查；在 README 的安全段落里写明。

### 4. 保存的事务性（不共享 Agent 锁）

`write_text_edit(path, text, base)`：

1. 在 `file_lock::with_lock(path, true, …)` 内；这把锁只串行编辑器自己的保存，Agent 工具
   不参与，也不会等它；
2. 再次验证最终路径不是符号链接、是常规文件、不在 `.git`；
3. 读取当前字节，计算 sha256，与 `base` 比较；不一致返回 409，不写；
4. 按 `bom` 与客户端文本编码为字节；
5. 在同目录写临时文件（`create_new`），`sync_all`，保留原权限（Unix mode）；
6. rename 前再检查一次路径仍是常规文件且 sha256 仍等于 `base`；不一致删除临时文件并
   返回 409。这一步捕获保存准备期间 Agent/外部编辑器的写入；
7. `rename` 到目标；任何失败都不动原文件；
8. 返回新 sha256 / size。

**不共享锁是明确决策**：QuickPI 的 `edit` / `write` 保留自己的
`with_file_mutation_queue`；网页保存只拿 `file_lock`。两边互不等待，在线编辑不会让 Agent
的写入失败或暂停。Agent 在保存检查之后写入时，watch 会把编辑器标为冲突；保存期间写入
时，第 6 步返回 409。用户用 Reload / Copy text 自行解决，不自动合并、不自动覆盖。
`pi --mode rpc` 子进程、shell 和外部编辑器同样不参与；哈希只能捕获检查前落地的写入。
这是 pi-star 自己的并发边界；pi-web 的 ADR 只作参考，不是必须对齐的规范。

### 5. CodeMirror 6（独立模块，动态加载）

新增 `ui/src/components/FileCodeEditor.tsx`，它是一个自包含的编辑器模块，不依赖
`FileViewer` 内部状态；props 只包含 `value`、`language`、`theme`、`wrap`、`readOnly`、
`revision`、`onChange`、`onSave`。查看器通过动态 `import()`（`React.lazy` + `Suspense`）
加载它，因此 CodeMirror 和语言包不会进入首屏 bundle：

- 依赖：`@codemirror/state`、`@codemirror/view`、`@codemirror/commands`、
  `@codemirror/language`、`@codemirror/search`、`@codemirror/autocomplete`（仅括号/
  基本补全可选）、按语言的 `@codemirror/lang-*`、`@lezer/highlight`。
- 扩展：
  - `lineNumbers`、`highlightActiveLine`、`history`、`drawSelection`、`bracketMatching`、
    `closeBrackets`、`searchKeymap`、`indentWithTab`、`defaultKeymap`；
  - `Mod-s` → 保存；`Mod-f` → 搜索；
  - `EditorView.lineWrapping` 跟随查看器的 wrap 设置（用 `Compartment`）；
  - 只读/保存中用 `Compartment` 切换 `EditorState.readOnly`。
- 主题：`EditorView.theme` + `syntaxHighlighting(HighlightStyle.define(...))`，颜色全部
  引用 `lib/code-roles.ts` 的 CSS 变量，跟随亮/暗与代码主题；切换主题只重配
  `themeCompartment`，不重建文档。
- 语言：`languageForPath()` 映射到动态 import 的语言包；未知/纯文本用 `[]`。**超过
  1 MiB 的文件不启用语言解析**（纯文本 + 行号），保证输入流畅；超过 4 MiB 不进入编辑。
- 加载失败（chunk 缺失/浏览器不支持）回退到 `FileTextEditor`（textarea，Tab 缩进、
  Esc 释放 Tab、Mod-s 保存），保证功能可用。
- 移动端：CodeMirror 自带触屏支持；保留 wrap 与行号。e2e 实测 390px 正文宽
  369px、320px 299px，行号没有挤压正文，因此不隐藏。
- 组件不把文档放进 React state：`updateListener` 把 `state.doc.toString()` 写入草稿
  store，打字不触发 React 重渲染；外部替换（Reload）用 `revision` 重建 EditorState。
- 独立的加载入口 `loadFileCodeEditor()` 便于 e2e 与回退：加载失败时查看器渲染
  `FileTextEditor`，编辑器功能降级但保存/冲突/草稿逻辑不变。

### 6. 草稿、冲突、监听

新增 `ui/src/lib/file-edit-drafts.ts`，接口与 pi-web 的 `file-drafts.ts` 对齐：

- `startFileDraft(path, { text, base, returnMode })`
- `setFileDraftText(path, text)` / `getFileDraft(path)` / `useFileDraft(path)`
- `isFileDraftDirty` / `markFileDraftConflict(revision)` / `rebaseFileDraft`
- `endFileDraft` / `moveFileDraft(from, to)` / `dropFileDraft(path)`

行为：

- 页面级 store，按路径键；viewer 重挂载（tab 回收、工作区切换）后草稿仍在；不跨刷新持久化。
- 关闭 tab、Cancel、Reload、页面离开/刷新时若有改动，先确认。
- 文件树 rename/move 携带草稿；delete 丢弃草稿。
- 磁盘变化（watch）不覆盖草稿，显示 “文件已在磁盘上被修改”，Save 禁用，给
  Reload / Copy text；保存 409 同样进入冲突态。
- 编辑期间轮询 `/api/agent/running`（2.5s）：只要有顶层会话或子 Agent 在运行，就显示
  “Agent 正在运行，可能修改此文件；冲突时请 Reload 或复制文本” 的 notice。它只是提示，
  不阻止 Edit/Save，也不影响 Agent；轮询失败保留上一次结果。
- **保存成功后保留编辑状态**：更新草稿的 `base` 为服务端返回的新 sha256、清除 dirty 与
  conflict，编辑器不退出；后台重新读取内容与 git diff，Source/Diff 切过去时已是最新。
  若保存期间又输入了文字，按 revision 重新基线，继续编辑。
- 退出编辑只由 `Cancel` 触发；dirty 时先确认。保存后已无改动，`Cancel` 直接退出
  （按钮文案可显示为 `Done`）。

### 7. UI 位置与交互

- `FileViewer` 工具栏右侧加铅笔 `Edit`（i18n `files.edit`）：
  - 只在 `?type=edit` 返回 `editable:true` 时可用；不可用时灰色，tooltip 说明原因；
  - 工程外文件先确认，确认后进入编辑并显示 “Outside project” 标记。
- 编辑态：
  - 工具栏显示 `Cancel` / `Save`（有改动时 Save 高亮；未改动时 Save 等于 Done）；
  - Source/Preview/Diff 切换隐藏；
  - 正文由 `FileCodeEditor` 接管；
  - 冲突/磁盘变化时顶部 notice：`文件已在磁盘上被修改` + `Reload` / `Copy text`；
  - 有 Agent 在运行时另有一条提示 notice；它和混用换行提示都不阻塞保存。
- 保存后留在编辑器；`Cancel`（无改动时显示 `Done`）退出，回到进入前的视图；Diff 模式
  下进入就回 Diff，并已重新拉取 diff。

### 8. 读取时机

- 查看器打开文件仍走 256 KiB 分块预览；点 Edit 时才请求 `?type=edit` 的全文（≤4 MiB）。
  这样 4 MiB 的文件不会在普通浏览时整份加载。
- 编辑中的 watch 与保存后的刷新沿用现有 `file:` 订阅。

## 边界情况

- 空文件：可编辑，`lineEnding: "lf"`、`mixedLineEndings: false`。
- 只有 BOM：可编辑，保存保留 BOM。
- 末尾无换行 / 末尾多空行：按上述最后一行规则处理。
- 文件在编辑期间被删除：保存返回 409/404，提示 Copy text；Reload 失败。
- 文件在编辑期间增长到 >4 MiB：保存按 base 冲突处理；重新读取会变成不可编辑。
- 大小写不敏感磁盘：按实际路径比较；锁与写入使用解析后的路径。
- Windows：`\\?\` 前缀在显示/比较时简化；最终文件不是符号链接；写临时文件用同目录。
- 只读文件/权限不足：保存返回 403/500 并提示；读取可正常显示。
- 4 MiB 边界：读取与保存都以字节数为准，不是字符数。

## 测试

### Rust

- `read_text_for_edit`：普通、BOM、CRLF、混合换行、末尾无换行、空文件、4 MiB 边界、
  超限、二进制/NUL、非法 UTF-8、UTF-16、符号链接、`.git`、工程外路径、只读文件。
- `write_text_edit`：正常、BOM 保留、混合换行原样、权限保留、哈希不一致 409、符号链接
  拒绝、父目录链接允许、文件消失、超过 4 MiB、NUL、临时文件清理。
- 路由集成：`GET ?type=edit`、`POST ?type=write`、工程外保存 `confirmExternal` 缺失 403、
  认证/Origin。
- 并发：编辑器锁被占用时，直接写入（模拟 Agent）立即成功；编辑器保存等锁后返回 409，
  不覆盖 Agent 的内容。

### UI

- 换行：dominant 统计（全 LF、全 CRLF、混用多数 LF、混用多数 CRLF、平票、空文件、孤立
  `\r`）、保存时 LF→dominant 转换、末尾换行、`text` 含 `\r` 被拒。
- 草稿 store：dirty/冲突/rename/move/delete/rebase/revision。
- `FileCodeEditor`：e2e（CodeMirror 需要真实 DOM）打开、输入、Mod-s、主题切换、语言加载、
  大文件纯文本、加载失败回退 textarea。
- `FileViewer`：Edit 按钮条件、工程外确认、保存/取消/冲突 notice、运行中 Agent 提示
  （不阻塞 Save）、wrap 与只读、4 MiB 不可编辑。
- 源码级测试：请求带 `confirmExternal`、`base`；混用文件的提示。

## 分阶段

1. **Rust 读写 + 换行 + 符号链接/工程外**（`?type=edit` / `?type=write`），含单测与
   路由集成测试。
2. **草稿 store + FileViewer 编辑态 + textarea 回退**：Edit/Save/Cancel、冲突、watch、
   运行中 Agent 提示、工程外确认；此时没有 CodeMirror 也能用。
3. **CodeMirror**：懒加载、主题、语言、wrap、大文件降级、回退；e2e。
4. **细节**：文件树 rename/move/delete 与草稿、页面离开确认、4 MiB/1 MiB 阈值、移动端。
5. **文档与 changelog**：README 安全说明、`docs/`、`CHANGELOG.md`。

## 已确认

- 工程外文件默认允许，进入编辑前确认一次。
- `.git` 内部拒绝编辑。
- 编辑器与 Agent 各自独立加锁，不共享队列；在线编辑不阻塞 Agent，冲突由用户处理。
- CodeMirror 作为独立模块动态加载，语言包按扩展名加载，首屏 bundle 不含 CodeMirror。
- 保存成功后保留编辑状态。

## 已实现

- 混用文件在编辑器顶部显示提示（保存将统一为多数换行）。
