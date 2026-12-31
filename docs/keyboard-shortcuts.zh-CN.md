# 快捷键

Pi Star 的快捷键来自一份统一的命令注册表，菜单、命令面板、快捷键帮助、Settings › Shortcuts
与本文档都从它派生。`Mod` 在 macOS 为 `⌘`，在 Windows/Linux 为 `Ctrl`；`Ctrl` 始终是物理
Control 键（例如 `Ctrl+Tab` 在 macOS 仍是 `Control+Tab`）。浏览器模式只启用 Web 安全键位
（`Ctrl+Alt+N` 新建会话、`Esc` 以及既有的编辑器/输入框按键）。

## 全局与项目

| 动作 | macOS | Windows/Linux | 说明 |
| --- | --- | --- | --- |
| 新建会话 | `⌘N` | `Ctrl+N` | 浏览器模式保留 `Ctrl+Alt+N` |
| 打开/创建项目 | `⌘O` | `Ctrl+O` | 打开文件夹选择器并在其中开始会话 |
| 快速打开 | `⌘P` | `Ctrl+P` | 搜索会话与项目文件 |
| 命令面板 | `⇧⌘P` | `Ctrl+Shift+P` | 搜索并执行所有命令 |
| 打开设置 | `⌘,` | `Ctrl+,` | |
| 快捷键帮助 | `⌘/` | `Ctrl+/` | 输入框与编辑器内不抢键 |
| 退出应用 | `⌘Q` | `Alt+F4` | 继续走现有退出确认 |

## 视图与面板

| 动作 | macOS | Windows/Linux | 说明 |
| --- | --- | --- | --- |
| 切换到 Chat | `⌘1` | `Ctrl+1` | |
| 切换到 Trace | `⌘2` | `Ctrl+2` | |
| 切换到 Code | `⌘3` | `Ctrl+3` | |
| 切换到 Diff | `⌘4` | `Ctrl+4` | |
| 切换到 Terminal | `⌘5` | `Ctrl+5` | |
| 切换到 Preview | `⌘6` | `Ctrl+6` | |
| 抓取预览 | `⌘⇧S`（`Mod+Shift+S`） | `Ctrl+Shift+S` | 仅桌面；截取当前可见的 Web 预览（可拖拽选区）。焦点在预览 iframe 内时请使用工具栏截图按钮；浏览器模式无绑定 |
| 开关左侧栏 | `⌘B` | `Ctrl+B` | 终端与输入框内不触发 |
| 开关右侧 Dock | `⇧⌘B` | `Ctrl+Shift+B` | 终端与输入框内不触发 |
| 下一个焦点区域 | `F6` | `F6` | 侧边栏 → 内容 → 右侧 Dock；终端内可用 |
| 上一个焦点区域 | `⇧F6` | `Shift+F6` | 反向循环；终端内可用 |
| 当前视图内查找 | `⌘F` | `Ctrl+F` | 编辑器/文件/Diff/预览；Chat 无操作；终端透传 |
| 关闭窗口 | `⇧⌘W` | `Ctrl+Shift+W` | 继续走现有关闭确认 |

## 标签

| 动作 | macOS | Windows/Linux | 说明 |
| --- | --- | --- | --- |
| 下一个标签 | `⌃Tab` | `Ctrl+Tab` | 当前工作区标签条 |
| 上一个标签 | `⌃⇧Tab` | `Ctrl+Shift+Tab` | |
| 新建标签 | `⌘T` | `Ctrl+T` | 上下文：终端/预览/Diff；Chat 视图不绑定 |
| 关闭当前标签 | `⌘W` | `Ctrl+W` / `Ctrl+F4` | 无标签时为空操作，不回退关窗 |
| 重新打开关闭的标签 | `⇧⌘T` | `Ctrl+Shift+T` | |

## 聊天与 Agent

| 动作 | 快捷键 | 说明 |
| --- | --- | --- |
| 停止运行中的 Agent | `Esc` | 菜单/弹窗/输入框优先 |
| 发送消息 | `Enter`（默认）或 `Mod+Enter` | 见 Settings › General 发送模式 |
| 换行 | `Shift+Enter` | |
| 流式中 follow-up | `Alt/Option+Enter`（`Mod+Enter` 模式下为 `Mod+Alt+Enter`） | 普通发送在流式中为 steer |
| 打开输入历史 | 空草稿时 `ArrowUp` | 仅非流式 |
| 菜单确认/补全 | 上/下/左/右方向键、`Tab`、`Enter`、`Esc` | slash / `@` / `#` / 历史菜单 |
| 引用选中文本 | `Q` | 仅选中弹层出现且焦点不在输入区域时 |

## 编辑器与文件

| 动作 | macOS | Windows/Linux | 说明 |
| --- | --- | --- | --- |
| 保存文件 | `⌘S` | `Ctrl+S` | 文件编辑器 |
| 将选中行加入聊天 | `⌘I` | `Ctrl+I` | 文件查看器源码模式且有行选区 |
| 缩进 / 反向缩进 | `Tab` / `Shift+Tab` | 同左 | 文件文本编辑器 |
| 退出编辑 / 释放标签 | `Esc` | `Esc` | 文件文本编辑器 |
| 键盘打开右键菜单 | `Shift+F10` / ContextMenu 键 | 同左 | 支持菜单的元素 |
| 菜单字母快捷键 | 菜单项字母（如重命名 `R`、删除 `D`、新建文件夹 `N`） | 同左 | `SidebarMenu` 与 `PopupMenu`；输入法组合中忽略 |

## 终端

终端焦点下默认把按键透传给 PTY。命令在注册表里声明三档终端策略：

- **终端内始终可用（allow）**：命令面板 `⇧⌘P` / `Ctrl+Shift+P`、`F6` / `Shift+F6`、
  `⌘1…6` / `Ctrl+1…6`、`Ctrl+Tab` / `Ctrl+Shift+Tab`、`⇧⌘T` / `Ctrl+Shift+T`。
- **仅 macOS `⌘` 可用（mod-only）**：`⌘/`、`⌘W`、`⌘T`、`⌘F`。Windows/Linux 的 `Ctrl` 组合
  透传给 PTY；关闭标签用 `Ctrl+F4`，新建终端标签用标签栏 `+`、菜单或命令面板。
- **始终透传（block）**：`Mod+N`、`Mod+O`、`Mod+P`、`Mod+B`、`Mod+Shift+B`、`Mod+,`、`Esc`
  及其余全局键位。

Windows/Linux 的 shell/readline 常用键不会被全局快捷键抢占：
`Ctrl+A/E/N/P/O/T/U/W/K/L/F/B/J/R/D`。终端复制/粘贴保留既有例外：有选区时 `Mod+C` 复制，
`Mod+V` 粘贴到 xterm。

## 上下文快捷键

| 场景 | 按键 |
| --- | --- |
| 标签条 / 预览标签 | `←/→`、`Home/End` 切换；`Enter`/`Space` 激活（roving tabindex） |
| Trace 列表 | `↑/↓`、`PageUp/PageDown`、`Home/End` 选择；`Esc` 关详情 |
| 可拖拽分割条 | `←/→` 或 `↑/↓` 调整；`Home/End` 到端点；双击重置 |
| 堆叠弹窗 | `Esc` 只关闭最上层；输入法组合中不关 |
| 模型列表 | `Alt+↑/↓` 移动条目 |

## 快速查找

| 入口 | 适合查什么 |
| --- | --- |
| 命令面板 `⇧⌘P` / `Ctrl+Shift+P` | 按动作名/别名/关键词/键位搜索并执行 |
| 快捷键帮助 `⌘/` / `Ctrl+/` | 按分类浏览、搜索，或按下组合键反查并高亮 |
| Settings › Shortcuts | 搜索、修改、查看冲突与重置；macOS 原生菜单命令标注锁定 |
| 菜单、tooltip、`aria-keyshortcuts` | 显示当前平台键帽 |
| 本文档 | 完整键位、终端策略与按按键反查 |
