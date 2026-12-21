# Proposal

## Why

Pi Star 目前没有一套成体系的快捷键设计，只是继承了 pi-web 的 Web 级零散快捷键：

- 全局只有 `Esc`（停止运行中的 Agent）和 `Ctrl+Alt+N`（新建会话）两条键位，均位于
  `ui/src/hooks/useKeyboardShortcuts.ts`，且与 pi-web 完全一致。
- 桌面壳 `app/src` 没有定义任何应用菜单或 accelerator，也没有使用全局快捷键插件；主窗口的
  Tauri capability 只开放给 splash，页面拿不到任何桌面命令能力。
- Composer、菜单、列表、编辑器、弹窗各自处理键盘事件；`ChatInput` 仍是内联旧实现，落后于
  pi-web 已抽出的纯决策模块 `lib/composer-keys.ts`（缺少参数补全、extension UI 保护等最新语义）。
- pi-star 本地新增的 `PopupMenu` / `ContextMenuHost` 与既有 `SidebarMenu` 键盘语义不一致：
  `PopupMenu` 只显示 `shortcut` 字母但不能用该字母激活，且 Escape 未做 IME 保护。
- 桌面原生键位完全缺失：`Mod+N`、`Mod+O`、`Mod+,`、`Mod+P`、`Mod+Shift+P`、主视图切换、
  面板开关、标签切换、快捷键帮助等都没有。
- `Ctrl+Alt+N` 是浏览器环境的妥协键（Chrome 等占用 `Cmd/Ctrl+N`）；在桌面端继续使用它不符合
  平台习惯，且 Windows/Linux 的 AltGr 还会与 `Ctrl+Alt` 冲突。
- 没有命令面板、快捷键帮助、Settings › Shortcuts、键帽平台适配、冲突检测或用户覆盖，也没有
  方便快速查看和查找快捷键的文档。

本变更定义 pi-star 自己的快捷键系统：统一命令注册表与解析器、平台原生默认键位、作用域/终端/
输入法边界、原生菜单桥接、可发现与可搜索的帮助/命令面板/设置页，以及一份可直接查阅和按按键
反查的快捷键参考文档。

## What Changes

- **单一命令源**：新增 `ui/src/lib/shortcuts/` 纯逻辑层（命令定义、按键匹配、作用域解析、平台
  键帽、冲突与覆盖），组件与菜单/命令面板/帮助/文档都从同一份命令元数据派生。
- **统一事件解析**：一个 window 级 dispatcher，配合作用域栈和优先级（模态/菜单 > 聚焦组件 >
  工作区 > 应用全局）；尊重 `defaultPrevented`，统一 IME、AltGr、dead key、键盘布局处理。
- **作用域边界**：输入框、编辑器、xterm 终端是硬边界；终端焦点下默认透传，只有显式声明
  `allowInTerminal` 的命令才可触发；Windows/Linux 不新增 `Ctrl+Alt+字母` 组合。
- **平台预设**：桌面端使用原生 `Mod`（macOS `Cmd`、Windows/Linux `Ctrl`）键位；浏览器模式保留
  Web 安全默认（包括 `Ctrl+Alt+N`）；桌面端旧 `Ctrl+Alt+N` 可作为隐藏别名过渡，不出现在
  菜单/帮助中。
- **桌面快捷键**：新建会话、打开项目、快速打开、命令面板、设置、六个主视图切换、侧边栏/右侧
  Dock 开关、标签切换/关闭/新建/重开、视图内查找、F6 焦点区域切换等；完整 P0 表见 `design.md`
  与 `shortcuts-reference.md`。
- **对齐与修复现有行为**：从 pi-web 移植 `composer-keys` 纯决策及测试；统一 `SidebarMenu` 与
  `PopupMenu` 的快捷键字母激活与 IME 保护；补齐 `MainViewTabs`、`TerminalWorkspace` 等 tablist
  的方向键与 roving tabindex。
- **可发现、可查找**：
  - 命令面板（`Mod+Shift+P`）按本地化标签、英文别名、关键词、键位搜索并执行命令；
  - 快捷键帮助浮层（`Mod+/`）按类别浏览、搜索、显示平台键帽，并可按组合键反查；
  - Settings › Shortcuts 搜索/筛选/修改/重置并显示冲突；
  - 菜单、tooltip、`aria-keyshortcuts` 展示统一键帽；
  - 用户文档 `docs/keyboard-shortcuts.md`（含中文版）与实现后的注册表保持一致，并由测试检查；
  - 本变更内先提供 `shortcuts-reference.md` 作为设计基线与快速查阅表（现状/规划分开标注）。
- **原生菜单与壳协作**：macOS 提供原生 App/Edit/View/Window/Help 菜单；应用级命令与页面
  dispatcher 使用同一命令 ID，每个 chord 只能有一个 owner，避免菜单与页面双触发；不扩大主窗口
  Tauri ACL，菜单事件通过壳注入的命令派发桥进入页面。
- **可定制**：按命令覆盖键位、同作用域冲突检测、重置默认；首版只允许覆盖页面拥有的命令，
  原生菜单拥有的系统/应用级键位在设置中标注为锁定。
- **明确不在本变更内**：不引入全局系统级热键（应用未聚焦时也生效）；不新增 Tauri 全局快捷键
  插件；不做键位方案云同步/分享；不改写既有 `.js` / `.jsx` 菜单实现语言（除非为对齐键盘行为
  所需的最小修改）；不修改 pi-web 仓库。

## Capabilities

### New Capabilities

- `keyboard-shortcuts`: pi-star 在桌面壳与网页模式下的快捷键系统——单一命令注册表、作用域与
  优先级、平台/布局/IME 匹配、终端与输入边界、桌面默认键位与原生菜单协作、可发现与可查找的
  帮助/命令面板/设置/文档、用户覆盖与冲突检测、测试与验收要求。

### Modified Capabilities

<!-- 无：主 specs 目录为空；本变更只新增 keyboard-shortcuts。 -->

## Impact

- 前端：新增 `ui/src/lib/shortcuts/*`、`ShortcutProvider` / `useShortcuts`、命令面板与快捷键
  帮助组件、Settings › Shortcuts；修改 `useKeyboardShortcuts.ts`、`ChatInput.tsx`、
  `PopupMenu.jsx`、`SidebarMenu.tsx`、`MainViewTabs.tsx`、`TerminalWorkspace.tsx`、
  `AppShell.tsx` 等；五套 locale 文案同步新增。
- 共享层：将 pi-web 的 `lib/composer-keys.ts` 及其测试移植到 pi-star；其余桌面专属逻辑放在新
  模块，尽量避免扩大与 pi-web 的分叉面。
- 桌面壳：`app/src` 新增 macOS 菜单（可拆 `menu.rs`）与命令派发桥；不新增主窗口 Tauri IPC
  权限；退出/关窗守卫继续由现有 `quit.rs` / `window.rs` 负责。
- 文档与流程：新增 `docs/keyboard-shortcuts.md` 与中文版（实现阶段）、`docs/agents/shortcuts.md`
  并在 `AGENTS.md` 的 topic 列表登记；更新 `CHANGELOG.md` 的 Unreleased；本提案阶段只新增
  OpenSpec 文档与 `shortcuts-reference.md`，不提交实现代码。
