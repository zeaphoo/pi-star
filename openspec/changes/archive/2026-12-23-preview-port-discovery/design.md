# Design

## Context

动机见 `proposal.md`，行为契约见 `specs/preview-port-discovery/spec.md`。

现状关键事实：

- Web 预览目标发现目前是**纯前端文本规则**：`ui/src/lib/preview-urls.ts` 从终端 PTY 数据帧
  （每终端保留 2 KiB tail）与任务输出（`PreviewWorkspace.tsx` 每 5 秒轮询
  `GET /api/tasks/runs?cwd=&tail=400`）用正则提取 loopback/private `http(s)` URL，存在前端
  内存候选表中；空白 Web 标签和预览空状态显示候选，点击后创建/聚焦 Web 标签。
- `PreviewWorkspace.tsx` 的候选只在 workspace `active && root` 时轮询任务输出；`root` 是当前
  项目根（主视图与 dock 预览各自持有 projectKey/root）。
- 任务运行在 `pi-star-core::tasks::TaskRunner`：`TaskRun` 保存 `root`（项目根）、`pid`、`cwd`，
  `runs_for(root, tail)` 可按项目根过滤；任务进程由 pi-star 子进程派生，子孙进程需要进程树
  枚举。
- 终端 PTY 在 `pi-star-core::terminal::TerminalManager`：`TerminalRecord` 已保存
  `current_cwd`（Linux 上每 500ms 跟踪 `/proc/<pid>/cwd`），但尚未保存/暴露 shell 的 pid；
  创建时校验 `cwd` 为允许根。需要补充 `pid` 与初始 cwd 的读取接口用于归属判断。
- 预览代理在 `crates/pi-star/src/preview/mod.rs`：`PreviewRegistry` 有 no-proxy、无重定向的
  reqwest 客户端；`probe` 已有 2 秒超时、只读取至多 64 KiB HTML 的标题；HTTP 目标注册后由
  `POST /api/previews` 探活并启动独立回环代理。扫描阶段**不**注册目标、不启动代理。
- 允许根校验使用 `state.roots.is_allowed_existing`；项目 `cwd` 路由统一要求目录存在且在允许
  根内。

**依赖评审结论（实现时确认）**：Linux 仅使用 std/`/proc`；macOS 使用系统自带的 `ps`/`lsof`（带 2s 超时与 512 KiB 输出上限，失败静默降级），不引入 libproc 绑定；Windows 在 `crates/pi-star` 的 target 依赖中为 `windows-sys` 启用 IpHelper/WinSock/ToolHelp/Threading features，不引入新的第三方 crate。

## Goals / Non-Goals

**Goals:**

- 自动发现与当前项目关联的进程所拥有的 TCP 监听端口，并将其中的 HTTP 服务作为可选预览候选。
- 与现有文本 URL 候选合并去重，不破坏文本发现、历史地址与手动输入。
- 只读、短时、有界、可降级：不扫描无关服务，不探测任意本地端口，不返回命令行/环境变量。
- 服务端有缓存与并发上限；前端只在预览工作区可见时轮询，隐藏/卸载即停止。
- 三平台实现差异明确：默认 Linux 可覆盖 cwd 关联进程，macOS 尽力覆盖，Windows 基线为
  任务/终端进程树（平台能可靠获得 cwd 时再扩展）。

**Non-Goals:**

- 不做 UDP、Unix socket、HTTPS/TLS 证书探测，不做局域网/端口段扫描。
- 不返回进程命令行、环境变量、完整路径或用户信息；不提供 pid/端口参数供前端查询任意服务。
- 不自动打开页面、不自动调用 `POST /api/previews`、不自动创建代理监听器。
- 不替换或删除现有文本 URL 规则、最近历史与手动输入；不把候选持久化到 localStorage。
- 不停止、重启或修改任何进程；不读取/修改工作目录之外的文件内容。

## Decisions

### 1. 进程归属：只发现“项目关联进程”

服务端以请求的 `cwd`（规范化后必须通过 allowed root 校验）为项目根，按以下集合构造进程集合，
并加入它们的全部子孙进程（按 ppid 递归，设置深度/数量上限防止异常进程树）：

1. **项目任务运行**：`TaskRunner` 中 `run.root` 与项目根匹配（同一路径/在允许根内）的 run pid
   及其子孙。复用现有 `TaskRun.pid`/`root` 访问接口。
2. **项目终端 PTY**：`TerminalManager` 中与该终端关联的 shell pid 及其子孙。终端归属：
   - 优先使用平台可读的当前 cwd：当前 cwd 在项目根内则归属本项目；
   - 平台不能读取当前 cwd（或仅能跟踪初始目录）时，使用创建终端时的初始 cwd 判断是否在项目
     根内；Linux 上现有 `current_cwd` 跟踪继续生效，macOS 可用 `lsof`/libproc 查询 shell cwd，
     Windows 回落到初始 cwd。
   - 需要给 `TerminalRecord` 保存 `pid: Option<u32>` 与 `initial_cwd`，并提供只读列出接口
     （id、pid、initial cwd、current cwd、exited）。
3. **项目 cwd 的同用户进程（平台允许时）**：同一用户（或当前用户可读）的进程，其规范化 cwd
   位于项目根内，也视为关联进程（覆盖用户在外部终端/IDE 于项目目录启动的 dev server）。
   - Linux：遍历 `/proc/<pid>/cwd`（跳过无权限/已退出进程）。
   - macOS：通过 `lsof`/libproc 查询候选 pid 的 cwd；失败或超时则只用 1/2。
   - Windows：不依赖读取其他进程 cwd 的未公开 API，基线仅覆盖 1/2；若未来用稳定的平台 API
     可补上，不影响本规格的最低行为。
4. **排除自身**：始终排除 pi-star 服务进程自身（`std::process::id()`）拥有的监听端口、pi-star
   主服务端口（`state.server_port()`）以及它创建的预览代理端口；不得把 pi-star 自己的端口列
   为候选。

归属失败/权限不足/系统工具缺失时：返回已能发现的部分（可能为空），不报错、不阻塞预览。所有
进程枚举与端口读取在工作线程/阻塞池中执行，有时间与条目上限。

### 2. 平台监听端口与进程树适配

用 `trait ListeningPorts`（或等价平台模块）抽象，便于用假实现做单测：

| 平台 | TCP LISTEN 来源 | PID ↔ 进程树/cwd | 说明 |
| --- | --- | --- | --- |
| Linux | `/proc/net/tcp`、`/proc/net/tcp6`，仅 `LISTEN` 状态；socket inode 映射到 `/proc/<pid>/fd/*` 的 `socket:[inode]` | `/proc/<pid>/stat` 取 ppid 构造进程树，`/proc/<pid>/comm` 取进程名，`/proc/<pid>/cwd` 取 cwd | 跳过无权限/已退出条目；不同网络命名空间不保证；只扫描当前用户可读进程 |
| macOS | `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`（或 libproc 等价 API） | `ps -axo pid=,ppid=` 或 libproc 构造进程树；cwd 用 `lsof -a -p <pid> -d cwd -Fn`/libproc | 系统命令设置超时（约 2s）与输出上限；失败降级为任务/终端进程树 |
| Windows | `GetExtendedTcpTable`（`AF_INET`/`AF_INET6`、`TCP_TABLE_OWNER_PID_LISTENER`） | `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS)` 取 ppid/进程名；cwd 读取不做硬性要求 | 已在 `crates/pi-star/Cargo.toml` 的 Windows target 下启用 `windows-sys` 的 `Win32_NetworkManagement_IpHelper`/`Win32_Networking_WinSock`/`Win32_System_Diagnostics_ToolHelp`/`Win32_System_Threading` feature；不新增 crate |

数据归一为最小结构：`{ pid, process_name, bind_addr, port }`；不读取/不保存命令行、环境变量
或打开文件内容。平台枚举失败返回 `Ok(empty)` 或部分结果 + 可选诊断日志（仅服务端日志，不
传给前端错误细节）。

### 3. 地址归一化、过滤与去重

- 只保留 **TCP LISTEN** 套接字；忽略 UDP、已建立连接、TIME_WAIT 等。
- 本机可达且有安全边界：只接受 loopback、`0.0.0.0`、`::`、以及 RFC1918/私有 IPv6 等私网绑定
  （与预览允许目标策略一致）；公网绑定不列为候选。
- 绑定地址规范化：
  - `0.0.0.0` / `*` → 回环（优先 `127.0.0.1`）；
  - `::` / `[::]` → 回环（优先探测 `[::1]`，若绑定为双栈且 HTTP 探测 IPv6 失败可尝
    `127.0.0.1`，以 HTTP 探测成功的一个为准）；
  - 具体回环/私网地址保留。
- 同一端口被 IPv4/IPv6 或多地址重复监听时，在 HTTP 探测成功后按规范化 origin/port 去重，优先
  选择 HTTP 探测成功的回环地址；保留一条候选，记录可显示的进程名（多进程共享端口时取第一个
  可读进程名，不返回 pid 列表）。
- 排除 pi-star 自身端口/进程（见第 1 节）；候选 socket 数量上限（如 64），超限截断并返回
  `truncated: true`，按端口稳定排序。

### 4. HTTP 探测（只保留 HTTP 服务）

- 对归一后的每个候选 origin 做短超时请求：`GET /`（可带 `Accept: text/html,*/*`），使用
  `PreviewRegistry` 同款 no-proxy、不跟随重定向的 reqwest 客户端，单次超时约 600–800ms，
  总扫描预算约 2s，并发上限约 8；只读取极少量响应用于识别/标题（上限 64 KiB，与现有 preview
  probe 一致）。
- **判定为 HTTP**：成功收到合法 HTTP 响应（包括 2xx/3xx/4xx/5xx）；**不要求** `Content-Type`
  为 HTML（许多开发 API 根路径返回 JSON/404，但仍是 HTTP 服务）。若是 TLS-only 端口，明文
  HTTP 请求会失败/握手错误 → 不列为候选。
- **排除**：连接被拒、超时、响应不是合法 HTTP（如原始 TCP 协议/数据库握错/静默连接）。探测
  失败/超时立即丢弃，不重试无限次。
- 返回最小信息：`url`（规范化 `http://host:port`）、`host`、`port`、可选 `processName`、
  `status`、`title`（若可低成本取得，复用现有探活逻辑；不返回 body/headers）。探测只做 GET，
  不注册目标、不启动代理、不修改任何服务状态。
- 结果按项目短 TTL 缓存（如 2 秒）：同一项目的并发展开请求合并为一次扫描（单飞），避免多个
  预览标签/轮询同时扫描；缓存只存在服务端内存，不持久化。端口关闭后缓存过期即从候选消失。

### 5. API 与安全边界

```text
GET /api/previews/ports?cwd=<project-root>
  -> {
       candidates: [
         { url: "http://127.0.0.1:5173", host: "127.0.0.1", port: 5173,
           processName?: "node", status?: 200, title?: "Vite App" }
       ],
       truncated: boolean,
       scannedAt: number
     }
```

- `cwd` 必须是目录并通过 `state.roots.is_allowed_existing`；接口不接受 `host`/`port`/`pid`
  等参数，避免被用来探测任意本地端口或读取任意进程。
- 只返回第 1–4 节限定的项目关联进程集合中、通过 HTTP 探测的候选；不返回命令行、环境变量、
  绝对路径、完整套接字表或错误堆栈。响应 `Cache-Control: no-store`。
- 扫描结果不写入数据库/文件/workspace 状态；前端也不写入 localStorage。错误/部分失败静默
  降级为空/部分列表，不阻断文本 URL 发现或手动输入。
- 允许根/鉴权沿用现有服务端规则；所有枚举与探测受超时、数量、并发与进程树深度上限约束，不
  在异步运行时线程做阻塞系统调用/等待外部命令。

### 6. 前端候选合并与选择打开

- 扩展 `ui/src/lib/preview-urls.ts` 或新增 `preview-port-candidates` 模块：
  - 新增候选元数据（`source?: "text" | "process"`、可选 `processName`、`status`、`title`），
    保持现有 `PreviewCandidate`/`extractPreviewUrls`/`rememberPreviewUrls`/`previewCandidates`
    的文本规则语义不变。
  - 工作区可见（`active && root`）时轮询 `GET /api/previews/ports?cwd=`（建议间隔 3–5 秒，
    与现有任务轮询可共享 effect/定时器或独立调度），带递增请求 id/AbortController，丢弃过期
    响应；失败静默保留上次结果或空结果，不清空已有文本候选；`active` 变 false/卸载/项目切换
    时停止轮询并清理。
  - 合并：文本候选按既有顺序保留（已带具体 path 的 URL 优先）；进程候选按 origin 规范化，
    与已有文本候选**按 origin/port 去重**；端口关闭后，本次成功扫描中不再出现的进程候选从
    可见列表移除（不影响最近历史与文本候选）；不把进程候选写入“最近地址”历史，直到用户
    打开后才由现有 Web 标签逻辑记录 history。
- UI：
  - `WebPreviewTabView` 空白 Web 标签的检测列表（现有 `Detected targets` 区域）展示合并后的
    候选：地址（`host:port` 或规范 URL）、可选进程名/状态/标题小标记；点击走现有 `open(url)`
    流程（`POST /api/previews` 注册探活 + 聚焦/新建 Web 标签），不自动打开；列表可刷新/随
    轮询更新，空列表保持现有提示，手动地址输入不变。
  - `PreviewWorkspace` 空状态保留现有入口卡片，并在卡片下方（有候选时）显示同一份合并列表；
    空白 Web 标签也使用同一个 `PreviewSuggestionList`。为发现
    来源提供 locale 文案（如“检测到的服务”“进程端口”），并使用现有设计 token；不新增第二套
    工具栏。
  - 若进程候选在 newly visible 时尚未返回，先显示文本候选/历史，不阻塞标签使用；扫描失败
    不显示错误弹窗（可在列表底部给不打扰的提示，可选）。

### 7. 与现有模块的边界

- 不修改 `POST /api/previews` 注册/探活/代理行为；点击候选后沿用现有 Web 标签及 proxy 逻辑。
- 不修改 `GET /api/tasks/runs` 接口；现有任务输出轮询与文本 URL 提取保持。
- `TerminalManager` 只增加只读元数据暴露（pid/初始 cwd/当前 cwd/exited），不改变终端创建/
  输入/关闭/回放行为。
- 平台适配模块独立，允许无权限时返回空；不把系统调用错误暴露给界面。

## Risks / Trade-offs

| 风险 | 影响 | 缓解 / 验证 |
| --- | --- | --- |
| Windows 无法可靠读取任意进程 cwd | 只覆盖 pi-star 任务/终端进程树，外部终端启动的服务可能漏检 | 规格明确平台差异与基线；文档说明在 Windows 从 pi-star 终端/任务启动；Linux/macOS 扩展 cwd 扫描 |
| macOS 依赖 `lsof`/`ps` 命令，速度/权限/输出格式差异 | 扫描慢或部分失败 | 命令超时 + 输出上限；失败静默降级；可后续换 libproc；macOS 手工验收 |
| `/proc` 扫描开销或权限错误 | 请求变慢/日志噪音 | 阻塞池执行、深度/数量上限、2 秒缓存与并发单飞；静默跳过无权限进程 |
| HTTP 探测误把非 HTTP 服务判定/发送请求副作用 | 错误候选或触发服务请求 | 仅 GET `/` 短超时、无代理/不重定向/响应上限；仅对项目关联进程端口探测；测试原始 TCP 服务被排除 |
| 进程端口归属错误（共享端口、子进程 chdir、网络命名空间） | 漏检或错误归属 | 进程树 + 任务 root/终端 cwd 关联；端口按 origin 去重；排除 pi-star 自身；失败可接受降级 |
| 轮询/多预览实例重复扫描与请求刷屏 | 服务端负载 | 服务端 TTL 缓存 + 单飞；前端只在 workspace active 时轮询、请求完成后再调度、AbortController/过期响应丢弃 |
| 暴露敏感信息 | 泄漏命令行/环境变量/路径 | API 仅返回 address/port/可选进程名与状态/标题；不返回命令行、环境变量、cwd 或完整进程列表 |
| 与现有文本 URL 候选/历史冲突 | 重复项或列表闪烁 | 按规范化 origin/port 去重；文本 URL 带 path 优先；进程候选不写历史直到打开；成功扫描后再移除消失端口 |

## Verification / Acceptance

1. **服务端单测/集成测试**：
   - 假 `ListeningPorts` 适配器覆盖：TCP LISTEN 过滤（忽略 UDP/已建立）、地址归一（0.0.0.0/::/
     回环/私网/公网排除）、同端口去重、pi-star 自身端口/进程排除、候选上限与 `truncated`。
   - 归属测试：项目根内任务 run 子孙进程包含；其他项目任务不包含；终端 cwd 归属；根外进程
     不包含；无权限/适配器失败静默降级。
   - HTTP 探测：真实临时 HTTP 服务被列出（含返回 404/JSON 的根路径）；原始 TCP 监听/静默
     连接/TLS-only 端口被排除；探测不自动注册预览目标（registry 目标数不变）。
   - 路由：`GET /api/previews/ports?cwd=` 允许根校验、400/403、`no-store`、不接受 host/port/pid
     参数、TTL 缓存与并发单飞、项目间结果隔离。
   - 平台适配在 Linux 实测 `/proc` 路径；macOS/Windows 用手工或在平台 CI 中运行对应适配测试。
2. **前端单测**：候选合并/去重（文本带 path 优先、同 origin 进程候选不重复、端口消失移除、
   历史不污染、失败保留旧结果）、轮询 active/隐藏/abort/过期响应丢弃、空白标签列表点击打开
   回调、locale 文案完整性。
3. **e2e**：在 e2e 项目目录启动一个真实本地 HTTP 服务（如 Node 临时服务器，不打印 URL），
   打开 Web 预览空标签，确认检测列表自动出现该地址；另启动一个原始 TCP 非 HTTP 监听，确认
   不出现；点击候选后打开预览并加载页面；隐藏预览后停止轮询；手动输入仍可用；文本 URL
   候选与进程候选不重复。
4. **手工矩阵**：Linux/macOS/Windows 桌面壳与浏览器各验证：pi-star 任务/终端启动的 HTTP 服务
   被发现；外部终端在项目目录启动的服务（平台支持时）被发现；非 HTTP 服务不出现；关闭端口后
   候选消失；无权限/系统工具不可用时不报错且文本发现/手动输入正常。
5. **文档**：更新 `docs/agents/preview.md`（含 `Files:` 列表）记录平台差异、归属规则、HTTP
   过滤、缓存与安全边界；更新 `CHANGELOG.md` 的 `Unreleased`（英文在前、中文在后）。
