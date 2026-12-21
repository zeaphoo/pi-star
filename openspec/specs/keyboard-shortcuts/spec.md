# keyboard-shortcuts Specification

## Purpose
定义 Pi Star 在桌面壳与网页模式下的统一快捷键系统：单一命令注册表与解析器、平台与布局匹配、
作用域与优先级、终端/编辑器/输入法边界、桌面默认键位与原生菜单协作、可发现与可查找的帮助/
命令面板/设置/文档、用户覆盖与冲突检测，以及保持与 pi-web 共享层可同步的约束。

## Requirements

### Requirement: 单一命令注册表

App SHALL 用一份命令注册表定义所有应用级语义动作，每个动作 MUST 有稳定的语义 ID（例如
`session.new`、`view.terminal`、`dock.toggle`）。注册表 MUST 声明命令的本地化标签 key、分类、
按平台的默认键位、作用域/启用条件、是否允许在终端焦点下触发，以及是否由原生菜单拥有。
菜单、按钮提示、命令面板、快捷键帮助、Settings › Shortcuts 与用户文档 MUST 从同一份命令元数据
派生，MUST NOT 另写互相独立的键位表。

#### Scenario: 菜单显示当前键位

- **WHEN** 桌面菜单或 App 菜单展示“新建会话”
- **THEN** 它显示的键位来自注册表，并在 macOS 显示 `⌘N`、在 Windows/Linux 显示 `Ctrl+N`
- **AND** 与快捷键帮助、Settings、用户文档中显示的键位一致

#### Scenario: 默认键位无冲突

- **WHEN** 注册表加载任一平台 preset
- **THEN** 同一作用域或重叠作用域内不存在两个命令绑定到同一 chord
- **AND** 自动测试会报告任何冲突

#### Scenario: 命令禁用

- **WHEN** 命令的启用条件不满足或没有处理函数
- **THEN** 快捷键不会执行该命令
- **AND** 命令面板/帮助可以显示其不可用原因

### Requirement: 统一解析与作用域优先级

App SHALL 通过单一的键盘事件入口解析全局与工作区快捷键，优先级 MUST 为：模态弹窗或顶层菜单
> 聚焦组件（菜单、列表、输入框、编辑器、终端） > 工作区 > 应用全局。解析器 MUST 尊重已经被
更近处理器标记的 `defaultPrevented`，MUST 根据当前上下文快照判定作用域，MUST NOT 依赖分散的
组件级全局 `window` 监听。重复按键（`event.repeat`）默认 MUST NOT 重复触发一次性命令。

#### Scenario: 菜单打开时按 Esc

- **WHEN** 一个菜单或顶层弹窗打开且用户按 `Escape`
- **THEN** 只关闭最上层，不会同时停止正在运行的 Agent

#### Scenario: 输入框内按普通字母

- **WHEN** 焦点在 Composer 或重命名输入框中，用户输入字母
- **THEN** 不触发任何全局单字母命令

#### Scenario: 终端焦点下按保留键

- **WHEN** 焦点在终端且用户按下 shell 常用键（如 Windows/Linux 的 `Ctrl+C`、`Ctrl+K`、
  `Ctrl+W`、`Ctrl+L`、`Ctrl+F`、`Ctrl+T`、`Ctrl+R`）
- **THEN** 按键交给 PTY，不触发未声明允许终端触发的应用命令

#### Scenario: 终端内仍可用命令面板

- **WHEN** 焦点在终端且用户按下 `Mod+Shift+P` 或 `F6`
- **THEN** 命令面板打开 / 焦点区域切换，不被终端吞掉

#### Scenario: 编辑器内按 Mod+/

- **WHEN** 焦点在文件编辑器且用户按下 `Mod+/`
- **THEN** 文本编辑器保留该键（不被全局快捷键帮助拦截）

### Requirement: 平台与键盘布局匹配

App MUST 将 `Mod` 映射为 macOS 的 `Command` 与 Windows/Linux 的 `Control`。字母键 SHALL 按
`event.key` 匹配以跟随用户键盘布局；仅在 dead key（如 macOS `Option+N` 报 `key === "Dead"`）时
MAY 回退到物理 `code`。当 Windows/Linux 上 `Ctrl+Alt` 实际是 AltGr 且产生可打印字符时，匹配器
MUST 将其视为用户输入而不是快捷键。App MUST NOT 在 Windows/Linux 新增 `Ctrl+Alt+字母` 作为
默认快捷键。`Ctrl+Tab` 等显式 `Ctrl` 绑定 MUST 在所有平台按物理 `Control` 匹配，不得在 macOS
被映射为 `Command`。

#### Scenario: macOS dead key

- **WHEN** macOS 用户在美式/ABC/英式布局按下 `⌥N` 且浏览器/WebView 报告 `key: "Dead"`、
  `code: "KeyN"`
- **THEN** dead-key 回退规则仍能正确匹配 `Option+N` 相关绑定

#### Scenario: Windows AltGr

- **WHEN** 波兰布局用户按下 AltGr+N 并产生字符 `ń`
- **THEN** 该事件不触发 `Ctrl+Alt+N` 命令，字符按输入处理

#### Scenario: Dvorak 布局

- **WHEN** 用户在 Dvorak 布局按下产生字母 `n` 的键
- **THEN** 以字母匹配的快捷键跟随该布局生效，而不是按物理位置错误匹配

### Requirement: IME 与组合输入保护

所有全局与菜单快捷键匹配 MUST 在 `isComposing` 或 `keyCode === 229` 时跳过；Composer MUST 保留
`compositionend` 后短暂 Enter 宽限，避免 Safari 等把组合结束后的 Enter 当作发送。菜单的
`Escape` 处理 MUST 同样跳过正在取消组合输入的 Esc。

#### Scenario: 中文输入法按 Esc

- **WHEN** 用户在输入框中用 IME 输入候选且按 `Esc` 取消候选
- **THEN** 只取消候选，不关闭上层弹窗/菜单，也不停止 Agent

#### Scenario: 组合结束后立即按 Enter

- **WHEN** 输入法组合刚结束、用户在宽限时间内按 Enter
- **THEN** Enter 不会误发送消息

#### Scenario: PopupMenu 打开时组合输入

- **WHEN** 某个可输入菜单项或搜索框正在组合输入，用户按 `Esc`
- **THEN** 菜单不因该 Esc 被关闭

### Requirement: 桌面与 Web 平台预设

快捷键默认值 MUST 区分桌面模式与浏览器模式。桌面模式 MUST 使用平台原生键位；浏览器模式 MUST
保留 Web 安全键位（包括 `Ctrl+Alt+N` 新建会话）并 MUST NOT 启用会与浏览器保留键冲突的桌面键。
桌面端旧的 `Ctrl+Alt+N` MAY 作为隐藏过渡别名保留，但 MUST NOT 出现在菜单、帮助或文档中。

#### Scenario: 桌面端新建会话

- **WHEN** 用户在 macOS 桌面端按 `⌘N`（或 Windows/Linux 按 `Ctrl+N`）
- **THEN** 在当前/最近活动项目新建会话

#### Scenario: 浏览器模式新建会话

- **WHEN** 用户在普通浏览器页面按 `Ctrl+Alt+N`
- **THEN** 新建会话，行为与当前版本一致

### Requirement: 桌面默认键位

桌面模式 SHALL 至少提供以下核心命令及默认键位（`⌘` 对应 Windows/Linux 的 `Ctrl`）：
新建会话 `Mod+N`、打开项目 `Mod+O`、快速打开 `Mod+P`、命令面板 `Mod+Shift+P`、设置 `Mod+,`、
主视图切换 `Mod+1…6`、开关左侧栏 `Mod+B`、开关右侧 Dock `Mod+Shift+B`、下一/上一标签
`Ctrl+Tab` / `Ctrl+Shift+Tab`、关闭当前标签 `Mod+W`、关闭窗口 `Mod+Shift+W`、上下文新建标签
`Mod+T`、重新打开标签 `Mod+Shift+T`、当前视图查找 `Mod+F`、下一/上一焦点区域 `F6` /
`Shift+F6`、停止 Agent `Esc`、快捷键帮助 `Mod+/`。

#### Scenario: 切换终端主视图

- **WHEN** 用户在桌面端按 `⌘5`（或 `Ctrl+5`）
- **THEN** 主视图切换到 Terminal

#### Scenario: 快捷键帮助

- **WHEN** 用户在非输入、非编辑器区域按 `⌘/`（或 `Ctrl+/`）
- **THEN** 打开快捷键帮助浮层；在输入框与编辑器内该键不抢输入

### Requirement: 桌面标签与查找键位边界

`Mod+W` MUST 仅关闭当前工作区可关闭的标签，不绕过窗口关闭确认，且在没有可关闭标签时 MUST 为空
操作（不回退关窗）；Windows/Linux 另支持 `Ctrl+F4` 关闭标签。`Mod+T` 在 Chat 视图 MUST NOT
绑定。`Mod+F` 在 Chat 视图 MUST 为空操作，终端焦点下 MUST 透传。缩放、全屏、最小化由
WebView/操作系统或 macOS 原生菜单提供，不占用页面快捷键。

#### Scenario: 无标签时按关闭标签

- **WHEN** Chat 视图没有可关闭的工作区标签，用户按 `Mod+W`
- **THEN** 不执行关闭窗口，也不产生错误

#### Scenario: Chat 视图内查找

- **WHEN** 用户在 Chat 视图按 `Mod+F`
- **THEN** 不触发页面查找、不阻止浏览器/WebView 默认行为，也不产生错误提示

### Requirement: 终端按键策略

终端焦点下应用 MUST 默认透传按键；注册表 MUST 为每条命令声明终端策略：`allow`（终端可触发）、
`mod-only`（仅 macOS `Command` 可触发，Windows/Linux `Ctrl` 透传）或 `block`（始终透传）。现有
终端复制/粘贴例外 MUST 保持。解析器 MUST 为被作用域排除的命令返回可测试的跳过原因（如
`blocked-by-terminal`、`blocked-by-terminal-ctrl`）。策略清单与 Windows/Linux 保留键见
`design.md` 第 5 节与 `shortcuts-reference.md`。

#### Scenario: 终端保留键透传

- **WHEN** 焦点在终端且用户按下 shell 常用键（如 Windows/Linux 的 `Ctrl+C`、`Ctrl+K`、
  `Ctrl+W`、`Ctrl+L`、`Ctrl+F`、`Ctrl+T`、`Ctrl+R`）
- **THEN** 按键交给 PTY，不触发未声明允许终端触发的应用命令

#### Scenario: 终端内仍可用命令面板

- **WHEN** 焦点在终端且用户按下 `Mod+Shift+P` 或 `F6`
- **THEN** 命令面板打开 / 焦点区域切换，不被终端吞掉

### Requirement: 编辑器与输入区域边界

编辑器与输入区域 MUST 优先获得编辑键（如 `Mod+S`、`Mod+F`、`Tab`/`Shift+Tab`、撤销、剪贴板、
发送）；单字母全局命令 MUST NOT 在输入框或编辑器内触发；`Mod+/` 在输入框与编辑器内 MUST NOT
抢键。解析器 MUST 为被作用域排除的命令返回可测试的跳过原因（如 `blocked-by-input`、
`blocked-by-editor`）。

#### Scenario: 编辑器内按 Mod+/

- **WHEN** 焦点在文件编辑器且用户按下 `Mod+/`
- **THEN** 文本编辑器保留该键（不被全局快捷键帮助拦截）

#### Scenario: 终端内 Ctrl+C

- **WHEN** 终端有运行中的前台进程且用户按 `Ctrl+C`
- **THEN** 中断信号发送给 PTY，不停止 Agent

#### Scenario: 终端有选区复制

- **WHEN** 终端中存在文本选区且用户按 `Mod+C`
- **THEN** 复制选区，不向 PTY 发送 `Ctrl+C`

#### Scenario: 编辑器保存

- **WHEN** 焦点在文件文本编辑器且用户按 `Mod+S`
- **THEN** 保存当前文件，不被全局命令截获

### Requirement: 原生菜单与单一 owner

macOS 桌面壳 SHALL 提供原生应用菜单，包含 App 菜单（About / Settings / Hide / Quit）、Edit 标准
角色、View（主视图/面板等）、Window（最小化/关闭窗口）与 Help（快捷键帮助等）。每个 chord
MUST 只有一个 owner：要么由原生菜单 accelerator 拥有并经由同一命令 ID 派发到页面，要么由页面
dispatcher 拥有；MUST NOT 两边同时监听导致重复执行。原生菜单事件 MUST 通过只读命令桥进入页面
同一 dispatcher，MUST NOT 为此扩大主窗口 Tauri IPC 权限或暴露任意桌面命令。退出与关闭窗口确认
MUST 继续由现有壳逻辑处理。

#### Scenario: 原生菜单触发命令

- **WHEN** 用户点击 macOS 菜单中的“新建会话”
- **THEN** 页面 dispatcher 收到同一个 `session.new` 命令并执行一次，不出现两次新建

#### Scenario: macOS Edit 菜单不破坏终端复制粘贴

- **WHEN** macOS 终端有文本选区，用户按 `⌘C`；或按 `⌘V`
- **THEN** 选区被复制 / 剪贴板被粘贴到 xterm，原生 Edit 菜单 accelerator 不吞掉终端处理

#### Scenario: 主窗口权限不扩大

- **WHEN** 检查 `app/capabilities/default.json` 与页面桥
- **THEN** 主窗口仍不能调用任意 Tauri command；菜单桥只派发有限命令 ID

#### Scenario: 退出仍有确认

- **WHEN** 有会话正在运行时用户按 `⌘Q` 或关闭窗口
- **THEN** 沿用现有退出/关窗确认流程，快捷键系统不绕过它

### Requirement: 可发现与可查找

App MUST 提供多种查找快捷键的方式：
1. 命令面板（`Mod+Shift+P`）可搜索并执行所有注册命令；
2. 快捷键帮助浮层（`Mod+/`）可按分类浏览、按动作名/键位搜索，并支持按下组合键反查匹配命令；
3. Settings › Shortcuts 可搜索、筛选、查看作用域与修改状态；
4. 菜单项、按钮 tooltip 与 `aria-keyshortcuts` 显示平台键帽；
5. 用户文档 `docs/keyboard-shortcuts.md` 与 `docs/keyboard-shortcuts.zh-CN.md` 按场景列出键位、
   作用域与说明，并附按按键反查表。
搜索 MUST 支持本地化标签、英文别名/关键词与键位字符串。文档与帮助中的默认键位 MUST 与注册表
一致。

#### Scenario: 按动作名搜索命令

- **WHEN** 用户打开命令面板输入“终端”或“terminal”
- **THEN** 列出与终端相关的命令及其平台键位和禁用原因

#### Scenario: 按按键反查

- **WHEN** 用户打开快捷键帮助并按下 `⌘5`（或 `Ctrl+5`）
- **THEN** 帮助高亮“切换到 Terminal”这一条

#### Scenario: 文档一致性

- **WHEN** 注册表默认键位变更
- **THEN** 文档同步检查/生成步骤失效并提示更新，不会留下过期键位表

### Requirement: 共享组件键盘行为对齐

App MUST 统一现有菜单与列表的键盘语义：
- `SidebarMenu` 与 `PopupMenu` 的菜单项 `shortcut` 字母 MUST 都能激活对应项（忽略大小写、跳过
  禁用项），并保持方向键/Home/End/Enter/Space/Tab/Esc、首字母跳转、IME 保护与焦点归还；
- `MainViewTabs` 与 `TerminalWorkspace` 标签等 tablist MUST 支持左右方向键/Home/End 与 roving
  `tabIndex`；
- 现有的 `Q` 引用、`Mod+I` 行引用、`Mod+S` 保存、Trace 键盘导航、分割条方向键、堆叠弹窗 Esc
  与焦点归还 MUST 不回归。

#### Scenario: 菜单字母激活

- **WHEN** 会话或右键菜单打开，用户按某项右侧显示的字母（如重命名 `R`）
- **THEN** 执行该项；若该项禁用则跳过并继续按菜单规则处理

#### Scenario: 主视图方向键

- **WHEN** 焦点在 MainViewTabs 的某个标签上，用户按 `→`
- **THEN** 焦点与选中项移动到下一个主视图，Home/End 到首尾

#### Scenario: 引用不回归

- **WHEN** 用户在聊天中选中文本并按下 `Q`
- **THEN** 仍按现有行为引用选中文本

### Requirement: 用户覆盖与冲突检测

App SHALL 允许用户按命令覆盖页面拥有的键位，并持久化本地覆盖。保存前 MUST 规范化 chord、校验
合法性并检测同作用域/重叠作用域冲突；冲突 MUST 拒绝保存并说明冲突命令。App MUST 提供单条
与全部重置；损坏/未知的覆盖数据 MUST 被忽略并回退默认。首版原生菜单拥有的系统/应用级键位
MUST 标记为“原生锁定”，在设置中显示原因，MUST NOT 允许覆盖；该锁定 MUST 只在 macOS 桌面 preset
生效，Windows/Linux 页面拥有的同名命令仍可按页面命令覆盖。

#### Scenario: 修改键位冲突

- **WHEN** 用户把 `view.code` 改为已被 `view.chat` 使用的同作用域 chord
- **THEN** 保存被拒绝，并提示与“切换到 Chat”冲突

#### Scenario: 重置默认

- **WHEN** 用户点击恢复默认
- **THEN** 所有覆盖清除，键位回到当前平台 preset

#### Scenario: 损坏覆盖数据

- **WHEN** localStorage 中的覆盖数据不是合法 JSON 或包含未知命令 ID
- **THEN** App 不崩溃，忽略该部分并继续使用默认键位

### Requirement: 与 pi-web 共享层的同步边界

Composer 的按键决策 SHALL 从 pi-web 的 `lib/composer-keys.ts` 移植（含参数补全、extension UI
保护与 IME 宽限）而不是继续在 `ChatInput.tsx` 内维护分叉旧逻辑。桌面专属的注册表、平台
preset、原生菜单桥、命令面板/帮助/设置与快捷键文档 MUST 位于 pi-star 本地新增层，MUST NOT
要求 pi-web 跟随改动；对共享组件的键盘修复 SHOULD 保持可回流的最小改动。

#### Scenario: Composer 决策一致

- **WHEN** slash/@/历史/参数补全菜单同时满足条件或 extension UI 打开时按键
- **THEN** 菜单接管顺序与 pi-web 的纯函数规则一致，并有对应单测

#### Scenario: 桌面专属层隔离

- **WHEN** 检查 pi-star 的快捷键设计相关文件
- **THEN** 桌面 preset 与原生菜单逻辑不依赖 pi-web 的浏览器路由/Next 运行时，可在 pi-star 独立构建

### Requirement: 可测试性

快捷键核心逻辑 MUST 以纯函数实现并覆盖单元测试：按键归一化/匹配、平台键帽/aria、作用域解析与
跳过原因、默认注册表冲突、覆盖与冲突检测、IME/AltGr/dead key/重复键。关键用户路径 MUST 有 e2e
覆盖：Esc 分层、桌面/Web 新建会话、主视图切换、侧栏/Dock 开关、标签切换与关闭、F6 焦点切换、
命令面板执行、帮助搜索与按键反查、终端保留键透传与复制粘贴、IME Enter 不误发。

#### Scenario: 纯逻辑测试

- **WHEN** 运行前端单测
- **THEN** shortcuts 相关模块、移植的 composer-keys 与菜单键盘测试全部通过

#### Scenario: 关键路径 e2e

- **WHEN** 运行 e2e 测试套件
- **THEN** 上述关键路径在桌面壳/等价桌面上下文与浏览器模式下通过

### Requirement: 性能、无障碍与可维护性

App MUST 只挂一个全局 keydown 监听，按键处理 MUST NOT 导致整个 App 重渲染，上下文读取 MUST 使用
ref 或轻量 store。菜单与 tablist 的 `role`、`aria-selected`、`aria-keyshortcuts`、焦点归还与
roving tabindex MUST 保持正确，快捷键 MUST NOT 吞掉 `Tab` 的正常焦点遍历。默认键位 MUST 只有
一份来源，文档/帮助/菜单/设置的一致性 MUST 由自动测试或生成步骤保障。原生菜单桥 MUST 只传
命令 ID，MUST NOT 新增主窗口 Tauri IPC/ACL。

#### Scenario: 按键不触发全 App 重渲染

- **WHEN** 用户按下任一快捷键
- **THEN** 只有命中的命令处理器与必要的 UI 状态更新，不因按键本身重渲染整个 App

#### Scenario: Tab 焦点遍历

- **WHEN** 用户按 `Tab` 在界面控件间移动焦点
- **THEN** 焦点按正常顺序移动，不被快捷键系统拦截

#### Scenario: 一致性由测试保障

- **WHEN** 默认键位或文档变更而另一处未同步
- **THEN** 自动测试或生成步骤失败并指出不一致
