# Design

## Context

动机见 `proposal.md`，行为契约见 `specs/preview-capture/spec.md`、
`specs/desktop-shell/spec.md` 与 `specs/app-data-directory/spec.md`。

现状与约束：

- `app/` 是独立的 Tauri 2.12.4 壳（`wry` 0.57），主窗口加载
  `http://127.0.0.1:<port>/` 的 pi-star 页面，目前使用原生装饰且**没有任何 Tauri IPC
  权限**（`app/capabilities/default.json` 只授权 splash 的 `desktop_action`）。
- `WebPreviewTabView.tsx` 用单个 iframe 显示目标网页；`auto` 由服务端探活决定 `direct` 或
  `proxy`。`proxy` 为每个目标启动独立回环监听器，因此无论 `direct` 还是 `proxy`，iframe
  都与 pi-star 主页面不同源；父页面不能读取它的 DOM，也不能把它画进 canvas。
- `proxy` 已能注入 `/__pi_star_preview.js` 控制台桥，但只在 `proxy` 模式可用；`direct` 模式
  没有注入点。方案 B（代理注入 DOM 渲染）因此被排除。
- 预览区域是 `preview-surface` 里的 `iframe`，可能位于主视图或右侧 dock 的拆分叶子里；
  固定设备预设会给 frame 固定宽高，`preview-surface` 可滚动，窗口/面板都可能裁掉 iframe 的
  一部分。用户要求只截**当前可见区域**，也可只截其中一部分。
- 对话输入区已有 `ChatInputHandle.addImages(files: File[])`，接受 `File` 并遵守
  `MAX_ATTACHED_IMAGES = 10` / `MAX_ATTACHED_IMAGE_BYTES = 10 MiB`；`AppShell` 持有
  `chatInputRef`，Chat 在其他主视图下仍保持挂载（仅 `visibility: hidden` + `inert`），因此
  可以直接向当前会话输入区追加图片并切回 Chat。
- pi-star 服务端拥有独立的 `data_dir`（见 `app-data-directory` spec）；桌面壳只拥有自己的
  `app_data_dir`（`desktop.toml` 与壳日志），不把 pi-star 数据目录传给壳。

## 可行性结论

**方案 C 可行，但必须按平台实现原生快照，而不是依赖某一个跨平台 Tauri/Wry API。**

- Tauri 2.12.4 的 `Webview::with_webview` 会给出 `PlatformWebview`，在三个桌面平台都能拿到
  底层 WebView：
  - Windows：`PlatformWebview::controller()` 返回 `ICoreWebView2Controller`，`webview2-com`
    0.39 已暴露 `ICoreWebView2::CapturePreview`（可直接输出 PNG 到内存流）。
  - macOS：`PlatformWebview::inner()` 返回 `WKWebView *`，`takeSnapshotWithConfiguration:` 
    （macOS 10.12+）返回 `NSImage`。
  - Linux：`PlatformWebview::inner()` 返回 `webkit2gtk::WebView`，`webkit_web_view_get_snapshot`
    （`WEBKIT_SNAPSHOT_REGION_VISIBLE`）返回 `cairo::Surface`；Tauri 依赖的 `webkit2gtk` 2.0
    与系统 WebKitGTK 4.1 都提供该 API。
- 这些 API 快照的是**自己 WebView 的内容**，不是桌面，因此不需要系统录屏/屏幕捕获权限，也不
  包含窗口装饰或其他窗口；跨源 iframe 作为 WebView 合成结果的一部分被拍下，不受同源策略限制。
- 权限边界可以用运行时 capability 收窄：Tauri 的 ACL 以发起 IPC 的**frame URL** 判定
  `Origin::Remote`，`Manager::add_capability(CapabilityBuilder::new(...).window("main")
  .remote(exact_console_origin).local(false).permission("allow-preview-capture"))` 能在主窗口
  创建时只把 `preview_capture` 授予精确的 pi-star 控制台 origin 与 `main` 窗口。跨源预览
  iframe（其 frame URL 为目标 origin 或 proxy 临时端口）、同源新窗口（没有该 capability）都
  无法调用；无需恢复通用 IPC。
- 需要新增原生依赖（PNG 裁剪/编码、平台绑定、剪贴板），属于桌面壳独立 workspace 的编译面
  变化；普通浏览器构建不引入这些依赖。
- 主要残留风险是平台快照的实现细节与验证：WKWebView/WebKitGTK 对视频、WebGL 等加速层的合成
  快照可能在某些 GPU/驱动下空白；Linux Wayland/HiDPI 与剪贴板、Windows 多显示器缩放需要逐项
  验收（见后文风险与验收）。

## Goals / Non-Goals

**Goals:**

- 桌面壳内一键截取 Web 预览 iframe 的当前可见像素，保真度高于 DOM 渲染方案。
- 单击截整个可见 iframe，拖拽截可见区域的一部分；选区覆盖层永远不会出现在输出图片中。
- 截图后自动进入剪贴板，并可显式插入当前对话或保存到 pi-star 临时目录。
- 不扩大主窗口的 Tauri 权限面：只允许一个无文件路径参数、只读自己 WebView 像素的命令。
- direct 与 proxy 两种 iframe 行为一致；普通浏览器完全隐藏该能力。
- 有明确的大小、尺寸、超时与失败边界，不自动上传、不持久化到工作区状态。

**Non-Goals:**

- 不支持普通浏览器（无 Tauri 壳时按钮不显示）。
- 不做整页/长截图/滚动拼接；只拍当前可见区域。
- 不做桌面/窗口/其他应用截图；不触发系统录屏权限弹窗。
- 不做 DOM-to-canvas / 代理注入渲染 / headless 浏览器方案。
- 不做图片标注、裁剪后编辑、格式选择（固定 PNG）或导出目录选择器。
- 不自动把截图发送到对话、Agent 或网络；不写入 `agent_dir`、不改变 preview tab 状态。

## Decisions

### 1. 原生 WebView 全量快照 + 服务端无关的矩形裁剪

命令接收页面给出的裁剪矩形（CSS 像素，相对主 WebView viewport）与页面当前 viewport 的 CSS
尺寸，先在主线程触发平台快照，拿到整块可见 WebView 图片后，在工作线程按比例映射并裁剪：

```text
scaleX = snapshot.width  / viewport.cssWidth
scaleY = snapshot.height / viewport.cssHeight
x = round(rect.x * scaleX)
y = round(rect.y * scaleY)
w = round(rect.width  * scaleX)
h = round(rect.height * scaleY)
```

不直接用 `devicePixelRatio` 或平台缩放因子推算像素，因为三个平台接口返回的位图尺寸与逻辑点
的换算不同；用“快照像素尺寸 ÷ 页面 CSS viewport 尺寸”可以一次性吸收 DPI、显示器缩放和平台
差异。页面端发送 `viewport: { width: window.innerWidth, height: window.innerHeight }` 与
`rect: { x, y, width, height }`（均为 CSS 像素，原点为主 WebView 左上角）；服务端/壳校验数值
有限、宽高 ≥ 1、矩形完全落在 viewport 内，否则拒绝而不是静默猜测。结果用 `image` crate
（或平台等价实现）裁剪后统一编码为 PNG。

快照 API 选择“整块可见 WebView”而不是平台局部矩形，是因为 WebView2 `CapturePreview` 只支持
整个可见区域、Linux snapshot 也没有任意裁剪矩形参数；统一在后处理裁剪，三个平台共享同一套
几何与测试。

### 2. 三平台快照实现

| 平台 | 句柄与 API | 返回/处理 | 注意事项 |
| --- | --- | --- | --- |
| Windows | `PlatformWebview::controller().CoreWebView2()`；`ICoreWebView2::CapturePreview(PNG, stream, handler)` | 异步完成回调，内存 `IStream` → PNG 字节 → 解码裁剪 | 需要实现/复用内存流；回调在 UI 线程；窗口隐藏/最小化时可能返回失败 |
| macOS | `PlatformWebview::inner()` → `WKWebView *`；`takeSnapshotWithConfiguration:completionHandler:` | `NSImage` → `CGImage`/bitmap → PNG 字节 → 裁剪 | 必须在主线程；`WKSnapshotConfiguration.afterScreenUpdates = YES`；无需屏幕录制权限 |
| Linux | `PlatformWebview::inner()` → `webkit2gtk::WebView`；`snapshot(WebKitSnapshotRegion::Visible, …, callback)` | 回调得到 `cairo::Surface` → 写 PNG/转 RGBA → 裁剪 | 在 GTK 主线程调用；遵守现有 `WEBKIT_DISABLE_DMABUF_RENDERER` 设置；验证 X11/Wayland/HiDPI |

平台实现放在 `app/src/capture/` 的按 OS `cfg` 模块后面，共享一个内部接口，例如
`capture_visible_webview(webview) -> Result<RgbaOrPngImage, CaptureError>`；命令层只做参数校验、
裁剪、编码、剪贴板与错误映射。**不**新增跨平台统一 crate 依赖除非它直接封装上述 API。

### 3. 命令、线程与结果格式

Tauri 命令：

```text
preview_capture(request: { rect: { x, y, width, height }, viewport: { width, height } })
  -> { pngBase64: string, width: number, height: number, clipboardCopied: boolean }
```

- 命令为 `async`，避免阻塞 UI/主线程。调用 `webview.with_webview` 把平台快照请求派发到主线程，
  完成回调通过一次性 channel 把结果送回异步任务；整个命令设 5 秒超时，超时返回可读错误，不
  留下悬挂回调。
- 快照只允许来自 `main` 窗口/`main` webview（后端另外校验 label，以 capability 为主、label
  校验为纵深防御）；拒绝其他窗口。
- 图片先在 Rust 侧裁剪、PNG 编码；**原始 PNG 不超过 10 MiB**（与对话图片附件上限一致），
  单边不超过平台/选区实际尺寸且最大 8192 px；超限返回错误让用户缩小选区。通过 JSON + base64
  返回（包含 clipboard 状态与尺寸，避免两次 IPC）；典型 UI 截图远小于上限。若后续 base64 成为
  瓶颈，可改为 Tauri 原始字节响应 + 单独状态命令，行为契约不变。
- 返回前尝试用 `arboard` 把裁剪后的 PNG 写入系统剪贴板（PNG 需解码为 RGBA 或使用所支持的
  图片数据接口），结果写入 `clipboardCopied`。剪贴板失败**不**丢弃截图：前端可尝试
  `navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])` 兜底，仍失败则在
  结果条显示警告，图片仍可用于插入对话/保存临时目录。
- 错误映射为稳定类别（`invalid-request`、`window-unavailable`、`platform-unsupported`、
  `capture-failed`、`image-too-large`、`clipboard-failed` 仅作为标志而非命令失败），文案由
  前端按 locale 展示；原始平台错误只写桌面日志，不暴露路径/系统信息给界面。

### 4. 最小权限与 IPC 安全模型

当前 `desktop-shell` spec 要求主窗口无 Tauri IPC。本变更把边界改为“无通用 IPC，单一精确
origin 的截图命令例外”：

- 在 `open_main` 解析出主窗口目标 URL（生产为 `http://127.0.0.1:<port>/`，debug 可为 Vite
  的 `PI_STAR_DESKTOP_URL`）后、创建窗口前，调用 `app.add_capability(
  CapabilityBuilder::new("main-preview-capture").window(MAIN).local(false)
  .remote(exact_origin_pattern).permission("allow-preview-capture"))`。origin pattern 只含
  精确的 scheme、host、port（path 通配）；端口来自本次实际 console URL，因此精确匹配
  pi-star 自身 origin，而不是 `127.0.0.1:*`。
- 新增 `app/permissions/autogenerated/preview_capture.toml`（`allow-preview-capture` /
  `deny-preview-capture`），capability 只引用 `allow-preview-capture`。`desktop_action`
  仍只对 splash 开放；`app/capabilities/default.json` 不改。
- Tauri ACL 以**发起 IPC 的 frame URL** 判定远程 origin。预览 iframe 在 direct 模式下是目标
  dev server origin（如 `http://127.0.0.1:5173`），在 proxy 模式下是临时回环端口，均不匹配
  控制台 origin，因此无法调用；主页面自身（pi-star 控制台 origin）才能调用。若用户把
  pi-star 自己的地址放进预览，那是同源可信的 pi-star UI 页面，不构成新的信任边界。
- 同源 `window.open` 新窗口（`pi-star-window-*`）没有该 capability；splash 也没有。
- `marker_script` 增加能力指示：主窗口注入 `capture: true`，其他窗口不注入或为 `false`；
  前端据此显示截图按钮。旧壳没有该字段，界面不显示按钮；普通浏览器没有 `__PI_STAR__`，
  同样不显示。
- 命令不接收任何文件路径、URL、shell 参数或输出位置；它只读取自己 WebView 的像素并把裁剪
  结果返回/写入剪贴板。这使即使命令被页面脚本调用也无法访问文件系统或控制系统。

不选“壳起一个回环 HTTP 服务 + 随机 token 供页面调用”的方案：需要维护额外端口、CORS、token
生命周期与 CSRF/SSRF 边界，且无法复用 Tauri 的 frame-origin ACL；也不选“通过 `window.eval`
反向注入/轮询”的方案：请求方向与二进制回传都更脆弱。

### 5. 选区、可见区域与隐藏辅助层

前端新增纯逻辑模块（例如 `ui/src/lib/preview-capture.ts`）实现：

- **可见 iframe 矩形**：从 iframe 的 `getBoundingClientRect()` 出发，与所有裁剪祖先（计算
  `overflow` 不为 `visible` 的祖先，包括 `.preview-surface`）的 `getBoundingClientRect()`
  求交，再与主 viewport（`0,0,innerWidth,innerHeight`）求交；宽高 ≤ 0 视为不可截取。这正
  对应“当前可见区域”：被固定设备框、`preview-surface` 滚动或 dock 尺寸裁掉的部分不算。
- **选区交互**：截图按钮进入选区模式，覆盖层绝对定位在该可见矩形上（阻止事件穿透到 iframe）；
  指针按下并拖动得到局部矩形（限制在可见矩形内）；松开时若拖动距离过小则视为单击，截取整个
  可见 iframe。Esc 取消并恢复按钮焦点；Enter 截取整个可见区域。覆盖层画半透明遮罩与选框。
- **坐标换算**：选区在 window client 坐标中的矩形（`iframeVisibleRect` 的左上角 + 局部偏移）
  就是主 WebView viewport CSS 像素矩形，因为主窗口没有自定义标题栏内容偏移或页面级 CSS
  缩放；若未来引入页面缩放/变换，几何函数以 `getBoundingClientRect()` 的实际渲染坐标为准。
  同时发送 `window.innerWidth/innerHeight` 作为映射基准。
- **不把选区 UI 拍进去**：确认截取后先切到“截取中”状态，隐藏覆盖层与任何会遮挡 iframe 的
  瞬时浮层（loading、结果条、菜单），等待两次 `requestAnimationFrame`（让 WebView 完成一帧
  绘制）后再调用 `preview_capture`；结果返回后再显示结果条。平台侧 macOS 同时设置
  `afterScreenUpdates = YES`。如果用户快速取消/切换 tab，丢弃过期结果（请求序号/Abort 语义）。
- 若 iframe 尚未加载完成、URL 为空、可见矩形面积为 0，则按钮禁用或选区不启动；截取期间阻止
  重复触发。

### 6. 剪贴板、插入对话与临时目录

**剪贴板**：`preview_capture` 默认写入系统剪贴板。桌面壳内不做“只复制路径”，复制的是图片
本身（PNG）。

**插入对话**：

- 结果条中的「插入对话」把 PNG base64 解码为 `Blob` 再构造
  `File([blob], "preview-capture-<timestamp>.png", { type: "image/png" })`，通过由 `AppShell`
  提供的 `onAttachImages` 回调交给当前 `ChatInputHandle.addImages`。
- `AppShell` 同时把该回调传给主视图的 `PreviewWorkspace` 与右侧 dock 的预览叶子（沿用
  `onAtMention` 等已有回调的传递方式）；主视图不是 Chat 时切到 Chat 并聚焦输入区，但**不**
  自动发送消息。若当前附件数已达 `MAX_ATTACHED_IMAGES` 或图片超限，追加失败要给出提示，不静默
  丢失；为此可让 `addImages` 返回被接受的数量（现有调用方忽略返回值即可），或在插入前检查。
- 图片只存在于前端内存与结果条的对象 URL 中，关闭结果条或卸载视图时释放。

**临时目录保存**：

- 服务端新增 `POST /api/previews/captures`（与 `/api/previews` 同前缀，沿用现有鉴权 /
  `apiFetch` 的会话与 Basic Auth 行为）；请求体是原始 PNG 字节（`Content-Type: image/png`），
  上限 10 MiB；校验 PNG 签名与 IHDR 尺寸（与截图上限一致），拒绝其他格式/畸形/超限内容。
- 文件名由服务端生成：`preview-capture-<YYYYMMDD-HHMMSS>-<随机短 id>.png`，不接收用户文件名；
  写入 `<data_dir>/tmp/preview-captures/`，用“同目录临时文件 + 原子 rename”落盘，Unix 下目录
  `0700`、文件 `0600`。响应 `{ path, name, bytes, width, height }`，其中 `path` 是
  `data_dir` 内的绝对路径，供界面显示/复制给用户或 Agent 引用。
- 清理：启动时与每次保存前后清理该目录中超过 24 小时的文件，并限制最多保留 50 个文件 /
  50 MiB（超出按 mtime 删除最旧）。目录可随时整体删除，不参与会话状态与索引；`/tmp` 下不
  存放凭据，也不把路径写到 `localStorage`。
- 保存只由用户点击触发；失败返回可读错误，不留下半个文件。浏览器模式下按钮不存在，因此不会
  产生该写入，但服务端路由仍保持同源鉴权与大小校验。

之所以把临时文件写入交给 pi-star 服务端而不是 Tauri 壳：`data_dir` 由 pi-star 解析并持有
（桌面壳只知道自己 `app_data_dir`，且独立启动 pi-star 时没有壳）；服务端已有鉴权、大小限制和
数据目录管理，壳保持“只截像素”的窄命令面。

### 7. 界面与状态

- 截图按钮加入 `preview-bar`（复用 `preview-icon-button`、现有图标尺寸/`--top-bar-height`
  规则与主题 token）；只在 `desktopBridge()?.capture === true` 时渲染，普通浏览器与旧壳没有。
- 选区覆盖层与结果条使用设计 token；状态/错误使用 `--danger` / `--warning` / `--success`，
  不写字面颜色。选区模式可键盘操作（Esc 取消、Enter 截整个可见区），结果条关闭后焦点回到
  截图按钮。
- 结果条显示缩略图、尺寸/字节数、剪贴板状态与两个动作（插入对话、保存到临时目录），以及
  关闭按钮；不阻塞当前预览页面继续交互。保存成功显示路径与复制路径操作（可复用 `copyText`）。
- 文案进入五套 locale（en / zh-CN / zh-TW / ko / ru）；不改 preview workspace 持久化模型，
  不把截图或结果条写入 localStorage。

### 8. 触发入口、快捷键与活动预览目标

**触发入口**有两处，都进入同一个选区流程：

1. **工具栏按钮（主入口）**：`WebPreviewTabView` 的 `preview-bar` 里的截图图标按钮，位于
   刷新、地址栏、模式/设备、console、外部打开等按钮之间。因为主视图 Preview 与右侧 dock 的
   预览叶子都渲染同一个 `WebPreviewTabView`，两处自动都有按钮；只有桌面壳
   `window.__PI_STAR__.capture === true` 时显示，悬停提示带当前快捷键（经 `shortcutTitle` /
   `api.keycap("preview.capture")` 派生），并设置 `aria-keyshortcuts`。
2. **快捷键 / 命令面板**：统一命令注册表新增 `preview.capture`：
   - `CommandDefinition`：category `view`，scope `workspace`，label key
     `shortcut.cmd.previewCapture`，keywords 包含 capture/screenshot/preview/抓取/截图/预览；
     `terminalPolicy: "mod-only"`（遵循终端默认透传 Ctrl，macOS Command 可用）；
     非 `nativeOwned`，允许用户在 Settings › Shortcuts 覆盖键位。
   - 默认键位：桌面 `Mod+Shift+S`（macOS `⌘⇧S`，Windows/Linux `Ctrl+Shift+S`）；`web` 无绑定。
     `Mod+Shift+S` 在现有默认表中未被占用，也不与 macOS 原生菜单 accelerator 冲突；不与
     `Mod+S`（保存文件）或 `Mod+Shift+W`（关窗）混淆，语义是“抓取/保存这一眼”的 Screenshot。
   - 自动出现在命令面板、快捷键帮助、Settings › Shortcuts 与用户文档（menu/tooltip/help
     均从同一注册表派生，不另写键位表）。由于 `docs.test.mjs` 会检查每个默认桌面键位出现在
     三份文档中，实现时必须同步 `docs/keyboard-shortcuts.md`、
     `docs/keyboard-shortcuts.zh-CN.md` 与
     `openspec/changes/archive/2026-12-21-keyboard-shortcuts/shortcuts-reference.md`。

**一次只注册一个快捷键 handler**。现有 `PreviewWorkspace` 会在主视图与每个 dock 预览叶子各
挂载一次（隐藏标签也保持挂载），若每个 `WebPreviewTabView` 各自调用 `useShortcutCommand`，同一
command id 会相互覆盖。因此在 `AppShell`（或专用 preview 层）只注册一次
`useShortcutCommand("preview.capture", …)`，并通过一个轻量的“预览捕获目标”注册表把请求派发给
**当前活动且可见的 Web 预览**：

- 每个 Web 标签的 `WebPreviewTabView` 在成为所在 workspace 的当前选中标签、且所在 workspace
  可见时注册 `startCapture` 回调（隐藏标签、非 web 标签、未加载/无可见 iframe 的目标不注册或
  标记不可用）。
- 目标选择规则：只考虑当前可见的预览；主视图正在显示 Preview 时，主预览的当前 Web 标签是
  候选；右侧 dock 可见且其中聚焦叶子是 Preview 时，该叶子的当前 Web 标签也是候选。两者都
  可用时取**最后一次指针/键盘交互所在的预览**（在预览容器上记录 focus/pointer 事件），默认
  优先主视图 Preview；不在任何可见预览中的不触发。
- 快捷键只在存在可用目标且桌面截图能力可用时 `enabled`；否则按下无操作（解析器按 disabled
  跳过，不 preventDefault，不给用户错误弹窗）。按钮与快捷键共用同一个 `startCapture` /
  选区状态机；已在选区模式时再次按快捷键忽略。
- 选区模式中的 Esc/Enter 由选区覆盖层本地 capture 处理并阻止冒泡，避免 Esc 触发
  `chat.abort` 或其他全局命令；选区模式不注册为 modal，以免挡住全局 Esc 的既有优先级语义。
- 命令面板中该命令与快捷键共用 AppShell 的 handler，因此从命令面板执行也会打开同一选区流程。

**已知边界（跨源 iframe 焦点）**：键盘焦点位于预览 iframe 文档内部时，按键事件（包括
`Mod+Shift+S`）发送给 iframe 页面而不会冒泡到父页面 dispatcher；这是浏览器跨源 iframe 的
既定行为，不使用系统级 global shortcut 插件（会抢占其他应用按键）或代理注入来绕过。因此
快捷键在焦点位于 pi-star 自身 UI（工具栏、侧栏、Chat、编辑器、终端等）时生效；点进预览页面
后需先点一下工具栏/背景或直接使用工具栏截图按钮。此限制写入 `docs/agents/preview.md` 与帮助
文案提示；三个平台行为一致。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 / 验证 |
| --- | --- | --- |
| 三平台无统一快照 API，需分别实现与维护 | 工作量、平台差异 | 统一后处理与几何测试；平台模块隔离；按 OS 手工验收矩阵 |
| WKWebView/WebKitGTK 对视频、WebGL 等加速层快照可能空白或颜色异常 | 少数页面截图不完整 | 用含跨源 iframe、Canvas 2D、WebGL、video 的 fixture 实测；把已知限制写入 `docs/agents/preview.md`，不承诺修复平台限制 |
| Linux Wayland/HiDPI、软件渲染下快照/缩放不一致 | 裁剪错位或失败 | 用“快照像素 ÷ viewport CSS”映射；在 X11/Wayland、100%/125%/150% 缩放下验证；失败返回明确错误 |
| 主线程回调与异步命令死锁/悬挂 | 截图卡住或 UI 冻结 | `async` 命令 + channel + 5 秒超时；完成回调中不等待主线程；主线程只做平台调用 |
| 窗口最小化/隐藏时快照为空或挂起 | 输出黑图/失败 | 截前检查主窗口可见且未最小化；平台失败/空图返回错误；超时上限 |
| 选区/结果条被拍进图片 | 输出包含 UI 遮罩 | 截前隐藏并等待两帧；macOS `afterScreenUpdates`；e2e/手工像素检查 |
| 跨源 iframe 越权调用命令 | 任意页面可截主窗口 | 运行时 capability 精确 origin + main 窗口 + 单命令；ACL 按 frame URL 判定；手工越权测试 |
| 剪贴板在 Linux Wayland 等环境失败 | 用户以为没复制 | `arboard` 结果显式返回；页面 Clipboard API 兜底；仍失败给警告且保留结果条动作 |
| 大图 base64 IPC 内存开销 / 超过对话 10 MiB 限制 | 卡顿或插入失败 | 原始 PNG ≤ 10 MiB、尺寸上限、校验后拒绝；结果条提示缩小选区 |
| 临时截图残留占空间或含敏感画面 | 隐私/磁盘 | 仅用户触发生成、目录/文件权限最小化、24 小时内 TTL 与 50 文件/50 MiB 上限、可随时删除 |
| 浏览器端 e2e 无法覆盖原生快照 | 回归盲区 | 浏览器 e2e 断言按钮不可见/无调用；Rust 单测覆盖参数校验、裁剪映射、PNG 校验与临时目录清理；桌面三平台手工验收清单 |
| 多预览实例（主视图 + dock + 隐藏标签）重复注册同一快捷键或选错目标 | 快捷键无响应/截错页面 | 只在 AppShell 注册一次命令 handler；可见且活动的 Web 预览目标注册表 + 最后交互优先；单测覆盖主视图/dock/隐藏标签/非 Web 标签 |
| 焦点在跨源预览 iframe 内时父页面收不到按键 | 快捷键看似失效 | 明确文档与提示：工具栏按钮始终可用；不使用系统级全局快捷键抢占其他应用 |
| 新默认键位未同步快捷键文档导致测试失败 | 文档测试失败 | 同步 `docs/keyboard-shortcuts.md`、`zh-CN` 与 archived `shortcuts-reference.md`，运行 `docs.test.mjs` |

## Platform Verification Checklist（实现验收时逐项执行）

1. 每个平台（Windows 10/11、macOS 13+、Linux X11 与 Wayland）打开一个 direct 预览与一个
   proxy 预览（跨源 iframe），截整个可见区域与局部选区，确认像素内容与页面一致、选区不变形、
   UI 遮罩不入图。
2. 窗口部分滚动（`preview-surface` 滚动、dock 缩放、固定设备框被面板裁切）时，只能截可见部分；
   选中的局部矩形在截图中的位置与 UI 选框一致。
3. 显示器缩放 100%/125%/150%/200% 与跨显示器移动后重复坐标测试；HiDPI 输出清晰。
4. 剪贴板：截图后粘贴到系统图片应用/聊天输入框；验证 Linux Wayland 与浏览器 Clipboard
   API 兜底路径；验证原生剪贴板失败提示。
5. 插入对话：当前会话、无会话输入区、预览在 dock/主视图两种位置；达到 10 张附件上限时有
   提示；不自动发送。
6. 临时目录：点击保存后文件存在、内容为 PNG、路径展示可复制；超过 24h/50 个/50 MiB 的清理
   按预期删除最旧文件；重启后仍可读取未过期文件。
7. 权限：在预览 iframe 内尝试 `window.__TAURI_INTERNALS__.invoke("preview_capture", …)` 与
   调用 `desktop_action` 均被 ACL 拒绝；主页面可调用 `preview_capture`；同源新窗口不能调用；
   普通浏览器不显示按钮、不调用 Tauri。
8. 失败路径：最小化/隐藏窗口、iframe 空白/未加载、平台快照错误、图片超过 10 MiB、非法矩形、
   快速连续点击/切换 tab，均有明确提示且无悬挂请求。
9. 快捷键：主视图 Preview 与右侧 dock 预览分别按 `Mod+Shift+S` 打开选区；两者同时可见时按
   最后交互目标触发；隐藏标签/非 Web 标签/sqlite/dataset 标签时不触发；输入框、编辑器、终端
   焦点下按注册表策略行为符合预期；焦点在 iframe 内时文档说明限制且工具栏按钮仍可截图；
   Settings › Shortcuts 可改键位并立即生效；命令面板可搜索执行。

## 交互与视觉细节（待实现时对照 chrome 规则）

- 截图按钮与现有刷新/外部打开/console 按钮同高同风格，位于 `preview-bar`，不新增第二条工具栏。
- 选区覆盖层不改变 iframe 布局尺寸，不触发 iframe reload（保持“切换只隐藏不卸载”和固定设备
  尺寸不重载的既有行为）。
- 结果条放在预览区域内（固定于选区下方/右下角），不遮挡 `preview-bar`；小窗口宽度下按钮可
  折行或收缩，但不使用字面颜色与边框分隔按钮。
- 所有用户可见字符串进入五套 locale，并加入 `CHANGELOG.md` 的 Unreleased（英文在前、中文在
  后）。

## 实现记录（桌面壳部分）

### 新增依赖与许可证

- 公共（`app/Cargo.toml`）：
  - `image 0.25.10`（MIT OR Apache-2.0，`default-features = false`，启用 `png`/`tiff`/`jpeg`）：
    解码平台快照并重编码 PNG。
  - `arboard 3.6.1`（MIT OR Apache-2.0，默认 `image-data`）：写入系统剪贴板；锁定
    `3.6.1`（本地缓存版本）。Linux 侧引入 `x11rb 0.13.2`，Windows 侧解析到
    `clipboard-win 5.5.1`（离线缓存中的 5.4.1 已被 crates.io 标记 yanked，联网解析到
    5.5.1），macOS 侧复用 `objc2-app-kit`/`objc2-foundation`。
- Linux：`cairo-rs 0.18.5`（MIT，启用 `png` feature 以使用 `Surface::write_to_png`），
  与既有 `gtk 0.18` / `webkit2gtk 2.0.2` 的 cairo 0.18 对齐；不新增系统库。
- Windows：`windows 0.62.2`（MIT OR Apache-2.0，`Win32_System_Com`/`Win32_UI_Shell`/
  `Win32_Foundation`）与 `webview2-com 0.39.1`（MIT，含 `webview2-com-sys` MIT）；用于
  `SHCreateMemStream` + `ICoreWebView2::CapturePreview` 与完成回调。
- macOS：`objc2 0.6.5`、`block2 0.6.2`、`objc2-foundation 0.3.2`（MIT）、
  `objc2-app-kit 0.3.2`、`objc2-web-kit 0.3.2`（均 Zlib OR Apache-2.0 OR MIT）；启用
  `NSImage`、`NSData`/`NSError`/`NSGeometry`/`NSObject`、`WKWebView`/
  `WKSnapshotConfiguration`/`block2` 等所需 feature。

### 体积与构建影响

- 普通 Web 构建不包含这些依赖；只有 `app/` 独立 workspace 增加编译面。
- `image` 关闭默认格式只启用 PNG/TIFF/JPEG，`arboard` 引入剪贴板平台后端与少量传递
  crate（`Cargo.lock` 新增 20 个包，均来自本次新增依赖；未升级既有无关依赖）。
- Linux 仅在已链接的 GTK/WebKitGTK/cairo 栈上启用 `cairo-rs/png` feature；Windows/macOS
  平台绑定按 target 条件编译，不会在 Linux 下编译。

### 本次验证范围

- 已在 Linux 环境执行 `cd app && cargo check --offline` 与 `cargo test --offline`，编译通过，
  43 个单测全部通过（含 15 个 `capture` 单测：请求校验/非有限/零负/越界/viewport、1.25/1.5/2
  倍率与半像素/边界裁剪映射、8192 px 与 10 MiB 上限、稳定错误码、PNG 编解码/TIFF 解码、
  超时与平台错误通道；以及主窗口/弹窗 marker 与精确 origin 模式测试）。
- `app/build.rs` 的 `app_manifest.commands` 已加入 `preview_capture`，`tauri-build` 生成
  `allow-preview-capture`/`deny-preview-capture` 与 ACL manifest；`main-preview-capture`
  capability 仅绑定 `main` 窗口与精确控制台 origin（`http://127.0.0.1:<port>/` 与 debug
  `dev_url` 精确值），不含 `pi-star-window-*`，`default.json` 保持只授权 splash 的
  `desktop_action`。
- Windows（WebView2 `CapturePreview` + 内存 `IStream`）与 macOS（`WKWebView`
  `takeSnapshotWithConfiguration:` + `NSImage.TIFFRepresentation`）平台分支已按本地
  crate 实际 API 实现，并分别通过交叉目标编译检查：`cd app && cargo check --target
  x86_64-pc-windows-msvc`（PATH 加入 `llvm-rc`）与 `cd app && cargo check --offline --target
  x86_64-apple-darwin`（`CC_x86_64_apple_darwin="clang --target=x86_64-apple-darwin"`）。
  当前 Linux 环境仍无法在 Windows/macOS 上运行壳，未伪造快照像素、HiDPI、剪贴板与 ACL
  越权的手工结果；这些运行时验收留待 7.3 对应平台执行。
