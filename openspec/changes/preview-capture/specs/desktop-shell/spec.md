# Spec Delta

## MODIFIED Requirements

### Requirement: 主窗口与原生装饰

主窗口 SHALL 使用系统原生装饰，标题为 `Pi Star`，初始尺寸 1280×840，最小尺寸 900×600，加载
`http://127.0.0.1:<port>/`。桌面壳 MUST NOT 为主窗口授予通用 Tauri IPC 权限；仅 MAY 在创建
主窗口时为精确的 pi-star 控制台 origin 与 `main` 窗口动态授予单一 `preview_capture` 命令的
运行时 capability（详见「桌面标记与权限边界」）。其他命令、其他窗口与同源新窗口的权限边界不变。

#### Scenario: 原生窗口边框

- **WHEN** 主窗口打开
- **THEN** 窗口由操作系统提供标题栏、最小化、最大化和关闭按钮

#### Scenario: 主窗口无 IPC 权限

- **WHEN** 主窗口页面尝试调用除精确 origin 的 `preview_capture` 以外的任意 Tauri command
- **THEN** 调用被 ACL 拒绝，页面无法访问文件系统、shell 或窗口控制

### Requirement: 桌面标记与权限边界

桌面壳 SHALL 在页面脚本执行前注入只读的
`window.__PI_STAR__ = { version, desktop: true, platform, shell: "tauri", capture?: boolean }`。
`capture: true` MUST 只在具备 `preview_capture` capability 的 `main` 窗口注入；其他窗口与
普通浏览器 MUST 不报告该能力。主窗口 MUST NOT 获得窗口控制、文件系统、shell 或通用自定义命令
权限；除精确 pi-star 控制台 origin 的 `main` 窗口可调用 `preview_capture` 外，其余自定义命令
MUST 被拒绝。只有内置 splash（local origin）MAY 调用 `desktop_action` 完成重试、退出和打开
日志；同源 `window.open` 新窗口 MUST NOT 获得 `preview_capture` 权限。`preview_capture` MUST
只接受经过校验的 CSS 像素矩形与 viewport 尺寸，MUST NOT 接收文件路径、URL 或外部命令参数。

#### Scenario: 普通浏览器

- **WHEN** 同一页面在普通浏览器打开
- **THEN** `window.__PI_STAR__` 不存在，页面行为与现在一致，不显示桌面截图入口

#### Scenario: 桌面 webview

- **WHEN** 主窗口加载 pi-star 页面
- **THEN** `window.__PI_STAR__.desktop === true` 且 `capture === true`，主页面可以调用
  `preview_capture`，但没有其他 Tauri command 可用

#### Scenario: 远程页面越权

- **WHEN** 主窗口页面尝试调用 splash 可用的 `desktop_action` 或任意其他命令
- **THEN** ACL 拒绝调用，桌面壳不执行任何操作

#### Scenario: 跨源预览 iframe 越权

- **WHEN** 预览 iframe（目标 dev server origin 或 proxy 回环端口）内尝试调用
  `preview_capture` 或 `desktop_action`
- **THEN** ACL 按发起请求的 frame origin 拒绝调用，桌面壳不执行截图或操作

#### Scenario: 新窗口与 splash 不获得截图能力

- **WHEN** 同源 `window.open` 新窗口或 splash 尝试调用 `preview_capture`
- **THEN** 调用被 ACL 拒绝，且其桌面标记不报告 `capture: true`

#### Scenario: splash 重试

- **WHEN** 用户在本地 splash 点击“重试”
- **THEN** splash 通过 `desktop_action("retry")` 触发重启
