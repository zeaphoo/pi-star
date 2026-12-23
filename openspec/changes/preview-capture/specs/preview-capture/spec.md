# Spec Delta

## Purpose

定义 pi-star 桌面壳对 Web 预览 iframe 当前可见像素的原生截图能力：桌面专属入口、可见区域与
局部选区、剪贴板与对话附件、可选临时目录保存，以及权限、尺寸与错误边界。

## ADDED Requirements

### Requirement: 仅桌面端可用的预览截图

系统 SHALL 仅在运行于 pi-star Tauri 桌面壳且桌面桥报告截图能力可用时，在 Web 预览工具栏显示
截图按钮；普通浏览器与不提供该能力的旧桌面壳 MUST NOT 显示该按钮或发起相关调用。截图 SHALL
针对预览工作区中的 Web iframe，且对 `direct` 与 `proxy` 两种模式行为一致；MUST NOT 依赖代理
注入脚本、headless 浏览器或 DOM-to-canvas 渲染。

#### Scenario: 桌面壳显示截图入口
- **WHEN** 用户在 Tauri 桌面壳中打开一个有 URL 的 Web 预览标签
- **THEN** 预览工具栏显示截图按钮，且 direct 与 proxy 模式下都可使用

#### Scenario: 普通浏览器不提供该功能
- **WHEN** 同一界面在普通浏览器打开
- **THEN** 不显示截图按钮，不调用任何桌面截图命令，也不请求截图临时目录接口

#### Scenario: 旧桌面壳降级
- **WHEN** 页面运行在没有截图能力标记的旧桌面壳中
- **THEN** 不显示截图按钮，页面其余预览行为不变

#### Scenario: 预览不可截取时禁用
- **WHEN** Web 标签没有 URL、iframe 尚未加载完成，或 iframe 没有任何可见区域
- **THEN** 截图按钮或确认动作不可用，不发起截图请求

### Requirement: 当前可见区域与局部选区

进入截图模式后，系统 SHALL 把选区限制在 iframe 当前实际可见的矩形内（iframe 与所有裁剪祖先及
窗口 viewport 的交集）；MUST NOT 包含工具栏、预览背景、被滚动或面板裁掉的内容。单击或确认
MUST 截取整个可见 iframe 区域；拖拽 MUST 截取可见区域中的局部矩形。Esc MUST 取消截图模式并
恢复焦点；截取开始前 MUST 隐藏选区覆盖层与瞬时辅助层并等待渲染帧，确保它们不出现在输出图片中。

#### Scenario: 单击截整个可见区域
- **WHEN** 用户点击截图按钮后不拖拽而直接单击（或按 Enter）
- **THEN** 截图结果恰好是当前可见 iframe 内容区域，不包含预览工具栏或面板背景

#### Scenario: 拖拽截局部区域
- **WHEN** 用户在可见 iframe 区域内拖拽一个矩形并释放
- **THEN** 输出图片是该矩形对应的页面像素，位置与尺寸与选框一致

#### Scenario: 仅截可见部分
- **WHEN** iframe 因 `preview-surface` 滚动、dock 缩放或固定设备尺寸而被面板部分裁切
- **THEN** 选区只能覆盖可见部分，输出图片不包含被裁掉的区域

#### Scenario: 取消与焦点恢复
- **WHEN** 用户按 Esc 取消截图模式
- **THEN** 覆盖层消失、不产生图片，键盘焦点回到截图按钮

#### Scenario: 覆盖层不入图
- **WHEN** 用户确认截取时选区遮罩或结果条已经或即将显示
- **THEN** 调用原生截图前覆盖层已隐藏并完成至少一次绘制，输出图片只包含页面像素

### Requirement: 原生 WebView 像素快照

桌面壳 SHALL 通过各平台的原生 WebView 快照能力截取主窗口 WebView 的已渲染像素（Windows
WebView2 `CapturePreview`、macOS `WKWebView` snapshot、Linux WebKitGTK
`webkit_web_view_get_snapshot`），再按请求的 CSS 像素矩形裁剪并编码为 PNG。截图 MUST 只来自
主窗口自己的 WebView，MUST NOT 截取桌面、其他窗口或需要系统录屏授权；MUST NOT 做整页滚动
拼接。跨源 iframe、图片、CSS 与 Canvas 等合成内容 SHALL 按平台实际渲染结果被拍下。命令 MUST
校验矩形为有限数值、宽高至少 1 且完全落在页面给出的 viewport 内；原始 PNG MUST 不超过
10 MiB，尺寸不得超过 8192 px 单边。主窗口不可见、最小化、平台不支持或快照失败/超时 MUST 返回
可读错误且不返回过期或空图片。

#### Scenario: 跨源 iframe 截图像素保真
- **WHEN** 用户在 direct 或 proxy 模式下截取包含图片、字体、CSS 与 Canvas 的跨源 iframe
- **THEN** 返回该 WebView 当前渲染的真实像素，而不是 DOM 重绘近似结果

#### Scenario: 不触发桌面截屏权限
- **WHEN** 用户在桌面壳内执行截图
- **THEN** 不弹出系统录屏/屏幕捕获授权，输出不包含桌面、窗口标题栏或其他应用

#### Scenario: 非法或越界请求被拒绝
- **WHEN** 请求包含非有限数值、零/负尺寸、超出 viewport 的矩形或超出上限的图片
- **THEN** 命令返回参数错误/图片过大错误，不读取或返回任意像素

#### Scenario: 窗口不可用或平台失败
- **WHEN** 主窗口被最小化/隐藏，或平台快照调用失败/超时
- **THEN** 截图返回明确错误，界面提示失败，不产生空白或陈旧图片

#### Scenario: 仅当前可见区域
- **WHEN** iframe 的内容高度超出当前视口
- **THEN** 只截当前可见部分的像素，不自动滚动或拼接整页

### Requirement: 写入剪贴板与结果条

截图成功后，桌面壳 SHALL 尝试把 PNG 写入系统剪贴板，并在结果中报告是否成功。若原生剪贴板
写入失败，前端 SHALL 尝试页面 Clipboard API 写入同一张图片，并在两者都失败时显示警告；MUST
NOT 因剪贴板失败丢弃已捕获的图片。前端 SHALL 提供结果条显示缩略图与尺寸，并保留用户显式
执行的后续动作；关闭结果条后 MUST 释放其对象 URL，不把截图写入工作区状态或本地存储。

#### Scenario: 截图后复制到剪贴板
- **WHEN** 用户完成一次截图且系统剪贴板可用
- **THEN** 系统剪贴板包含该 PNG 图片，可直接粘贴到外部应用或聊天输入区

#### Scenario: 原生剪贴板失败兜底
- **WHEN** 原生剪贴板写入失败但页面 Clipboard API 可用
- **THEN** 通过页面 Clipboard API 写入图片并提示成功

#### Scenario: 剪贴板不可用仍保留结果
- **WHEN** 原生剪贴板与页面 Clipboard API 都失败
- **THEN** 结果条显示剪贴板写入失败警告，缩略图仍显示，插入对话与保存临时目录仍可用

### Requirement: 直接插入当前对话

结果条 SHALL 提供「插入对话」动作，把截图作为 PNG 图片附件加入当前会话的输入区；若当前主视图
不是 Chat，SHALL 切换到 Chat 并聚焦输入区，但 MUST NOT 自动发送消息。插入 MUST 遵守现有
图片附件上限（最多 10 张、单张 10 MiB），超出或当前输入区不可用时 MUST 给出可读提示，不得
静默丢弃。该动作 MUST 同时适用于主视图与右侧 dock 中的预览 iframe。

#### Scenario: 从主视图预览插入对话
- **WHEN** 用户在预览主视图完成截图并点击「插入对话」
- **THEN** 主视图切回 Chat，当前会话输入区出现该图片附件，消息尚未发送

#### Scenario: 从 dock 预览插入对话
- **WHEN** 用户在右侧 dock 的预览叶子完成截图并点击「插入对话」
- **THEN** 图片附件加入当前会话输入区，Chat 保持可见，消息尚未发送

#### Scenario: 附件已达上限
- **WHEN** 当前输入区已有 10 张图片附件且用户点击「插入对话」
- **THEN** 显示无法继续添加的提示，不删除既有附件也不静默丢弃新图片

#### Scenario: 不自动发送
- **WHEN** 插入对话完成
- **THEN** 输入区文本与图片作为草稿保留，不触发任何发送、steering 或 follow-up 请求

### Requirement: 可选保存到 pi-star 临时目录

结果条 SHALL 提供「保存到临时目录」动作，仅在用户显式点击时调用 pi-star 服务端同源路由
`POST /api/previews/captures` 保存 PNG。服务端 MUST 校验鉴权、`image/png` 内容类型、PNG 签名与
尺寸、10 MiB 上限，并只写入 `<data_dir>/tmp/preview-captures/`；文件名由服务端生成，MUST NOT
接受用户提供的路径或任意文件名。Unix 下目录 MUST 为 `0700`、文件 MUST 为 `0600`，写入 MUST
使用同目录临时文件加原子 rename。服务端 SHALL 在启动与保存时清理超过 24 小时的截图，并保持
最多 50 个文件与 50 MiB 总量（超出按时间删除最旧）。保存成功后界面 SHALL 显示路径并支持复制
路径；保存失败 MUST 返回可读错误且不留下部分文件。该目录 MUST 可随时整体删除，不参与会话
状态或索引，截图 MUST NOT 被自动上传或发送给 Agent。

#### Scenario: 点击保存临时文件
- **WHEN** 用户在结果条点击「保存到临时目录」
- **THEN** 服务端把同一张 PNG 写入 `<data_dir>/tmp/preview-captures/` 并返回文件路径，界面显示
  可复制的路径

#### Scenario: 非用户触发不落盘
- **WHEN** 用户只执行截图或只点击「插入对话」
- **THEN** 服务端不产生临时截图文件

#### Scenario: 越界或非法内容被拒绝
- **WHEN** 请求体不是合法 PNG、超过 10 MiB、尺寸超限或缺少合法鉴权
- **THEN** 服务端拒绝请求，不创建或覆盖任何文件

#### Scenario: 过期与容量清理
- **WHEN** 临时目录存在超过 24 小时的文件，或文件数/总字节超过上限
- **THEN** 服务端删除过期或最旧的文件，保留最新可用截图，清理失败不影响服务启动

#### Scenario: 目录可删除后重建
- **WHEN** 用户删除 `<data_dir>/tmp/preview-captures/` 后再次保存截图
- **THEN** 服务端按需重建目录并正常写入，不影响其他数据目录状态

### Requirement: 截图触发入口

截图 SHALL 同时提供工具栏按钮与快捷键入口，两者进入同一选区流程。工具栏按钮 MUST 位于每个
Web 预览标签的 `preview-bar` 工具栏（主视图 Preview 与右侧 dock 预览叶子均适用），仅在桌面
截图能力可用时显示，并带当前快捷键提示。系统 SHALL 在统一快捷键注册表注册命令
`preview.capture`，桌面默认键位 SHALL 为 `Mod+Shift+S`（macOS `⌘⇧S`，Windows/Linux
`Ctrl+Shift+S`），浏览器模式 MUST 无绑定；该命令 MUST 自动出现在命令面板、快捷键帮助、
Settings › Shortcuts 与用户文档，并允许用户覆盖键位（非 native-locked）。

#### Scenario: 工具栏按钮入口
- **WHEN** 用户在桌面壳中查看一个 Web 预览标签
- **THEN** 该标签的 `preview-bar` 显示截图按钮，悬停提示包含当前快捷键，桌面壳之外的浏览器
  不显示该按钮

#### Scenario: 默认快捷键触发当前预览
- **WHEN** 截图能力可用、焦点位于 pi-star 界面且存在活动可见的 Web 预览，用户按下
  `Mod+Shift+S`
- **THEN** 为该活动预览的当前可见 iframe 区域打开截图选区，效果与点击其截图按钮一致

#### Scenario: 命令面板与设置入口
- **WHEN** 用户打开命令面板搜索“抓取预览”或在 Settings › Shortcuts 查看该命令
- **THEN** 可以找到并执行 `preview.capture`，看到当前键位，并可将其覆盖为其他未冲突键位

### Requirement: 快捷键目标选择与焦点边界

快捷键 MUST 作用于当前可见且活动的 Web 预览：主视图正在显示 Preview 时取主预览的当前 Web
标签，右侧 dock 可见时取其活动预览叶子的当前 Web 标签；多个可见预览并存时 MUST 取最后一次
交互的预览，默认优先主视图 Preview。隐藏标签、非 Web 标签、不可见预览、未加载 iframe 或普通
浏览器下，快捷键 MUST 为空操作且不阻止默认行为。命令 MUST 只注册一个全局 handler，不得因多个
预览实例重复注册而互相覆盖。选区模式中的 Esc/Enter MUST 由选区本地处理并阻止冒泡，Esc 取消
截图而不触发 Agent 停止。键盘焦点位于跨源预览 iframe 内部时按键不保证到达父页面，文档与提示
MUST 说明此时使用工具栏按钮。

#### Scenario: 多预览时选择最后交互目标
- **WHEN** 主视图 Preview 与右侧 dock 预览叶子同时可见，用户最后在 dock 预览中点击或聚焦，
  然后按下快捷键
- **THEN** 快捷键作用于 dock 预览叶子的当前 Web 标签，而不是主视图预览

#### Scenario: 没有可用目标时静默忽略
- **WHEN** 用户按下快捷键但没有可见的活动 Web 预览、当前标签是 SQLite/dataset、iframe 尚未
  加载，或运行在普通浏览器中
- **THEN** 不进入选区、不报错，也不阻止默认行为

#### Scenario: 选区中 Esc 不停止 Agent
- **WHEN** 用户处于截图选区模式并按下 Esc
- **THEN** 只取消截图并恢复焦点，不触发 `chat.abort` 或其他全局命令

#### Scenario: iframe 内焦点限制
- **WHEN** 键盘焦点位于跨源预览 iframe 的页面内容中
- **THEN** 文档/提示说明快捷键不保证到达父页面，用户仍可点击工具栏截图按钮完成截图

### Requirement: 桌面权限与调用边界

主窗口 MUST NOT 获得通用 Tauri IPC 权限；桌面壳 SHALL 仅通过运行时 capability 为 `main`
窗口的精确 pi-star 控制台 origin（scheme、host、port 精确匹配）授予单一 `preview_capture`
命令权限。跨源预览 iframe、同源新窗口与 splash MUST NOT 能调用 `preview_capture`。桌面壳
SHALL 在注入的桌面标记中向主窗口报告截图能力可用；截图命令 MUST 不接收文件路径、URL 或
shell 参数，只返回自己 WebView 的裁剪像素并可选写入剪贴板。其他 Tauri command 仍 MUST 被
ACL 拒绝。

#### Scenario: 主窗口仅获单一截图权限
- **WHEN** 主窗口 pi-star 页面调用 `preview_capture`
- **THEN** 调用被允许；主窗口调用 `desktop_action`、文件系统、shell 或窗口控制等其他命令
  仍被 ACL 拒绝

#### Scenario: 跨源预览 iframe 越权被拒
- **WHEN** direct 或 proxy 预览 iframe 内尝试调用 `preview_capture` 或 `desktop_action`
- **THEN** ACL 拒绝调用，桌面壳不执行任何截图或操作

#### Scenario: 同源新窗口与 splash 不获得权限
- **WHEN** 同源 `window.open` 新窗口或 splash 尝试调用 `preview_capture`
- **THEN** 调用被 ACL 拒绝

#### Scenario: 能力指示仅主窗口可见
- **WHEN** 主窗口页面读取桌面标记
- **THEN** 标记报告 `capture: true`；普通浏览器没有该标记，其他窗口不报告截图能力
