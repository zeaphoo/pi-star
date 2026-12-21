# Design

## Context

### 现状：只有 Web 级零散键位，没有桌面快捷键层

**全局层**（`ui/src/hooks/useKeyboardShortcuts.ts`，与 pi-web 逐字节一致）：

| 快捷键 | 行为 | 说明 |
| --- | --- | --- |
| `Esc` | 停止运行中的 Agent | 跳过输入框/textarea、`defaultPrevented`、菜单/弹窗已处理的情况 |
| `Ctrl+Alt+N` | 在当前项目目录新建会话 | 处理了 macOS `Option+N` dead key（`key === "Dead"` 回退 `code === "KeyN"`）与 Windows AltGr 误判 |

**桌面壳**（`app/src/window.rs`、`app/src/main.rs`、`app/Cargo.toml`、`app/tauri.conf.json`）：

- 没有定义任何应用菜单、菜单项或 accelerator；
- 没有使用 `tauri-plugin-global-shortcut`；
- `app/capabilities/default.json` 只允许 `splash` 窗口调用 `desktop-action`，主窗口没有 Tauri
  invoke 能力；
- 窗口关闭确认与退出清理由 `app/src/quit.rs` / `window.rs` 负责（含 macOS `Cmd+Q` 事件）；
- 注入页面的 `window.__PI_STAR__` 只暴露 `version` / `desktop` / `platform` / `shell` / `debug`
  等只读标记（`ui/src/lib/desktop.ts`）。

**组件内的局部键位**（现状事实）：

| 区域 | 已有键位 | 位置 |
| --- | --- | --- |
| 聊天 Composer | `Enter` / `Ctrl/Cmd+Enter` 发送模式、`Shift+Enter` 换行、流式中 `Alt/Option+Enter` follow-up、空草稿 `ArrowUp` 历史、slash/@/# 菜单的方向键/`Tab`/`Enter`/`Esc`、IME 保护与 100ms compositionend 宽限 | `ui/src/components/ChatInput.tsx`（内联，未抽纯函数） |
| 会话/项目菜单 | 菜单打开时字母激活项（会话 `P/R/F/U/A/I/T/D`、项目新建菜单 `N/O`）、上下/Home/End、`Tab` 离开、`Esc`、输入法保护、焦点归还、Delete 可 Shift 跳过确认 | `SidebarMenu.tsx`、`SessionSidebar.tsx`、`lib/sidebar-actions.ts` |
| 通用右键菜单（本地新增） | `Shift+F10` / ContextMenu 键 / 长按打开；菜单内上下/Enter/Space/Tab/Esc、首字母 typeahead | `ContextMenuProvider.jsx`、`PopupMenu.jsx`、`lib/context-menu/*` |
| 标签/列表 | `TabBar` / `PreviewTabStrip` 的方向键/Home/End/Enter/空格；`TraceView` 的上下/PageUp/PageDown/Home/End/Esc；分割条方向键；`MainViewTabs` 与 `TerminalWorkspace` 标签缺少完整方向键导航 | 各组件 |
| 弹窗 | 堆叠弹窗 capture 阶段 Esc 隔离、IME 保护、焦点归还；Settings Esc 关闭 | `lib/stacked-dialog.ts`、`SettingsPanel.tsx` |
| 编辑器/查看器 | `FileTextEditor` 的 `Mod+S` 保存、`Esc` 释放、`Tab/Shift+Tab` 缩进；`FileViewer` 的 `Mod+I` 添加选中行；只读查看器 `Esc` | `FileTextEditor.tsx`、`FileViewer.tsx` |
| 引用 | 选中文本弹层中按 `Q` 引用，限定非输入区域 | `QuoteSelectionPopover.tsx`、`lib/quoted-selection.ts` |
| 终端 | xterm 正常透传；仅复制/粘贴例外；PTY 序列与触屏额外按键由纯函数生成 | `TerminalPanel.tsx`、`lib/terminal-input.ts`、`lib/terminal-extra-keys.ts` |

### 已发现的问题

1. **没有单一命令源**：全局、组件、菜单各自判断按键；无统一命令 ID、无统一键帽、无冲突检测。
2. **桌面端没有桌面键位**：`Ctrl+Alt+N` 是浏览器保留键的妥协；主视图/侧栏/Dock/标签/设置/帮助
   等没有任何全局键。
3. **两套菜单键盘语义不一致**：`SidebarMenu` 的字母是“激活快捷键”；pi-star 新增的 `PopupMenu`
   只把 `shortcut` 当展示文本，实际按键只做按 `textContent` 首字母的 typeahead；且 `PopupMenu`
   的 Esc 监听没有检查 `isComposing` / `keyCode 229`。
4. **Composer 逻辑落后于 pi-web**：pi-web 已将决策抽成 `lib/composer-keys.ts` 并有完整单测，
   增加了参数补全、extension UI 打开/等待态等优先级；pi-star 仍是内联旧版本。
5. **Tablist 覆盖不完整**：`MainViewTabs`（六个主视图）没有方向键 roving tabindex；
   `TerminalWorkspace` 标签只处理 Enter/空格。
6. **可发现性缺失**：没有命令面板、快捷键帮助、Settings 快捷键页；i18n 无快捷键文案；
   `Ctrl/Cmd+Enter`、`Alt/Option+Enter` 等键位提示是硬编码字符串；没有平台键帽显示。
7. **没有快速查阅文档**：用户无法在一个地方按场景或按按键反查快捷键。

### 与 pi-web 的关系与区别

pi-star 的 `ui/src` 以 pi-web v0.13 为基线同步后本地分叉（见 `docs/upstream-pi-web.md`）。

| 维度 | pi-web | pi-star |
| --- | --- | --- |
| 运行环境 | 浏览器多标签页 | Tauri 桌面单窗口工作台 |
| 全局键位 | 浏览器保留键多，采用 `Ctrl+Alt+N` | 无浏览器冲突，应采用桌面原生 `Mod+N` 等约定 |
| 工作区结构 | 聊天 + 侧边栏 + 文件/右侧工具 | Chat / Trace / Code / Diff / Terminal / Preview 六个主视图 + 侧边栏 + RightDock + artifacts |
| Composer 决策 | 已有纯函数 `composer-keys.ts`（含参数补全、extension UI 保护） | 内联旧实现 |
| 菜单系统 | 统一 `SidebarMenu` | `SidebarMenu` 与本地新增 `PopupMenu`/`ContextMenuHost` 并存，键盘语义不一致 |
| 桌面壳能力 | 无 | 有 Tauri 壳、退出确认、平台标记，但未接入菜单/加速键 |
| 键位展示 | Web 文案硬编码 | 沿用 Web 硬编码，没有 Mac/Windows 键帽适配 |

**结论**：pi-web 是参考来源，不是 pi-star 的快捷键标准。pi-star 应：

- 共享层的纯键盘决策（Composer、菜单/弹窗/列表的通用行为、IME/布局工具）尽量与 pi-web 同源，
  能回流的修复优先抽成纯函数；
- 桌面专属的命令注册表、键位 preset、主视图/Dock/标签快捷键、原生菜单桥接放在 pi-star 独立层；
- 保留浏览器模式的安全默认：`!isDesktop()` 时继续使用 Web 键位（含 `Ctrl+Alt+N`）；
  `isDesktop()` 时使用桌面原生键位。

---

## Goals / Non-Goals

### Goals

- 建立单一命令注册表与纯函数解析器，让所有快捷键、菜单提示、命令面板、帮助、设置与文档同源。
- 桌面端采用平台原生键位与 macOS 菜单，高频动作可盲操；同时不改坏浏览器模式与 pi-web 同步面。
- 明确作用域优先级与终端/编辑器/输入法/布局边界，做到不误触、不抢终端键、不破坏 IME。
- 提供多种快速查看与查找方式：命令面板、快捷键帮助、Settings › Shortcuts、菜单/tooltip、
  `aria-keyshortcuts`、用户文档与按按键反查表。
- 支持用户覆盖键位、冲突检测与重置；纯逻辑可单测，关键路径可 e2e。

### Non-Goals

- 不做应用未聚焦时也生效的系统级 global hotkey，不新增 `tauri-plugin-global-shortcut`。
- 不做跨设备键位云同步或键位方案分享。
- 不扩大到 pi-web 仓库改动；不做快捷键主题/宏/脚本能力。
- 不把终端模拟器按键全部纳入应用命令；终端仍以透传为默认。
- 不在本提案阶段实现代码。

---

## Decisions

### 1. 单一命令源与模块划分

新增 `ui/src/lib/shortcuts/` 纯逻辑目录（新文件使用 `.ts` + 测试 `.test.mjs`，与现有前端测试方式一致）：

| 模块 | 职责 |
| --- | --- |
| `types.ts` | `CommandId`、`Platform`、`ShortcutScope`、`CommandDefinition`、`Keybinding`、`ShortcutContext`、`ResolvedCommand` 等类型 |
| `match.ts` | 把 `KeyboardEvent` 归一化为 chord：平台 Mod、`key` 与 `code`、dead key、AltGr 拒绝、IME/组合输入保护 |
| `keycap.ts` | 平台键帽显示（`⌘N` / `Ctrl+N`）、`aria-keyshortcuts` 格式化、chord 解析/序列化 |
| `registry.ts` | 命令元数据：ID、i18n 标签 key、分类、别名/搜索关键词、默认键位（按平台）、作用域条件、`allowInTerminal`、是否页面拥有/原生锁定 |
| `resolver.ts` | 纯函数：输入事件快照 + 上下文 + 覆盖表 → 命中命令或跳过原因 |
| `overrides.ts` | 本地键位覆盖读写、规范化、同作用域冲突检测、重置 |
| `defaults.ts` | 桌面与 Web 两套默认键位 preset，区分平台 |

React 接入层：

- `ShortcutProvider` / `useShortcuts`：维护当前上下文快照（活动视图、焦点区域、模态/菜单栈、
  输入法状态等），只挂**一个** window 级 keydown 监听；
- 组件通过 `registerCommandHandler(id, handler)` 注册处理函数（或由命令总线持有 handler 表），
  避免通过多层 props 传递；命令处理器可读取最新 state，不导致按键时重渲染整个 App；
- 命令解析命中后若 handler 不存在或 `enabled()` 返回 false，则不执行并返回跳过原因，供测试与
  帮助面板展示“不可用原因”。

**每个语义动作只有一个命令 ID**。菜单项、按钮 tooltip、快捷键帮助、命令面板、Settings 和
`docs/keyboard-shortcuts.md` 都从注册表派生，禁止另写一份键位表（文档生成或由测试校验同步）。

### 2. 作用域与优先级

解析优先级从高到低固定为：

```
模态弹窗 / 顶层菜单（capture 阶段自行处理并 preventDefault）
  > 聚焦组件（菜单、列表、输入框、编辑器、终端）
  > 工作区（文件 / 终端 / 预览 / Diff 的标签条与内容）
  > 应用全局
```

- 现有的菜单、堆叠弹窗、Settings 等继续在 capture 阶段或组件内处理并 `preventDefault()` /
  `stopPropagation()`；全局 dispatcher 监听 window 冒泡阶段，看到 `defaultPrevented` 直接返回，
  不改变现有 Esc 分层行为。
- 输入框、`contenteditable`、组合输入、xterm 是明确的边界上下文；不靠临时 `tagName` 判断，
  由上下文快照 + `isTextEntry(target)` 纯函数判定。
- 同一个 chord 在重叠作用域内至多绑定一个命令；默认键位在注册时做冲突检查（测试保证），
  用户覆盖也走同一检查。

### 3. 按键匹配：平台、布局、AltGr、dead key、IME

- **Mod 映射**：macOS 为 `metaKey`（Command）；Windows/Linux 为 `ctrlKey`。
- **布局优先**：字母键按 `event.key` 匹配，跟随用户键盘布局（Dvorak/AZERTY 等）。
- **dead key 回退**：macOS `Option` 作为字符输入修饰键，例如美式/ABC/英式键盘的 `Option+N`
  报 `key === "Dead"` 且 `ctrlKey/altKey` 完好；此时允许用 `code`（如 `KeyN`）回退匹配，沿用
  `isNewSessionShortcut` 的既有处理。
- **AltGr 拒绝**：Windows 把 AltGr 报成 `Ctrl+Alt`；当组合产生了字符（`key` 为可打印非 ASCII
  字符，如波兰布局 AltGr+N 为 `ń`），必须视为用户输入而不是快捷键。**Windows/Linux 不新增
  `Ctrl+Alt+字母` 组合**；现有 `Ctrl+Alt+N` 只作为 Web 模式/过渡别名。
- **IME 保护**：所有全局与菜单按键匹配都检查 `isComposing`、`keyCode === 229`；Composer 继续
  保留 `compositionend` 后 100ms 的 Enter 宽限。`PopupMenu` 等菜单的 Esc 必须补上 IME 检查。
- **`Mod+/` 的上下文排除**：快捷键帮助在输入框与编辑器（`textarea`、`input`、`contenteditable`、
  CodeMirror、`FileTextEditor`）中都不抢键，避免与编辑器注释切换习惯冲突；采用 `Mod+/` 而非
  裸 `?`。
- **Shift/重复键**：`event.repeat` 默认不重复触发一次性命令（列表导航类命令可显式声明允许）。
- 匹配与格式化逻辑全部纯函数化，单测覆盖 mac / windows / linux / web 四组平台与特殊布局用例。

### 4. 平台预设：桌面原生 vs Web 安全

- **桌面 preset（`isDesktop()`）**：使用原生 `Mod` 键位；`Mod+N` 新建会话、`Mod+O` 打开项目、
  `Mod+P` 快速打开、`Mod+Shift+P` 命令面板、`Mod+,` 设置、`Mod+1…6` 主视图等。桌面端旧
  `Ctrl+Alt+N` 可保留一个隐藏过渡别名（不出现在菜单/帮助/文档中），待后续版本移除。
- **Web preset（`!isDesktop()`，并与 pi-web 兼容）**：继续使用 `Ctrl+Alt+N` 等浏览器安全键位；
  不启用桌面专属全局键（避免与浏览器保留键冲突）。
- **键帽显示**：macOS `⌘N` / `⌥⌘I` / `⇧⌘P`，Windows/Linux `Ctrl+N` / `Alt+...`，Web 按当前平台
  显示 `Ctrl/Cmd`；所有用户可见键位提示由 `keycap` 输出，不再硬编码 `"Ctrl/Cmd+Enter"`。
- `desktopPlatform()` / `isDesktop()` 继续复用 `ui/src/lib/desktop.ts` 的只读桥，不引入
  `@tauri-apps/api` 到页面 bundle。

### 5. 终端、编辑器与输入框的边界

- **终端**：xterm 默认透传所有按键；现有 `attachCustomKeyEventHandler` 只保留复制/粘贴例外
  （`Ctrl/Cmd+V`；有选区时 `Ctrl/Cmd+C`）。应用命令由注册表的终端策略控制：
  - `allow`：终端焦点下仍可触发（`Mod+Shift+P` 命令面板、`F6`/`Shift+F6` 焦点区域、
    `Mod+1…6` 主视图、`Ctrl+Tab`/`Ctrl+Shift+Tab`、`Mod+Shift+T` 重开标签）；
  - `mod-only`：仅当主修饰键是 macOS 的 `⌘` 时触发，Windows/Linux 的 `Ctrl` 组合透传给 PTY
    （`Mod+/` 帮助、`Mod+W` 关闭标签、`Mod+T` 新建标签、`Mod+F` 视图查找）；
  - `block`：终端焦点下总是透传（`Mod+N`、`Mod+O`、`Mod+P`、`Mod+B`、`Mod+Shift+B`、
    `Mod+,`、`Esc` 等）。
- Windows/Linux 下终端焦点时不得抢占 shell/readline 高频键：`Ctrl+A/E/N/P/O/T/U/W/K/L/F/B/J/R/D`
  等（都在上述 `block`/`mod-only` 中，`Ctrl+T`/`Ctrl+W` 不得作为终端新建/关闭标签的唯一键）。
- Windows/Linux 增加 `Ctrl+F4` 关闭当前工作区标签（VS Code/浏览器习惯），`Mod+T` 新建终端标签
  在终端焦点下仅在 macOS 生效；Windows/Linux 终端内通过菜单、命令面板或标签栏 `+` 新建。
- 需要跨终端通用的应用命令优先使用 `Ctrl+Shift+...` 或只在非终端作用域生效。macOS 的 `⌘`
  组合通常可以与终端共存。
- resolver 对终端下被排除的命令返回明确的跳过原因（`blocked-by-terminal` / `blocked-by-terminal-ctrl`）。
- **编辑器**：`Mod+S` 保存、`Mod+F` 查找、Tab/Shift+Tab 缩进、Esc 释放等由编辑器上下文优先；
  单字母快捷键不能在编辑区触发全局命令。
- **输入框**：编辑键、撤销、剪贴板、发送快捷键归输入框；全局单字母快捷键仅在菜单打开时存在，
  不作为全局键。
- 终端/编辑器/输入框上下文的条件与排除原因要可测试：resolver 对“终端焦点下命中被排除命令”
  返回明确跳过原因（如 `blocked-by-terminal`），而不是静默。

### 6. 默认键位表（P0 设计基线）

`⌘` 表示 macOS Command，Windows/Linux 对应 `Ctrl`。完整表格与反查表见
`shortcuts-reference.md`；此处列核心默认集：

| 动作 | macOS | Windows/Linux | 作用域 / 备注 |
| --- | --- | --- | --- |
| 新建会话 | `⌘N` | `Ctrl+N` | 桌面全局；Web 保留 `Ctrl+Alt+N` |
| 打开/创建项目 | `⌘O` | `Ctrl+O` | 全局 |
| 快速打开（文件/会话） | `⌘P` | `Ctrl+P` | 非终端；按当前视图决定排序优先级 |
| 命令面板 | `⇧⌘P` | `Ctrl+Shift+P` | 全局，模态框除外 |
| 设置 | `⌘,` | `Ctrl+,` | 全局，模态框除外 |
| 主视图切换 | `⌘1…⌘6` | `Ctrl+1…6` | Chat / Trace / Code / Diff / Terminal / Preview |
| 开关左侧栏 | `⌘B` | `Ctrl+B` | 非终端、非输入框 |
| 开关右侧 Dock | `⇧⌘B` | `Ctrl+Shift+B` | 非终端、非输入框 |
| 下一个/上一个标签 | `Ctrl+Tab` / `Ctrl+Shift+Tab` | 同左 | 有标签的当前工作区；终端可保留该习惯 |
| 关闭当前标签 | `⌘W` | `Ctrl+W` / `Ctrl+F4` | 当前工作区有可关闭标签时；无标签时不生效（不做关窗回退） |
| 关闭窗口 | `⇧⌘W` | `Ctrl+Shift+W` | 原生菜单/系统级；仍走现有退出确认 |
| 新建标签 | `⌘T` | `Ctrl+T` | 上下文：终端/预览/Diff 工作区；Chat 下不绑定 |
| 重开关闭的标签 | `⇧⌘T` | `Ctrl+Shift+T` | 工作区 |
| 当前视图内查找 | `⌘F` | `Ctrl+F` | 编辑器/文件/Diff/预览；Chat 视图不绑定（no-op）；终端透传 |
| 下一/上一焦点区域 | `F6` / `Shift+F6` | 同左 | 侧边栏 → Chat → 代码/终端 → Dock；终端安全 |
| 停止运行中的 Agent | `Esc` | `Esc` | 保持现有分层：菜单/弹窗/输入框优先 |
| 保存文件 | `⌘S` | `Ctrl+S` | 编辑器（现有行为纳入注册表） |
| 选中行加入聊天 | `⌘I` | `Ctrl+I` | 文件查看器（现有行为，保持局部） |
| 引用选中文本 | `Q` | `Q` | 仅选中文本弹层内，局部单键 |
| 快捷键帮助 | `⌘/` | `Ctrl+/` | 全局，输入框与编辑器内不抢（避免与注释键冲突）；不采用裸 `?` |
| 退出应用 | `⌘Q` | 菜单 / `Alt+F4` | 交给原生壳与现有 `quit.rs` |

补充约定：

- `Mod+W` 与 `Mod+Shift+W` 的分工遵循常见桌面编辑器习惯：前者关工作区标签，后者关窗口；
  macOS 原生菜单的“关闭窗口”使用 `Shift+Cmd+W`，不占用页面 `Cmd+W`。没有可关闭标签时
  `Mod+W` 为空操作，不回退到关窗（避免在 Chat 视图误关窗）。
- `Mod+T` 仅在终端/预览/Diff 工作区生效，Chat 视图不绑定；Windows/Linux 的
  `Ctrl+T`/`Ctrl+W` 在终端焦点下透传给 shell，终端标签使用标签栏、菜单/命令面板或
  `Ctrl+F4`（关闭）。
- 不绑定 `F5` / `Mod+R` 刷新；调试构建的开发工具快捷键不入发布键位表。
- 缩放（`Mod+=`/`Mod+-`/`Mod+0`）、全屏、最小化由 WebView/操作系统或 macOS 原生菜单提供，
  不进入页面快捷键表（原生菜单使用标准 role）。
- 浏览器/PWA 模式不使用 `Mod+N` 等浏览器保留键，继续使用 Web preset（仅 `Ctrl+Alt+N` 与
  `Esc` 等安全键位）；帮助/设置中说明 Web 模式不保证完整快捷键集。

### 7. 原生菜单与桌面壳协作

- **macOS**：必须提供原生应用菜单，包含 App 菜单（About / Settings / Hide / Quit）、Edit 菜单
  （撤销/重做/剪切/复制/粘贴/全选等标准 role）、View（主视图、侧栏/Dock、全屏/缩放等）、
  Window（最小化/关闭窗口）、Help（快捷键帮助、文档链接）。这是 macOS 上 `Cmd+Q`、`Cmd+C/V`
  与菜单可发现性的正确姿势。
- **Windows/Linux**：保留 pi-star 自定义顶栏视觉，不强行增加原生菜单栏；页面 dispatcher 拥有
  快捷键，命令面板与快捷键帮助提供可发现性；系统级 `Alt+F4` 与关闭按钮继续走现有
  `quit.rs` / `window.rs` 守卫。若未来要加原生菜单栏，必须遵守同一 owner 规则。
- **单一 owner 原则**：每个 chord 只能由原生 accelerator 或页面 dispatcher 之一拥有；同一命令
  共享同一个 `CommandId`，不得双触发。macOS 原生菜单负责系统 role 与少量应用级命令（新建会话、
  打开项目、设置、命令面板、快捷键帮助、主视图切换、侧栏/Dock、关闭窗口），上下文命令（标签、
  编辑器、终端、菜单）仍由页面拥有。
- **命令派发桥**：原生菜单事件由 Rust 侧调用主 WebView 的 `eval` 派发一个只携带命令 ID 的
  自定义事件（例如 `pi-star:command`），前端 `ShortcutProvider` 监听后走同一 dispatcher；
  不新增或扩大主窗口 Tauri IPC/ACL，不暴露任意 invoke 能力。
- **macOS Edit 菜单与终端复制粘贴**：Edit 菜单使用标准 role 时，`Cmd+C/V` accelerator 可能在
  webview keydown 之前被 NSMenu 消费，影响 xterm 选区复制/粘贴。实现必须在 macOS 实机验证
  “终端有选区 `Cmd+C` 复制”和“终端 `Cmd+V` 粘贴到 xterm”；若 role 拦截页面事件，则改用命令桥
  交给页面处理（不走任意 invoke），测试覆盖后再合并。
- **弹窗窗口**（`window.open` 创建的同源窗口）不注册全局快捷键；`SessionChatPanel` 等复用
  `ChatWindow` 的嵌入面板不抢全局快捷键（沿用 pi-web 的“面板模式不抢全局键”语义）。
- **退出/关窗**：`Cmd+Q` / 关闭窗口的会话运行确认继续由现有壳逻辑处理，快捷键系统只负责把命令
  交给同一动作，不绕过 `quit.rs`。

### 8. 可发现与可查找（重点）

快捷键必须 “记得住、找得到、查得快”。提供 5 条互补路径：

1. **菜单与 tooltip**：桌面菜单、App 内菜单、按钮 tooltip、`aria-keyshortcuts` 显示统一平台
   键帽；菜单项显示其快捷键；`PopupMenu` 与 `SidebarMenu` 一致支持 `shortcut` 字母激活。
2. **命令面板（`Mod+Shift+P`）**：按分类列出所有命令；搜索范围包含本地化标签、英文别名、
   关键词和键位字符串；显示平台键帽、禁用原因；Enter 执行。它也是没有默认键位的动作的入口。
3. **快捷键帮助（`Mod+/`）**：浮层，顶部搜索框；按类别（全局/会话/视图/标签/聊天/文件/终端/
   菜单）分组；可按动作名或键位查找；提供一个“按下组合键反查”模式（焦点在帮助内且未输入搜索词
   时，按下组合键高亮匹配命令）。所有条目来自注册表，只读（编辑去 Settings）。
4. **Settings › Shortcuts**：可搜索/筛选/按分类浏览；支持修改、冲突提示、重置；显示命令所属
   作用域与是否原生锁定。与帮助共用同一列表组件或数据源。
5. **文档**：
   - 用户文档 `docs/keyboard-shortcuts.md`（主英文）与 `docs/keyboard-shortcuts.zh-CN.md`：
     按场景分组，列 Mac / Win-Linux 键位、作用域与说明；附“按按键反查”表与“终端保留键/冲突
     规则”；由脚本生成或由测试校验与注册表键位一致，避免过期。
   - 本变更的 `shortcuts-reference.md`：设计/实现基线，分“现状”“规划目标”“反查表”，方便当前
     立即查阅与评审。

### 9. 用户覆盖、冲突与持久化

- 覆盖按 `CommandId` 存储，使用规范化 chord 字符串；存储键建议 `pi-star:shortcut-overrides`
  （localStorage，桌面与浏览器共用，符合现有偏好存储方式）。
- 保存前做规范化、合法性校验与冲突检测：同一作用域（或作用域重叠）内同一 chord 只能绑定一个
  命令；冲突时拒绝保存并说明与哪个命令冲突；允许用户显式确认覆盖时清除对方绑定（可选交互）。
- 支持单条重置与全部恢复默认；未知/损坏的覆盖数据忽略并回退默认；平台不匹配的默认键位回退到
  该平台定义。
- 原生菜单拥有的系统/应用级命令在首版标记为“原生锁定，不可改”（设置页显示原因）；页面拥有的
  上下文/工作区命令可覆盖。该锁定只在 macOS 桌面 preset 生效（Windows/Linux 由页面拥有，仍可
  覆盖），设置页必须明确标注锁定范围，避免“可定制”与实际落差。后续如需连原生菜单键位也可改，
  再扩展窄接口同步壳菜单，不在本变更内。

### 10. 现有行为的对齐与修复

- **Composer**：从 pi-web 移植 `lib/composer-keys.ts` 及其测试，替换 `ChatInput.tsx` 的内联
  `handleKeyDown`；保留 pi-star 本地差异（如 enter send 模式实现）并补齐参数补全、extension UI
  打开/等待态的优先级测试。这是与 pi-web 共享层最值得回流/同步的一块。
- **菜单**：
  - `PopupMenu.jsx` 的 `shortcut` 字母改为真正激活对应项（复用 `findSidebarMenuShortcut` 或抽出
    到共享纯函数）；补 `isComposing` / `keyCode 229` 保护；Escape/Home/End 行为与 `SidebarMenu`
    对齐；
  - `ContextMenuProvider` / `FileExplorer` 中需要字母快捷键的菜单项补上 `shortcut` 字段；
  - `SidebarMenu` 保持 pi-web 行为不变，避免扩大同步冲突。
- **Tablist**：`MainViewTabs` 补齐 `role="tab"` 的 roving `tabIndex` 与左右/Home/End 方向键；
  `TerminalWorkspace` 标签补齐方向键/Home/End；`TabBar` / `PreviewTabStrip` 已具备的保持。
- **Esc 分层**：继续使用 `lib/stacked-dialog.ts` 的 capture 逻辑；全局 dispatcher 检查
  `defaultPrevented`；新增的顶层浮层（命令面板、快捷键帮助、Settings 子页）使用同一栈协议。
- **已有局部键位不回归**：`Q` 引用、`Mod+I` 行引用、`Mod+S` 保存、Trace 键盘导航、分割条方向键、
  对话框焦点归还保持不变并纳入快捷键参考文档的“上下文快捷键”清单。

### 11. 与 pi-web 的同步策略

- 纯键盘决策修正优先以可回流的形式放在共享组件/纯模块（如传递 `composer-keys`、`PopupMenu`
  字母激活与 IME 修复、tablist roving tabindex 修复）；
- 桌面专属层（`lib/shortcuts/*`、桌面 preset、原生菜单桥接、命令面板/帮助页、`docs/keyboard-shortcuts*`）
  只在 pi-star 本地新增；
- 修改共享组件时，把 pi-star 本地差异限定在最小范围，遵循 `docs/upstream-pi-web.md` 的移植说明
  与 i18n 按 key 合并的既有规则；不为了快捷键去重写 pi-web 已有的 `.tsx` 组件结构。

---

## Risks / Trade-offs

- **[桌面与 Web 键位分叉导致行为不一致]** → 用同一命令 ID + 平台 preset 表达差异；Web 默认键位
  单独测试锁定，桌面键位表与参考文档统一生成；帮助/设置中明确当前模式。
- **[原生菜单 accelerator 与页面 keydown 双触发]** → 严格单一 owner：原生菜单拥有项通过命令桥
  调页面 dispatcher，页面不再重复监听该 chord 的系统级命令；集成测试断言只执行一次。
- **[终端按键被全局命令抢走]** → 默认 deny + `allowInTerminal` 白名单 + Windows/Linux 保留键
  清单；resolver 单测 + 终端 e2e 验证 `Ctrl+C/K/W/L/F` 仍到达 PTY。
- **[IME 组合输入被快捷键打断]** → 全局/菜单统一组合保护与 `keyCode 229`；Composer 保留 100ms
  compositionend 宽限；中/日/韩输入法用例覆盖。
- **[本地菜单系统继续分叉]** → 只做最小对齐修复（shortcut 激活、IME），不重写为统一菜单组件；
  在 `docs/agents/shortcuts.md` 记录两边边界，后续由 pi-web 同步或单独变更收敛。
- **[原生菜单键位不可自定义造成预期落差]** → 设置页明确标注“原生锁定”与原因；页面命令全部
  可改；后续可按需加窄接口同步菜单，不提前扩大 ACL。
- **[注册表/文档/帮助不一致]** → 参考文档与用户文档由注册表生成或由单测检查键位集合一致；
  禁止手写第二份默认键位。

---

## Testing Strategy

- **纯逻辑单测**：`match`（平台/布局/dead key/AltGr/IME/repeat）、`keycap`（显示/aria）、
  `resolver`（作用域优先级、终端/输入框排除、模态阻断、disabled 原因）、`overrides`（规范化、
  冲突、重置、损坏数据回退）、默认注册表无同作用域冲突。
- **共享层单测**：移植的 `composer-keys` 全套用例；`PopupMenu` 字母激活/Esc IME；tablist 方向键。
- **文档一致性**：生成或校验 `docs/keyboard-shortcuts*.md` 与注册表默认键位/作用域/状态一致；
  校验 `shortcuts-reference.md` 的规划表与 `defaults.ts` 一致（实现后）。
- **e2e**：`Esc` 关闭分层（命令面板/弹窗/菜单/输入框/终端/Agent 运行）、`Mod+N`（桌面）与
  `Ctrl+Alt+N`（Web）、主视图切换、侧栏/Dock 开关、标签切换/关闭、F6 焦点切换、命令面板执行、
  快捷键帮助搜索与按键反查、终端 `Ctrl+C/K/W` 透传与复制粘贴、IME Enter 不误发。
- **手工矩阵**：macOS / Windows / Linux 桌面壳 + 浏览器页面各走一遍核心键位；验证原生菜单显示、
  键帽符号、终端、输入法、关闭窗口确认。

## 评审结论（实现前已确认）

1. **`Mod+T` 在 Chat 视图不绑定**：确认，不绑定；新建会话使用 `Mod+N`。
2. **`Mod+W` 无标签时**：确认保持 no-op，不回退关窗；关窗使用 `Mod+Shift+W` 或系统关闭按钮。
3. **快捷键帮助键**：采用 `Mod+/`（Slack/Discord 习惯），不采用裸 `?`；在输入框与编辑器中不抢键。
4. **Windows/Linux 原生菜单栏**：不新增原生菜单栏，保留自定义顶栏 + 命令面板/快捷键帮助。
5. **首版覆盖导入/导出**：不做，仅本地覆盖 + 重置；原生锁定只在 macOS 桌面 preset 生效。
6. **终端策略**：显式 `allow` / `mod-only` / `block` 三档，白名单与保留键见第 5 节。
7. **Zoom/全屏/最小化**：由 WebView/操作系统或 macOS 原生菜单提供，不占用页面快捷键。
8. **Chat 的 `Mod+F`**：不绑定（no-op），查找只作用于编辑器/文件/Diff/预览；终端透传。
