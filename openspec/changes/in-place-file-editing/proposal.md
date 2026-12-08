# Proposal

## Why

pi-star 的文件查看器是只读的。改一个 typo、一个配置值、`.env` 里的一行、`AGENTS.md`
里一句话，或者撤销 agent 刚改错的一行，都要发一轮 agent；在审 diff 时尤其打断节奏。
pi-web 的 ADR 0009 已经证明“一个已有文本文件、一个 textarea、一次保存”足够覆盖这类
小改动，而不必变成 IDE。

pi-star 的差异需求：

- **单文件上限 4 MiB**（pi-web 是 256 KiB），覆盖大多数配置、文档和中小源码文件；
- **可以编辑工程之外的文件**（默认允许；pi-web 只允许工程根内），但不允许符号链接；
- **允许换行混用的文件**（pi-web 拒绝 CRLF/LF 混用），保存时统一为原文件的多数换行
  （dominant），不逐行保留混用；
- **优先使用 CodeMirror 6**，做成独立、可按需动态加载的编辑器模块，提供行号、语法高亮、
  撤销/重做、搜索和缩进，而不是纯 textarea。

## What Changes

- 文件查看器工具栏增加 **Edit**（铅笔）：对可编辑的现有文本文件进入编辑态；工具栏变为
  **Save / Cancel**，正文由 CodeMirror 接管。
- 新增整文件读取接口 `GET /api/files/<path>?type=edit`：
  - 最多 4 MiB，UTF-8（可带 BOM），返回归一化为 LF 的文本、每行原始换行、sha256；
  - 不可编辑时返回原因（超限、二进制、非 UTF-8、符号链接、`.git` 等）。
- 新增保存接口 `POST /api/files/<path>?type=write`，body `{ text, base }`：
  - `base` 是读取时的 sha256；在文件锁内重新校验，不一致返回 409，不写；
  - 原子写（临时文件 + rename），保留权限；文本可包含混合换行，服务端按字节写入；
  - 只替换已存在的常规文件，不新建、不写符号链接。
- 工程外文件：默认允许；读取/保存跳过 `AllowedRoots`，但要求绝对路径、最终项是常规
  文件而非符号链接；UI 首次编辑工程外文件时确认一次，并在编辑器上显示 “Outside project”
  标记。
- 混合换行：CodeMirror 内部用 LF，一个 `StateField` 记录每行原始换行；保存时按行还原
  （新增行继承插入点所在行的换行）。不因混用拒绝编辑。
- 草稿与冲突沿用 pi-web 的模式：页面级草稿 store、关闭/取消/刷新确认、磁盘变化提示、
  Reload / Copy text、409 冲突、不通知 agent。
- CodeMirror 6 是独立的编辑器模块，由查看器动态加载（Vite 动态 import），语言包按扩展名
  映射；超过 1 MiB 的文件退回纯文本模式以保证输入流畅；加载失败时退回 textarea 仍可编辑。
- 保存成功后**保留编辑状态**：更新基线哈希、清除 dirty/conflict，编辑器不退出；后台刷新
  内容和 diff。

## Out of Scope

- 新建文件、多文件“全部保存”、文件树内重命名/移动/删除（已有独立功能）。
- 格式化、补全、LSP、lint、保存时执行命令。
- Git 操作（暂存、提交、丢弃 hunk）。
- 编辑符号链接目标、二进制、非 UTF-8（UTF-16 等）、超过 4 MiB 的文件。
- 合并冲突视图（冲突只提供 Reload / Copy text）。
