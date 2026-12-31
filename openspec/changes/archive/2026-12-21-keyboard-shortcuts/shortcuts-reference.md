# 快捷键快速参考（设计基线）

> 本文件是 `keyboard-shortcuts` 变更的快速查阅与评审基线。
> 实现完成后，用户文档以 `docs/keyboard-shortcuts.md` / `docs/keyboard-shortcuts.zh-CN.md` 为准，
> 应用内以命令面板、快捷键帮助（`Mod+/`）与 Settings › Shortcuts 为准；三者都必须由同一命令
> 注册表生成或由测试校验一致。

## 怎么读

- `⌘` = macOS Command；`Ctrl` = Windows/Linux Control；`Mod` = 当前平台的主修饰键。
- `⇧` = Shift，`⌥` = Option/Alt。
- **状态**：`现状` = 当前代码已实现；`新增` = 本变更规划；`调整` = 现有行为迁移或修正。
- **作用域**：未标注为全局；`非终端` 表示终端焦点下不触发；`工作区` 指文件/Diff/终端/预览标签。
- 桌面端与浏览器端默认键位不同：桌面端使用原生 `Mod` 键位；浏览器模式保留 Web 安全键位
  （如 `Ctrl+Alt+N`），完整规则见 `design.md` 第 4 节。

## 一、桌面默认键位（规划 P0）

### 全局与项目

| 动作 | macOS | Windows/Linux | 状态 | 作用域 / 说明 |
| --- | --- | --- | --- | --- |
| 新建会话 | `⌘N` | `Ctrl+N` | 新增（桌面） | 浏览器模式仍为 `Ctrl+Alt+N`（现状） |
| 打开/创建项目 | `⌘O` | `Ctrl+O` | 新增 | 全局 |
| 快速打开（文件/会话） | `⌘P` | `Ctrl+P` | 新增 | 非终端；按当前视图决定排序优先级 |
| 命令面板 | `⇧⌘P` | `Ctrl+Shift+P` | 新增 | 全局，模态框除外 |
| 设置 | `⌘,` | `Ctrl+,` | 新增 | 全局，模态框除外 |
| 快捷键帮助 | `⌘/` | `Ctrl+/` | 新增 | 全局，输入框与编辑器内不抢；不采用裸 `?` |
| 退出应用 | `⌘Q` | 菜单 / `Alt+F4` | 现状（壳） | 由原生壳与 `quit.rs` 处理，不经页面快捷键 |
| 关闭窗口 | `⇧⌘W` | `Ctrl+Shift+W` | 新增（壳） | 原生菜单/系统级；仍走关窗确认 |
| 关闭当前标签 | `⌘W` | `Ctrl+W` / `Ctrl+F4` | 新增 | 仅当前工作区有可关闭标签时；无标签时 no-op，不回退关窗 |
| 重新打开关闭的标签 | `⇧⌘T` | `Ctrl+Shift+T` | 新增 | 工作区 |
| 新建标签 | `⌘T` | `Ctrl+T` | 新增 | 上下文：终端/预览/Diff 工作区；Chat 下不绑定 |

### 视图与面板

| 动作 | macOS | Windows/Linux | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 切换到 Chat | `⌘1` | `Ctrl+1` | 新增 | 主视图第 1 项 |
| 切换到 Trace | `⌘2` | `Ctrl+2` | 新增 | 主视图第 2 项 |
| 切换到 Code | `⌘3` | `Ctrl+3` | 新增 | 主视图第 3 项 |
| 切换到 Diff（Git） | `⌘4` | `Ctrl+4` | 新增 | 主视图第 4 项 |
| 切换到 Terminal | `⌘5` | `Ctrl+5` | 新增 | 主视图第 5 项 |
| 切换到 Preview | `⌘6` | `Ctrl+6` | 新增 | 主视图第 6 项 |
| 抓取预览 | `⌘⇧S`（`Mod+Shift+S`） | `Ctrl+Shift+S` | 新增 | 仅桌面；截取当前可见 Web 预览；焦点在跨源预览 iframe 内时用工具栏按钮；浏览器无绑定 |
| 开关左侧栏 | `⌘B` | `Ctrl+B` | 新增 | 非终端、非输入框 |
| 开关右侧 Dock | `⇧⌘B` | `Ctrl+Shift+B` | 新增 | 非终端、非输入框 |
| 下一个焦点区域 | `F6` | `F6` | 新增 | 侧边栏 → Chat → 代码/终端 → Dock，终端安全 |
| 上一个焦点区域 | `⇧F6` | `Shift+F6` | 新增 | 反向循环 |
| 当前视图内查找 | `⌘F` | `Ctrl+F` | 新增 | 编辑器/文件/Diff/预览；Chat 视图 no-op；终端透传 |
| 下一个标签 | `Ctrl+Tab` | `Ctrl+Tab` | 新增 | 当前有标签的工作区 |
| 上一个标签 | `Ctrl+Shift+Tab` | `Ctrl+Shift+Tab` | 新增 | 当前有标签的工作区 |

### 聊天与 Agent

| 动作 | 快捷键 | 状态 | 说明 |
| --- | --- | --- | --- |
| 停止运行中的 Agent | `Esc` | 现状 | 菜单/弹窗/输入框优先；全局 Esc 仅在无更近处理器时生效 |
| 发送消息 | `Enter`（桌面默认）或 `Mod+Enter`（选择了 Ctrl/Cmd+Enter 模式） | 现状 | 见 `Settings › General` 发送模式；手机默认 `Ctrl/Cmd+Enter` |
| 换行 | `Shift+Enter` | 现状 | 与发送模式无关 |
| 流式中发送 follow-up | `Alt/Option+Enter`（`Mod+Enter` 模式下为 `Mod+Alt+Enter`） | 现状 | 普通发送在流式中为 steer |
| 打开输入历史 | 空草稿时 `ArrowUp` | 现状 | 仅非流式且有历史时 |
| 菜单确认 / 补全 | 上/下/左/右方向键、`Tab`、`Enter`、`Esc` | 现状 | slash（四向）、@ 文件、# 会话、历史菜单按优先级接管 |
| 引用选中文本 | `Q` | 现状 | 仅在选中文本弹层出现时、且焦点不在输入区域 |

### 编辑器与文件

| 动作 | macOS | Windows/Linux | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 保存文件 | `⌘S` | `Ctrl+S` | 现状 | 仅 `FileTextEditor` 聚焦时 |
| 将选中行加入聊天 | `⌘I` | `Ctrl+I` | 现状 | 仅 `FileViewer` 源码模式且有行选区 |
| 缩进 / 反向缩进 | `Tab` / `Shift+Tab` | 同左 | 现状 | 文件文本编辑器 |
| 退出编辑 / 释放标签 | `Esc` | `Esc` | 现状 | 文件文本编辑器 |
| 文件树/会话菜单 | 菜单内字母（如重命名 `R`、删除 `D`、新建文件夹 `N`） | 同左 | 现状 / 调整 | `SidebarMenu` 已支持；`PopupMenu` 需补齐字母激活与 IME |
| 右键菜单（键盘打开） | `Shift+F10` / ContextMenu 键 | 同左 | 现状 | 焦点在支持菜单的元素上时 |
| 菜单内导航 | 上下/Home/End、`Enter`/空格、`Esc`、首字母跳转 | 同左 | 现状 | 各菜单统一按 `design.md` 第 10 节对齐 |

### 终端

| 动作 | 快捷键 | 状态 | 说明 |
| --- | --- | --- | --- |
| 终端复制 | `Mod+C`（有选区时） | 现状 | 无选区时按键传给 PTY |
| 终端粘贴 | `Mod+V` | 现状 | 由应用粘贴到 xterm |
| 其余终端按键 | 透传给 PTY | 现状/原则 | 终端焦点下不触发未声明 `allowInTerminal` 的应用命令 |

**终端策略**（实现基线）：

- **始终可用（`allow`）**：命令面板 `Mod+Shift+P`、`F6`/`Shift+F6`、主视图 `Mod+1…6`、
  `Ctrl+Tab`/`Ctrl+Shift+Tab`、`Mod+Shift+T`。
- **仅 macOS `⌘` 可用（`mod-only`）**：帮助 `Mod+/`、关闭标签 `Mod+W`、新建标签 `Mod+T`、
  视图查找 `Mod+F`；Windows/Linux 的 `Ctrl` 组合透传给 PTY。
- **始终透传（`block`）**：`Mod+N`、`Mod+O`、`Mod+P`、`Mod+B`、`Mod+Shift+B`、`Mod+,`、`Esc` 等。

**终端保留/慎用键（Windows/Linux）**：`Ctrl+A/E/N/P/O/T/U/W/K/L/F/B/J/R/D` 等 shell/readline
常用键不得被全局快捷键抢占；`Ctrl+T`/`Ctrl+W` 不作为终端焦点下新建/关闭标签的唯一键，关闭标签
另提供 `Ctrl+F4`（终端内新建标签用标签栏 `+`、菜单或命令面板）；跨终端可用的应用命令优先使用
`Ctrl+Shift+...` 或仅在非终端作用域生效。

### 列表、标签与弹窗中的上下文键

| 场景 | 键位 | 状态 |
| --- | --- | --- |
| TabBar / 预览标签 | `←/→`、`Home/End` 切换，`Enter`/空格激活 | 现状 |
| Trace 列表 | `↑/↓`、`PageUp/PageDown`、`Home/End` 选择，`Esc` 关详情 | 现状 |
| 可拖拽分割条 | `←/→` 或 `↑/↓` 调整，`Home/End` 到端点，`Enter`/双击重置 | 现状 |
| 堆叠弹窗 / Settings / 图片 / Mermaid | `Esc` 只关闭最上层；输入法组合中不关闭 | 现状 |
| MainViewTabs | 补充 `←/→`、`Home/End` roving tabindex | 调整（待实现） |
| 终端工作区标签 | 补充 `←/→`、`Home/End` 切换 | 调整（待实现） |
| 模型列表 | `Alt+↑/↓` 移动条目 | 现状 |

**补充约定**

- 缩放（`Mod+=`/`Mod+-`/`Mod+0`）、全屏、最小化由 WebView/操作系统或 macOS 原生菜单提供，
  不进入页面快捷键表。
- `Mod+W` 无标签时为空操作，不回退关闭窗口；关窗使用 `Mod+Shift+W` 或系统关闭按钮。
- `Mod+F` 在 Chat 视图不绑定（no-op）。
- `Mod+/` 在输入框与编辑器内不抢键。
- Web 模式（浏览器/PWA）只保留 `Ctrl+Alt+N`、`Esc` 等安全键位，不保证完整快捷键集。

## 二、现状专用（Web / 旧别名）

| 快捷键 | 状态 | 说明 |
| --- | --- | --- |
| `Ctrl+Alt+N` | 现状（Web）/ 隐藏别名（桌面过渡） | 浏览器模式新建会话；桌面端不再作为主键位 |
| `Q` 引用 | 现状 | 局部键，不进入全局注册表 |
| `Mod+I` 行引用、`Mod+S` 保存 | 现状 | 局部/上下文命令，纳入命令表供帮助与设置展示 |

## 三、按按键反查（规划桌面键位）

| 按键（macOS / Win-Linux） | 动作 |
| --- | --- |
| `⌘N` / `Ctrl+N` | 新建会话 |
| `⌘O` / `Ctrl+O` | 打开/创建项目 |
| `⌘P` / `Ctrl+P` | 快速打开（文件/会话） |
| `⇧⌘P` / `Ctrl+Shift+P` | 命令面板 |
| `⌘,` / `Ctrl+,` | 设置 |
| `⌘/` / `Ctrl+/` | 快捷键帮助（输入框/编辑器内不抢） |
| `⌘1…⌘6` / `Ctrl+1…6` | 切换主视图（Chat / Trace / Code / Diff / Terminal / Preview） |
| `⌘⇧S` / `Ctrl+Shift+S` | 抓取当前可见 Web 预览（仅桌面） |
| `⌘B` / `Ctrl+B` | 开关左侧栏 |
| `⇧⌘B` / `Ctrl+Shift+B` | 开关右侧 Dock |
| `⌘F` / `Ctrl+F` | 当前视图内查找 |
| `⌘S` / `Ctrl+S` | 保存文件（编辑器内） |
| `⌘I` / `Ctrl+I` | 将选中行加入聊天（文件查看器） |
| `⌘W` / `Ctrl+W` / `Ctrl+F4` | 关闭当前工作区标签（无标签时 no-op） |
| `⇧⌘W` / `Ctrl+Shift+W` | 关闭窗口 |
| `⌘T` / `Ctrl+T` | 新建当前工作区标签（终端/预览/Diff；Chat 不绑定） |
| `⇧⌘T` / `Ctrl+Shift+T` | 重开关闭的标签 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 下一个 / 上一个标签 |
| `F6` / `⇧F6` | 下一 / 上一焦点区域 |
| `Esc` | 停止运行中的 Agent（无更近的菜单/弹窗/输入框时） |
| `Enter` / `⇧Enter` | 发送（默认模式）/ 换行 |
| `Mod+Enter` | 发送（Ctrl/Cmd+Enter 模式） |
| `Alt/Option+Enter` | 流式中 follow-up（`Mod+Enter` 模式下为 `Mod+Alt+Enter`） |
| `Q` | 引用选中文本（选中弹层内） |
| `Shift+F10` / ContextMenu | 键盘打开当前元素右键菜单 |
| `Shift+Tab` | 文本编辑器反向缩进 / 焦点反向 |

## 四、在哪里快速查找（实现后）

| 入口 | 适合查什么 |
| --- | --- |
| 命令面板 `⇧⌘P` / `Ctrl+Shift+P` | 输入动作名或关键词直接执行；也可查看命令键位与禁用原因 |
| 快捷键帮助 `⌘/` / `Ctrl+/` | 按分类浏览全部键位；搜索动作名/键位；支持“按下组合键反查” |
| Settings › Shortcuts | 搜索、筛选、修改键位、查看冲突与重置默认 |
| 菜单与 tooltip | 菜单项右侧显示当前平台键帽；按钮 hover 提示当前快捷键 |
| `docs/keyboard-shortcuts.md` + 中文版 | 完整文档；按场景分组并附按按键反查表与终端保留键说明 |
| 本文件 `openspec/changes/keyboard-shortcuts/shortcuts-reference.md` | 当前设计基线与现状/规划对照，评审与实现期间使用 |

> 文档生成/同步规则：实现后 `docs/keyboard-shortcuts*.md` 与本文件的规划键位必须与
> `ui/src/lib/shortcuts/defaults.ts` 保持一致；允许脚本生成为主，测试校验 `shortcuts-reference.md`
> 中的规划表与注册表一致。

## 五、评审结论（已确认）

1. `Mod+T` 在 Chat 视图不绑定。
2. `Mod+W` 无标签时 no-op，不回退关窗。
3. 快捷键帮助用 `Mod+/`，不用裸 `?`；输入框与编辑器内不抢。
4. Windows/Linux 不新增原生菜单栏，保留自定义顶栏 + 命令面板/帮助。
5. 首版覆盖只做本地存储 + 重置，不做导入/导出；macOS 原生锁定只在 macOS 桌面 preset 生效。
6. 终端采用 `allow` / `mod-only` / `block` 三档策略；Windows/Linux 增加 `Ctrl+F4` 关闭标签。
7. 缩放/全屏/最小化交给 WebView/OS/原生菜单，不占页面快捷键；Chat 的 `Mod+F` 为 no-op。
