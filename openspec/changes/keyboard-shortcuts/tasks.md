# Tasks

## 0. 评审与范围确认

- [x] 0.1 评审 `design.md` 的 Open Questions：确认 `Mod+T` 在 Chat 视图不绑定、`Mod+W` 仅关标签
      且无标签时 no-op、快捷键帮助用 `Mod+/` 且在编辑器/输入框内不抢、Windows/Linux 不加原生
      菜单栏、首版覆盖只做本地、终端采用 allow/mod-only/block 三档、缩放/全屏/最小化交给壳；
      验证：结论记录到 `design.md` 并更新 `shortcuts-reference.md`
- [ ] 0.2 确认桌面 P0 键位表与 `shortcuts-reference.md` 无冲突，确认 pi-web 共享层与 pi-star
      桌面扩展层的边界；验证：评审通过

## 1. 纯逻辑核心（shortcuts 模块）

- [ ] 1.1 新建 `ui/src/lib/shortcuts/types.ts`：命令 ID、平台、作用域、键位、上下文快照、解析
      结果等类型；验证：`tsc --noEmit` 通过
- [ ] 1.2 新建 `match.ts` 与单测：Mod 映射、`event.key` 布局匹配、dead key `code` 回退、AltGr
      字符识别、IME/重复键保护；验证：mac/win/linux/web 四平台用例通过
- [ ] 1.3 新建 `keycap.ts` 与单测：平台键帽显示（`⌘N` / `Ctrl+N`）、`aria-keyshortcuts` 格式化、
      chord 解析/规范化；验证：往返与显示用例通过
- [ ] 1.4 新建 `registry.ts` 与 `defaults.ts`：声明全部现有与新增命令的 ID、i18n key、分类、
      搜索别名、平台键位、作用域/终端策略（allow/mod-only/block）/`allowInInput`/`allowInEditor`/
      原生锁定标记；验证：默认注册表冲突检查单测通过
- [ ] 1.5 新建 `resolver.ts` 与单测：作用域优先级、`defaultPrevented`、终端/输入框/编辑器排除与
      跳过原因、disabled 原因；验证：纯函数测试通过
- [ ] 1.6 新建 `overrides.ts` 与单测：本地覆盖读写、规范化、冲突检测、重置、损坏/未知数据回退；
      验证：覆盖与冲突用例通过

## 2. 共享键盘行为对齐

- [ ] 2.1 从 pi-web 移植 `lib/composer-keys.ts` 及其测试，替换 `ChatInput.tsx` 内联
      `handleKeyDown`，补齐参数补全与 extension UI 保护；验证：composer 决策单测与
      `ChatInput` 相关测试通过，页面行为无回归
- [ ] 2.2 对齐 `PopupMenu.jsx` 与 `SidebarMenu`：`shortcut` 字母激活对应项（忽略大小写、跳过
      禁用项）、Escape/Home/End 行为一致、补 `isComposing` / `keyCode 229` 保护；验证：
      菜单键盘单测与 Playwright 用例通过
- [ ] 2.3 给 `ContextMenuProvider` / `FileExplorer` 等需要字母快捷键的菜单项补上 `shortcut` 字段
      （或移除误导性提示）；验证：菜单项提示与按键行为一致
- [ ] 2.4 补齐 `MainViewTabs` 与 `TerminalWorkspace` 标签的左右/Home/End roving tabindex；验证：
      键盘单测/Playwright 通过
- [ ] 2.5 确认现有局部键位不回归：`Q` 引用、`Mod+I` 行引用、`Mod+S` 保存、Trace 导航、分割条
      方向键、堆叠弹窗 Esc/焦点归还；验证：既有单测与 e2e 通过

## 3. 注册表接入现有 App

- [ ] 3.1 新建 `ShortcutProvider` / `useShortcuts`：唯一 window keydown 监听、上下文快照、
      `registerCommandHandler`、命令 dispatch 与按键不引发全局重渲染；验证：React 集成单测 +
      手工确认性能
- [ ] 3.2 将现有全局行为迁入注册表：`Esc` 停止 Agent（保留分层）、`Ctrl+Alt+N` 新建会话；
      Web 模式行为不变；验证：既有 `useKeyboardShortcuts.test.mjs` 迁移/扩充通过
- [ ] 3.3 接入 `isDesktop()` 平台 preset 与隐藏兼容别名：桌面 `Mod+N` 新建会话，Web 保留
      `Ctrl+Alt+N`；验证：桌面与浏览器两种模式单测/手工验证
- [ ] 3.4 统一键帽显示：替换硬编码的 `Ctrl/Cmd+Enter`、`Alt/Option+Enter` 等提示，补齐五套
      locale 文案；验证：`tsc` 的 `Record<MessageKey,string>` 检查通过

## 4. 桌面核心快捷键

- [ ] 4.1 实现项目/会话命令：打开项目 `Mod+O`、快速打开 `Mod+P`（文件+会话，按当前视图排序）、
      设置 `Mod+,`；验证：命令执行单测/Playwright 通过
- [ ] 4.2 实现主视图切换 `Mod+1…6`、侧栏 `Mod+B`、右侧 Dock `Mod+Shift+B`、F6/Shift+F6 焦点
      区域切换；验证：桌面端 e2e 与浏览器端不触发桌面保留键
- [ ] 4.3 实现标签命令：`Ctrl+Tab`/`Ctrl+Shift+Tab`、`Mod+W`（Windows/Linux 另支持 `Ctrl+F4`）
      关闭当前工作区可关闭标签、`Mod+T` 上下文新建标签（Chat 不绑定）、`Mod+Shift+T` 重开；
      验证：文件/Diff/终端/预览标签流程 e2e，终端焦点下 Windows/Linux `Ctrl+T/W` 透传 PTY
- [ ] 4.4 实现当前视图查找 `Mod+F`（编辑器/文件/Diff/预览；Chat no-op；终端透传）与快捷键帮助
      入口 `Mod+/`（输入框/编辑器不抢键）；验证：输入框/编辑器/终端不抢键，错误作用域有跳过原因
- [ ] 4.5 注册现有上下文命令（保存、行引用、引用等）到命令表用于帮助/设置展示，但保持其组件
      内作用域与默认行为；验证：帮助/设置显示与实际一致

## 5. 原生菜单与桌面壳

- [ ] 5.1 在 `app/src` 新增 macOS 原生菜单（可独立 `menu.rs`）：App（About/Settings/Hide/Quit）、
      Edit 标准角色、View（主视图/面板）、Window（最小化/关闭窗口 `Mod+Shift+W`）、Help
      （快捷键帮助）；验证：`cargo check` + macOS 实机菜单显示正确
- [ ] 5.2 实现单一 owner：macOS 原生菜单拥有项经有限命令桥（`eval` 派发只含 command id 的
      `pi-star:command` 事件）进入页面 dispatcher，页面不重复监听这些 chord；验证：每个命令只
      执行一次；不扩大 `app/capabilities/default.json` 的主窗口权限
- [ ] 5.3 确认退出/关闭窗口仍走 `quit.rs` / `window.rs` 确认流程，`Mod+W` 不关闭窗口；验证：
      运行中会话存在时按 `⌘Q` / `⌘Shift+W` 弹出确认，`⌘W` 仅关标签
- [ ] 5.4 Windows/Linux：保持自定义顶栏，快捷键由页面 dispatcher 拥有；验证：`Alt+F4`/关闭
      按钮仍走确认流程，核心键位在 WebView2/WebKitGTK 可用（若决定加原生菜单栏，另建任务并
      遵守单一 owner）
- [ ] 5.5 验证 macOS 原生 Edit 菜单的 Copy/Paste role 不吞掉 xterm 的选区复制/粘贴；若被
      拦截，改走有限命令桥或调整 role，并补测试/记录验证结果

## 6. 可发现性与快速查找

- [ ] 6.1 实现命令面板（`Mod+Shift+P`）：分类列表、按本地化标签/英文别名/关键词/键位搜索、
      显示键帽与禁用原因、Enter 执行、Esc 关闭并归还焦点；验证：组件单测 + e2e
- [ ] 6.2 实现快捷键帮助浮层（`Mod+/`）：分类浏览、搜索、平台键帽、按下组合键反查模式；
      验证：组件单测 + e2e（如 `⌘5`/`Ctrl+5` 高亮 Terminal）
- [ ] 6.3 在 `SettingsPanel` 新增 Shortcuts 分区（`settings-navigation.ts` 加入 section）：
      搜索/筛选/分类、修改/冲突提示/重置、显示作用域与“原生锁定”原因；验证：组件单测 +
      修改键位后实际生效 e2e
- [ ] 6.4 菜单项、按钮 tooltip、`aria-keyshortcuts` 统一使用平台键帽；验证：抽查菜单/工具栏/
      引用/模型列表提示与帮助一致

## 7. 用户覆盖与冲突

- [ ] 7.1 接入 `overrides` 持久化（`pi-star:shortcut-overrides`）与 resolver；修改后立即生效、
      刷新后保留；验证：重载后键位保持，损坏数据回退默认
- [ ] 7.2 冲突检测 UI：保存冲突键位时拒绝并说明冲突命令；原生锁定项不可编辑并显示原因；
      验证：冲突/锁定/重置用例通过
- [ ] 7.3 单条重置与全部恢复默认；验证：重置后回到平台 preset

## 8. 文档、帮助与快速参考

- [ ] 8.1 新增用户文档 `docs/keyboard-shortcuts.md` 与 `docs/keyboard-shortcuts.zh-CN.md`：
      按场景分组、Mac / Win-Linux 键位、作用域、终端保留键规则、按按键反查表；由脚本从注册表
      生成或由测试校验一致；验证：生成/校验测试通过
- [ ] 8.2 更新本变更 `shortcuts-reference.md`：实现完成后把“规划”更新为最终默认键位与状态，
      保留现状/规划对照或改为最终版本；验证：与 `defaults.ts` 一致
- [ ] 8.3 新增 topic note `docs/agents/shortcuts.md` 并在 `AGENTS.md` 的 topic 列表登记，记录
      快捷键架构、作用域/终端边界、原生菜单 owner 规则、与 pi-web 同步约束及 `Files:` 列表；
      验证：`ui/src/app/agent-docs.test.mjs` 通过
- [ ] 8.4 更新 `CHANGELOG.md` 的 `Unreleased` 段落（英文在前、中文在后），保持用户可见效果
      描述；验证：发布脚本的 CHANGELOG 检查通过

## 9. 测试、验收与收尾

- [ ] 9.1 补齐纯逻辑/组件/文档一致性单测：match/keycap/resolver/overrides/registry 冲突、
      composer-keys、菜单字母与 IME、tablist、文档同步；验证：`npm test` 全绿、`tsc --noEmit`
- [ ] 9.2 补齐 e2e：Esc 分层、桌面 `Mod+N` 与 Web `Ctrl+Alt+N`、主视图切换、侧栏/Dock、标签
      切换/关闭、F6、命令面板执行、帮助搜索与按键反查、终端保留键透传/复制粘贴、IME Enter
      不误发；验证：`npm run test:e2e` 全绿
- [ ] 9.3 手工验收矩阵：macOS / Windows / Linux 桌面壳与浏览器页面各走一遍核心键位与菜单，
      确认键帽符号、终端、输入法、退出确认、焦点归还；验证：记录结果，无回归
- [ ] 9.4 运行 `openspec validate keyboard-shortcuts --strict` 通过；验证：结构/内容校验无错误

## Workflow follow-up

- 实现完成并全部验证后运行 `openspec archive keyboard-shortcuts`，把 `keyboard-shortcuts` 能力
  写入主 specs。
- 若后续需要原生菜单键位也可用户自定义、或增加应用级 global hotkey，另开变更；不要在本变更上
  扩大 Tauri IPC/ACL 或引入 `tauri-plugin-global-shortcut`。
- 与 pi-web 共享层的修复（`composer-keys`、菜单键盘/IME、tablist roving）优先保持可回流形式，
  按 `docs/upstream-pi-web.md` 的合并流程处理。
