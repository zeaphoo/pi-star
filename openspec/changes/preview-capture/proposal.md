# Proposal

## Why

preview 工作区里的 Web 标签已经能把运行中的页面放进窗口（direct 或 proxy，跨源 iframe 也能
显示），但用户想保留“当前看到的这一眼”时仍要切到系统截屏工具手动框选：截到的是桌面和整个
窗口，不是 iframe 本身；跨源 iframe 又无法用父页面的 DOM/canvas 读取。预览页面截图目前只有
“做一个 headless 浏览器或代理注入 DOM 渲染”的设想，前者需要另开浏览器而不是当前页面，后者
绑定 proxy 模式且保真度有限。

本变更提供桌面壳内的**原生 WebView 截图**：只截当前主窗口 WebView 的已渲染像素，再按 iframe
的可见区域裁剪，因此不需要系统录屏权限、不受 iframe 跨源限制，并且 direct 与 proxy 两种模式
行为一致。普通浏览器没有这个能力，因此功能只在 Tauri 桌面壳显示；Web 页面保持现状。

## What Changes

- **桌面原生截图命令**：新增 Tauri 命令 `preview_capture`，在 Windows（WebView2
  `CapturePreview`）、macOS（`WKWebView takeSnapshot…`）与 Linux（WebKitGTK
  `webkit_web_view_get_snapshot`）上截取主 WebView 的当前可见像素，按页面给出的 CSS 像素矩形
  裁剪并输出 PNG；不截桌面、不截其他窗口、不做整页滚动拼接。返回 PNG 数据、尺寸与剪贴板写入
  结果，受单张 10 MiB / 最大尺寸限制，窗口不可见或平台失败时返回明确错误。
- **仅桌面可见的截图交互**：入口是 `WebPreviewTabView` 的 `preview-bar` 工具栏中的截图按钮
  （主视图 Preview 与右侧 dock 的预览叶子共用同一个组件，因此两处都有）；点击后进入选区模式，
  覆盖在 iframe **当前可见区域**上，单击/回车截取整个可见区域，拖拽截取其中一部分，Esc 取消。
  截取前隐藏选区与辅助层并等待渲染帧，避免把选区 UI 拍进图片；不支持浏览器模式、不支持截取
  被滚动或面板裁掉的内容。
- **快捷键与命令面板入口**：把截图注册为统一命令 `preview.capture`，桌面默认键位
  `Mod+Shift+S`（macOS `⌘⇧S`，Windows/Linux `Ctrl+Shift+S`），仅在桌面壳启用、浏览器模式无
  绑定；作用于当前可见且活动的 Web 预览（主视图当前 Web 标签或右侧 dock 的预览叶子），隐藏
  标签/非 Web 标签/不可见预览不触发。命令自动出现在命令面板、快捷键帮助、Settings › Shortcuts
  与用户文档，可由用户覆盖键位。键盘焦点位于跨源预览 iframe 内部时按键不冒泡到父页面，此时
  使用工具栏按钮（详见设计）。
- **截图结果动作**：截图成功后默认写入系统剪贴板（原生写入，失败时用页面 Clipboard API 兜底
  并提示）；结果条提供「插入对话」与「保存到临时目录」两个显式动作。「插入对话」把 PNG 作为
  附件加入当前会话输入区并切回 Chat（不自动发送）；「保存到临时目录」由 pi-star 服务端写入
  `<data_dir>/tmp/preview-captures/` 并返回路径。任何动作都不自动上传或发送给 Agent。
- **最小权限的桌面桥**：不恢复主窗口的通用 Tauri IPC。仅在主窗口创建时为**精确的 pi-star
  控制台 origin** 动态添加 capability，只授予 `main` 窗口的单一 `preview_capture` 命令；
  预览 iframe 的跨源 origin 与同源新窗口都不匹配该 capability。桌面标记增加 `capture: true`
  能力指示，普通浏览器与旧壳不显示截图按钮。
- **临时截图目录**：`data_dir` 布局新增 `tmp/preview-captures/`（目录 `0700`、文件 `0600`，
  Unix），服务端新增受鉴权的同源 PNG 写入路由；仅用户点击时写入，按 TTL/数量/总字节清理，
  不把临时文件当真值来源，也不允许任意文件名或路径。
- **明确不做**：不做普通浏览器支持，不做 proxy 注入或 DOM-to-canvas 截图，不做整页/长截图/
  滚动拼接，不做桌面或其他窗口截图，不做系统录屏授权流程，不做图片标注/编辑，不自动把截图
  发给模型或上传到远端，不改变 preview 标签状态与既有 direct/proxy 行为。

## Capabilities

### New Capabilities

- `preview-capture`：桌面壳内对 Web 预览 iframe 当前可见区域（及其中局部选区）的原生截图、
  选区交互、剪贴板写入、插入对话、可选临时目录保存，以及相应的安全、尺寸与错误边界。

### Modified Capabilities

- `desktop-shell`：在保持主窗口无通用 Tauri IPC 权限的前提下，允许按精确控制台 origin 与
  `main` 窗口授予单一 `preview_capture` 命令的运行时 capability；桌面标记增加能力指示；
  splash 与同源新窗口的权限边界不变。
- `app-data-directory`：`data_dir` 增加 `tmp/preview-captures/` 临时截图目录及其权限、清理与
  可删除语义；其余目录职责与布局不变。

## Impact

- **桌面壳（`app/`）**：新增 `capture` 模块与三平台原生快照实现（Windows `webview2-com`、
  macOS `objc2`/`AppKit`/`WebKit`、Linux `webkit2gtk`/`cairo`），统一裁剪/PNG 编码与剪贴板
  写入（如 `image`、`arboard`，需做许可证/体积评审）；`preview_capture` 命令与权限文件；
  `open_main` 运行时 capability 与 `capture: true` 标记；平台依赖与打包验证。
- **服务端（`crates/pi-star/`）**：`POST /api/previews/captures` 只写入
  `<data_dir>/tmp/preview-captures/` 的 PNG 临时文件路由，复用现有鉴权与大小上限模式，启动/
  写入时清理过期文件；不转发图片到任何外部服务。
- **前端（`ui/`）**：新增纯逻辑几何/裁剪/可见区域模块与 Tauri 桥调用；`WebPreviewTabView`
  工具栏、选区覆盖层与结果条；`preview.capture` 命令注册与活动预览目标派发；
  `AppShell` / `ChatInput` 的附件接入与主视图切换；`desktop.ts` 能力标记类型；五套 locale 文案、
  样式与单测/e2e（浏览器下按钮不可见）。
- **快捷键与文档**：`ui/src/lib/shortcuts/` 注册表/默认键位/帮助/命令面板/设置自动派生；同步
  `docs/keyboard-shortcuts.md`、`docs/keyboard-shortcuts.zh-CN.md` 与
  `openspec/changes/archive/2026-12-21-keyboard-shortcuts/shortcuts-reference.md`。
- **文档与流程**：实现时更新 `docs/agents/preview.md`（及其 `Files:` 列表）、
  `docs/agents/chat.md`、`app/README.md` 的权限说明与 `CHANGELOG.md` 的 `Unreleased` 段落；
  既有的 `preview-expansion` 变更保持不变；本变更作为独立的桌面原生能力引入，不做 headless/
  DOM 截图。
