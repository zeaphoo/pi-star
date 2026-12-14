# Design

## Context

### 现状

- 桌面壳（`app/`）启动本地服务并固定加载 `127.0.0.1:30151`；主窗口零 IPC，`window.open` 同源开
  原生窗、异源交给系统浏览器。Web 版就是同一个服务，浏览器直接访问 30151。
- 一个窗口里已经有：chat、trace、code、git、terminal 五个主视图；右侧 dock 是项目级的
  分屏工作台，view 只有 `code | diff | terminal`，每个 leaf 有自己的状态。
- `POST /api/tasks/run` 是**服务端持有**的子进程：记录 pid、输出环（256 KiB）、可 tail/stop，
  “重复启动即重启”正是 dev server 需要的。终端 Run 菜单则把命令打进 PTY，服务端只知道 shell 的 pid。
- 已有 `GET /api/preview/<token>/<path>`：按目录签发的 capability URL，只接受 `Origin: null`，
  给沙箱化的 HTML 文件预览取模块脚本/样式。它证明了“不可信内容 + 能力令牌 + 独立 origin”这条路可行。
- `pi-star` 自己也带 `frame-ancestors 'self'`，所以它不能被别人框住；它框别人没有 CSP 限制
  （Tauri `csp: null`），但目标站点的 `X-Frame-Options` / `frame-ancestors` 会限制它。
- 没有 `rusqlite`、没有 WS 客户端依赖；`reqwest`（rustls, stream）和 `quick-xml` 已在工作区。

### 目标边界

本变更只做“**看**运行结果”，不做“**改/控**”运行结果：

- 只读：数据库不执行写语句；HTTP 控制台不代理 pi-star 自己的 API；报告不触发测试。
- 预览只用于本地开发中的项目进程，不接管生产环境、不做共享/云端。
- 不可内嵌的（原生 GUI、Electron/Tauri、移动、硬件）明确降级为“外部打开 + 日志”，不追求截图。

## 结果类型分类

| 结果 | 能否内嵌 | 形态 | 关键限制 |
| --- | --- | --- | --- |
| Web 页面（dev server） | ✅ | iframe（direct / proxy / sandbox） | 目标站的 frame 策略、第三方 cookie、HMR WebSocket |
| HTTP / JSON 接口 | ✅ | 服务端代发 + 响应查看器 | SSRF、认证头、密钥不出服务端 |
| 数据库状态 | ✅ | 只读连接 + 对象树/网格/查询 | 必须只读，行/单元格/时间上限 |
| 测试结果 | ✅ | 解析 JUnit / TAP / JSON 报告 | 只读已有报告文件，不代跑 |
| CLI / 构建输出 | ✅（已有） | 终端 / task 输出环 | — |
| 原生桌面 GUI | ❌ | 外部打开 + 日志 | 无窗口嵌入能力（除非内嵌整套 OS 级合成） |
| Electron / Tauri 应用 | ❌ | 外部打开 + 日志 | 是另一个浏览器实例，iframe 装不下 |
| 移动模拟器 / 真机 | ❌ | 外部打开 + 日志 | 需要模拟器与投屏，超出范围 |
| 需要摄像头/麦克风/蓝牙的页面 | ⚠️ | direct 模式可用；proxy 降级 | iframe 默认无权限；不主动授予 |

## 关键判断

1. **目标属于服务端主机，不属于浏览器。** 发现、探活、代理都在服务端。桌面同机时前端可以直连
   iframe；远程访问时只能走服务端代理，且 `localhost` 的 dev server 在“服务端那台机器”上。
2. **预览内容是项目代码，按不可信处理。** 它永远不与 pi-star 主 origin 同源：代理必须独立端口/独立
   origin；远程单端口场景用 opaque origin 的沙箱代理。绝不把代理挂在 30151 的路径下。
3. **不发明格式。** 任务来自 manifest，请求来自项目里的 `.http`，报告来自工具已写出的文件，
   数据库来自项目已有的连接串/文件。这与 `docs/agents/terminal.md` 里 “no task file of Pi Star's own”
   是同一条原则：第二份副本一定会漂移。

## 架构总览

```text
┌──────────────────────── pi-star 窗口（WebView, 127.0.0.1:30151）────────────────────────┐
│ chat / code / git / terminal / preview                                                  │
│                                                                                         │
│   PreviewWorkspace（主视图或 dock leaf）                                                 │
│   ├── Web    <iframe src=…>  ───────────────────────┐                                    │
│   ├── HTTP   .http 列表 + 响应查看器                 │                                    │
│   ├── Data   schema 树 + 结果网格 + 查询页           │                                    │
│   └── Tests  JUnit/TAP 报告树                        │                                    │
└──────────────────────────────────────────────────────┼────────────────────────────────────┘
                                                       │ HTTP / WS(stream bus)
                     ┌─────────────────────────────────▼───────────────────────────────┐
                     │ pi-star server (30151)                                          │
                     │  PreviewRegistry ── discovery ── probe ── channel preview:<key>  │
                     │  /api/previews  /api/db  /api/http  /api/reports                │
                     └──────┬───────────────────────────────────────────┬──────────────┘
                            │ direct iframe（桌面/同机）                │ proxy（独立 origin）
                            │                                           │ 127.0.0.1:30152/p/<id>/
                   ┌────────▼────────┐                       ┌──────────▼─────────┐
                   │ dev server:5173 │◄──────────────────────┤ proxy listener     │
                   └─────────────────┘   HTTP + WS upgrade    └────────────────────┘
```

## 1. 目标注册表与发现

### 模型

```rust
enum PreviewKind { Web, Http, Data, Report }
enum PreviewSource { TaskRun, Terminal, Scan, Manual }

struct PreviewTarget {
    id: String,            // 稳定 id：kind + 归一化后的 origin/path/dsn 摘要
    project_key: String,   // session projectRoot 的规范化路径
    kind: PreviewKind,
    name: String,          // "Vite dev server" / "POST /api/orders"
    source: PreviewSource,
    // 只读视图回传，不回传敏感字段：
    origin: Option<String>,        // Web
    request_ref: Option<String>,   // Http：.http 文件 + 请求名
    sqlite_ref: Option<String>,    // SQLite：文件路径
    report_path: Option<String>,   // Report
    state: PreviewState,           // Unknown | Ready | Unreachable | Error
    detail: Option<ProbeDetail>,   // status, title, framing, server header, latency
    last_seen_ms: u64,
}
```

- 注册表按 `project_key` 分区，进程内保存；目标本身（手动添加的 name/URL）也可以落在
  项目 `.pi/preview.json` 里，使其可被 Agent 编辑、可随仓库走 —— 与 `.pi/settings.json` 同一种文件。
- **派生目标不落盘**：端口、进程、状态都随进程消失，重启后由发现重新生成；只有手动目标需要持久化。
- 同一 `origin` 的多个来源合并成一个目标（Run 菜单、Agent 任务、终端 URL 可能是同一个 dev server）。

### 发现管线

```text
discover(projectRoot):
  1. 运行输出：遍历 TaskRunner 里该 cwd 的 run 环，正则取 URL（最后 256 KiB）
  2. 终端输出：前端从 xterm 缓冲里取最后若干行，POST /api/previews/discover（服务端不持久化 PTY 文本）
  3. 手动：URL 输入框回车，或“添加连接/请求/报告”
  4. 进程端口（M4）：run.pid / PTY pid → 后代进程 → 监听端口
  5. 探活：对候选 URL 并发 GET（1.5s，不跟随重定向），2xx/3xx 即 Ready，
     记录 status / title / x-frame-options / CSP frame-ancestors / latency
  6. 过滤：host 必须是 loopback / 私网 / `.local`；排除文档链接（vitejs.dev 等）与 pi-star 自身端口
```

- URL 正则覆盖 `http://localhost:5173/`、`http://127.0.0.1:8000`、`http://0.0.0.0:3000`、
  `http://[::1]:4321`、`http://192.168.1.7:5173`，以及常见 `Listening on … :3000` 文案；
  候选按 host/port 去重，探活通过的才进入列表。
- 进程→端口映射放一个 `trait ListeningPorts` 后面：Linux 读 `/proc/net/tcp{,6}` + `/proc/<pid>/fd`
  的 socket inode；macOS `lsof -nP -iTCP -sTCP:LISTEN`；Windows `GetExtendedTcpTable`
  （`windows-sys` 已在依赖里，需补开 `Win32_NetworkManagement_IpHelper` 与 `Win32_Networking_WinSock`
  两个 feature）。找不到就只靠文本规则，不影响主路径。
- 探活失败不算错误：dev server 还在编译时目标就是 `Unreachable`，通道推状态变化即可。
- 状态通道 `preview:<projectKey>`：快照是全部目标 + 状态；事件是 `target_added|updated|removed`。
  复用 stream bus 的 cursor/resume，不新增传输层。

## 2. Web 预览

### 三种渲染模式

| 模式 | 何时使用 | iframe `src` | 优点 | 代价 |
| --- | --- | --- | --- | --- |
| `direct` | 桌面/同机访问，且目标允许被框 | `http://localhost:5173/` | 原生 origin，storage/cookie/HMR 全正常，零代理 | `X-Frame-Options`、`frame-ancestors`、第三方 cookie 会挡 |
| `proxy` | 目标拒绝被框、需要登录态、远程访问 | `http://127.0.0.1:<每个目标一个端口>/` | 可嵌入；root-relative URL 正常；cookie 是第一方；可注入 console 桥 | 每个目标一个本地端口；绝对 URL 仍会绕过代理 |
| `sandbox` | 远程且只暴露一个端口，或 HTTPS 页面里嵌 http | `/api/preview/<token>/…`（opaque origin） | 不需要第二个端口；绝不可能碰到 pi-star 主 origin | 无 cookie/localStorage，登录态应用不可用 |

- 选择顺序：`auto`（默认）——探活发现 frame 被拒 → `proxy`，否则 `direct`；用户可以手动锁定
  `direct`/`proxy`，选择按项目记住。
- 桌面默认 `direct` 是零成本路径：绝大多数 Vite/Webpack/CRA dev server 都能直接框。
- 探活是**服务端**做的（`POST /api/previews`）：浏览器不能跟 loopback 之外的判断比，而且代理
  必须由服务端启动。探活失败不报错，目标仍注册——dev server 可能还在编译。

### 代理：一个目标一个 listener（不是 `/p/<id>/` 路径）

**实现后修正**：最初设计成主端口下的 `/p/<id>/…` 路径，落地时放弃，因为 dev server 写给自己的
都是 **root-relative URL**：`/src/main.tsx`、`/@vite/client`、`/api/...`。带路径前缀时这些请求会
打到代理根而不是目标根，页面直接 404；逐个改写 HTML/JS 里的 URL 不可靠。改成**每个目标一个
loopback listener** 后：

- iframe 的 origin 根就是目标的根，`/src/main.tsx` → `http://127.0.0.1:<port>/src/main.tsx` → 目标同路径；
- 每个目标有独立 origin，localStorage/Service Worker 天然隔离；
- Vite 的 HMR 客户端读 `location.host`，WS 升级直接落在同一个 listener 上；
- 端口是 **ephemeral（bind 0）**，不是固定 30153——开发时 30152 是 UI 的 Vite 服务，固定端口只会
  制造冲突。真实 `proxyOrigin` 由注册接口返回，前端不硬编码；
- 监听器绑定主服务同一个 host（默认 `127.0.0.1`；LAN 模式下是 LAN 地址），回给前端的
  `proxyOrigin` 用请求的 `Host` 拼端口，所以桌面和 LAN 都能被同一个浏览器访问。

其余规则：

- **请求转发**：`reqwest`，`.no_proxy()`（本机两个进程之间不该经过系统代理）、不跟随重定向。
  非 GET/HEAD 的 body 先缓冲（≤32 MiB）再转发，保住 `Content-Length`，避免小表单被改成 chunked。
  HTML 响应缓冲（≤16 MiB）以便注入；其余响应流式转发。请求的 `Accept-Encoding` 不转发，由 reqwest
  自己协商并解码，代理不再面对 `Content-Encoding`。
- **剥离**：`X-Frame-Options`；`Content-Security-Policy` 只去掉 `frame-ancestors`，其余指令保留；
  `Location` 指向目标 origin 时改写成本代理 origin；逐跳头部不转发。
- **Cookie**：不做服务端 jar。`Set-Cookie` 去掉 `Domain=` 和 `Secure`、`SameSite=None` 改成 `Lax`，
  交给浏览器按代理 origin 存储；请求方向**删除 pi-star 自己的 `pi-star-auth`**，其余原样转发。
  这样目标页面拿到自己的会话，而 pi-star 的会话永远不会到达被预览的应用。
  （浏览器的 Basic 认证缓存按 origin 含端口隔离，`Authorization` 保留，开发服务器的 Basic 认证仍可用。）
- **WebSocket/HMR**：识别 `Upgrade: websocket`，用 `tokio-tungstenite` 连目标同 path，双向转发
  文本/二进制帧，`Origin` 改写成目标 origin（Vite 会校验），`Cookie` 同样剥掉 pi-star 的。
- **认证**：设置了 `PI_WEB_PASSWORD` 时，代理 listener 也要求同一个登录 cookie（cookie 按 host
  作用域，端口不同但浏览器会自动带上）；没有密码的桌面默认是 no-op。
- **绝对 URL 的限制**：`fetch('http://localhost:3000/api')`、`<img src="http://localhost:3000/x">`
  这类硬编码会绕过代理，变成第三方请求。不重写 JS；用户可切 `direct`。
- **不做**：TLS 中间人、JS 改写、HAR 录制、请求重放、`wss://` 目标（dev server 的 ws 足够）。

### 沙箱模式（远程 / 单端口）

- 复用现有 `/api/preview/<token>/…` 的能力令牌思路：令牌 = MAC(project, target origin, 过期时间)，
  URL 携带即授权，只接受 `Origin: null`，进程重启即失效。
- iframe 用 `sandbox="allow-scripts allow-forms allow-popups allow-modals"`，**不加** `allow-same-origin`，
  因此页面在 opaque origin 里，既不能读 pi-star 的 cookie，也不能调 pi-star 的 API。
- 代价写在空状态里：登录态应用、依赖 localStorage 的应用在沙箱模式下不可用，请改用桌面端或直连。

### 设备尺寸、刷新与 console

- 设备预设：Fit、390×844、768×1024、1280×800；只改 iframe 容器尺寸，让 CSS media query 生效。
- 刷新 = 改 iframe `key`；`direct` 模式没有跨域读取能力，状态只能靠探活轮询（3s）。
- console/error 抽屉只在 `proxy` 模式提供（M2 已实现）：代理向 HTML 注入
  `/__pi_star_preview.js`，把 `console.*`、`window.onerror`、`unhandledrejection` 用
  `postMessage` 发给父页；父页只在 `event.source === iframe.contentWindow` 且
  `data.source === "pi-star-preview"` 时接收。抽屉最多保留 200 条，错误条数用 `--danger` 计数，
  打开时自动滚到底部。注入脚本是静态的、不含项目数据。
- 不可内嵌时：工具栏“在系统中打开”用既有外部打开逻辑（桌面走系统浏览器，Web 版新标签）。

## 3. HTTP 控制台（暂缓，不在当前计划）

> 用户明确暂缓 `.http` 控制台与 Postgres：先把 SQLite 这一条数据链路做扎实。
> 下面的设计保留为以后启用时的参考，不是本期实现范围。

- **来源文件**：项目内 `*.http` / `*.rest`（REST Client 语法）：`###` 分隔、`@name = value`、
  `{{var}}`、请求行 + 头部 + 空行 + body。变量解析顺序：文件内变量 → 项目 `.env` → 进程环境
  （只读，值不回传）。
- **执行**：服务端 `reqwest` 发送，默认超时 30s、不跟随重定向（可选跟随），记录状态、耗时、字节数、
  头部与 body。响应按类型渲染：JSON 树/原文、HTML 走沙箱 `srcdoc`、图片直接显示、文本按 code 主题。
- **安全**：只允许 loopback/私网，阻断云元数据地址（`169.254.169.254` 等）与 pi-star 自身端口；
  其他 host 必须用户显式加入允许列表。转发时剥离 pi-star 的 `Cookie`/`Authorization`，
  不复用浏览器 cookie。响应头里的 `Set-Cookie` 只展示不回填。
- **历史**：内存保留每个项目最近 50 次响应（不落盘）；“保存到 .http”是显式写文件动作。
- **Agent 协作**：文件在项目里，Agent 可以新增/修改请求；用户在面板里点“运行”。不需要新的工具协议。

## 4. SQLite 数据浏览（只读，M3 已实现）

- **发现**：项目内 `*.db` / `*.sqlite` / `*.sqlite3` / `*.db3`，深度 4、跳过
  `node_modules`/`target`/构建目录/隐藏目录，最多 200 个；`prisma/dev.db`、`drizzle`、
  `data/` 都自然命中。手动输入相对或绝对路径也可以。
- **SQLite**：`rusqlite`（bundled，随包分发，不依赖系统 sqlite）打开方式
  `SQLITE_OPEN_READ_ONLY`，并立刻 `PRAGMA query_only = ON`、`busy_timeout = 2000`。
  **只读有三层**：连接标志（SQLite 自己拒绝写）→ `query_only` → 语句闸门 + `Statement::readonly()`。
  测试对工作前后的文件字节做哈希，证明一次浏览/查询没有改过文件。
- **对象树**：`sqlite_master` + 表值 pragma（`pragma_table_info`、`pragma_index_list` +
  `pragma_index_info`、`pragma_foreign_key_list`），视图与表同列，视图不列索引/外键。
- **语句闸门**：只允许一条语句；去掉注释和字符串字面量后，首关键字属于
  `SELECT | VALUES | TABLE | WITH | EXPLAIN | PRAGMA`。`WITH` 必须含 `SELECT`/`VALUES` 且不含写关键字
  （`INSERT`/`DELETE`/`UPDATE`/`REPLACE`/`ATTACH`/`DETACH`/DDL/事务）；`EXPLAIN` 必须是
  `EXPLAIN [QUERY PLAN] SELECT…`；`PRAGMA` 只放行无 `=` 的只读白名单
  （`table_info`、`index_list`、`foreign_key_list`、`database_list`、`page_count` 等），
  拒绝 `journal_mode = …`、`writable_schema`。通过后再用 `Statement::readonly()` 做最终裁决。
  写语句在 prepare 之前就被拒绝，错误信息是给用户看的那一句，不是 SQLite 的崩溃。
- **超时**：查询在 blocking 线程上跑，`select!` 10 秒后调用 `InterruptHandle::interrupt()`，
  SQLite 在行操作之间检查中断，长查询不会占死工作线程。
- **资源上限**：一次 500 行、单元格 64 KiB（按字符边界截断并标 `truncated`）、
  整个响应 1 MiB（逐行累计）、10 秒。表分页用 `LIMIT/OFFSET`，SQL 里多取一行用来判断“还有下一页”。
  大整数超过 2^53 以字符串返回（JSON number 会丢精度），BLOB 显示为 `<blob N bytes>`。
- **值语义**：`NULL` 是 JSON `null`，空串是 `""`，`0` 是数字。UI 里 `NULL` 用 dim/italic 画成词，
  空串是空格子，0 右对齐——三者不会混成一个空白。
- **UI**：数据标签页先是选择器（发现列表 + 手动路径），打开后左侧对象树、右侧“数据 / 结构 / 查询”；
  数据页可点表头排序、分页，结构页列出列/索引/外键，查询页是 SQL 文本框 + 结果网格；
  `Cmd/Ctrl+Enter` 运行。tab 保存 `source/table/view/query`，切 tab 不丢。
- **Postgres（暂缓）**：用户明确暂不增加；以后启用时用 `tokio-postgres`，连接串追加
  `options=-c default_transaction_read_only=on`，每个查询包在只读事务里并设 `statement_timeout`；
  连接串只存在服务端，前端拿 `data_ref`。
- **已知边界**：WAL 模式的 SQLite 在写进程已退出且 `-shm` 不存在时可能无法只读打开
  （SQLite 的限制，不是本功能的取舍）；查询页目前是纯文本框，不是语法高亮编辑器；
  服务端错误信息是英文，UI 原样显示。

## 5. 测试报告

- **发现**：`**/junit*.xml`、`**/test-results/**/*.xml`、`target/nextest/*/junit.xml`、
  `**/*.tap`、`**/test-results*.json`（Vitest/Jest），限制目录深度与文件大小。
- **解析**：`quick-xml` 流式解析 JUnit；TAP 用行状态机；JSON 用固定 schema 适配。
  统一成 `{ suite, name, status, durationMs, file?, line?, message?, stdout? }`。
- **UI**：汇总（通过/失败/跳过/耗时）、失败优先的树、点击 `file:line` 打开 Code 视图；
  同一任务（同 cwd + 同 task id）有历史时，把“本次新增的失败”标出来。
- **不做**：不代跑测试、不生成报告、不解析任意日志来猜结果（只认机器可读格式）。

## 6. UI 落点

### 窗口的三层，先分清

```text
┌──────────┬───────────────────────────────────────────────┬──────────┐
│ 左侧栏   │ 顶部工具条（主视图标签就在这里）               │ 右侧 dock│
│          │  Chat │ Trace │ Code │ Diff │ Terminal │ ???   │ (可开关) │
│ 会话树   ├───────────────────────────────────────────────┤ 分屏工作台│
│ 按项目   │                                               │ code     │
│ 分组     │            主视图内容区（整窗宽）              │ diff     │
│          │                                               │ terminal │
│ Archived │                                               │          │
│ 底部菜单 │                                               │          │
└──────────┴───────────────────────────────────────────────┴──────────┘
```

- **左侧栏只放导航**（会话树、Archived、Models/Skills/Settings），它是“看哪个会话/去哪儿”，
  不是工作区。预览属于项目、不属于会话，也不该按会话重复列出 → **不进左侧栏**。
- **主视图标签**（Chat/Trace/Code/Diff/Terminal）是工作区的一等公民，占满整窗宽；
  Code/Diff/Terminal 是项目级，预览和它们同级。
- **右侧 dock**（顶右侧那个分屏图标打开）是同一批工作区的第二种安放方式：每个 leaf 独立、
  可与 chat 并排；dock 的 view 目前也只有 `code | diff | terminal`。

### 结论：预览 = 主视图的第 6 个标签（M1），之后的 dock leaf（M2）

```text
Chat │ Trace │ Code │ Diff │ Terminal │ Preview      ← M1：加在这里，默认收起不影响现有布局
                                              │
                            点击后整窗显示 PreviewWorkspace：
                            目标选择器 │ URL 栏 │ 刷新 │ 设备 │ direct/proxy │ 外部打开
                            ┌──────────────────────────────────────────┐
                            │  Web: iframe                             │
                            │  Http/Data/Reports: 同一工作区的子标签      │
                            └──────────────────────────────────────────┘
```

- **为什么是主视图而不是左侧栏**：Web 预览要宽度（手机/桌面尺寸），左侧栏是导航；
  而且预览目标按项目归属，左侧栏按会话归属，两者粒度不同。
- **为什么排在 Terminal 之后**：前四个是“看/改”，Terminal 是“跑”，Preview 是“看跑的结果”，
  顺序上跟在 Terminal 后面最自然；compact（窄屏）时只显示图标。
- **M2 再让 dock 也能放**：把 `PreviewWorkspace` 注册成第四个 `DockView`，这样用户可以
  chat 在左、预览在右地同时看。它与 Code/Diff/Terminal 完全同构，不需要第二套组件；
  M1 不做 dock，避免一开始就改 dock 的分屏/持久化/上限（`DOCK_MAX_LEAVES`）逻辑。
- **不做**：左侧栏增加“预览”分组；预览做成一个独立浮动窗口（大预览用现有“在系统中打开”）。

### 预览标签页：一个工作区，多个目标（M2 已实现）

`Preview` 主视图里不是单一页面，而是一条 tab 条：每个 tab 是“一个要看的结果”，kind 决定它的
工具栏和主体。

| kind | 内容 | 状态 |
| --- | --- | --- |
| `web` | 一个 dev server 页面：地址、设备尺寸、direct/proxy | ✅ 已实现 |
| `http` | `.http` 文件里的一个请求 | 暂缓 |
| `sqlite` | 一个只读 SQLite 数据库 | ✅ 已实现（当前唯一的数据引擎） |
| `report` | 一个 JUnit/TAP 报告 | 未实现 |

状态按项目保存（与 code workspace 同一套 storage）：

```ts
interface PreviewWorkspaceState {
  tabs: PreviewTab[];        // 混合类型，最多 12 个
  activeTabId: string | null;
  history: string[];         // 最近打开过的 web 目标；空状态列表用
}
type PreviewTab = WebPreviewTab | SqlitePreviewTab | HttpPreviewTab | ReportPreviewTab;
interface WebPreviewTab { id; kind: "web"; title; url; device; mode }
```

规则：

- 同一 origin 的多个 web tab **共享一个代理 listener 和一条目标注册**（id = 项目 + origin）：
  像同一个站点的两个浏览器标签页，同一份 cookie、同一份 localStorage；不同端口各自独立。
  `POST /api/previews` 因此是幂等的，一次 tab 切换不会新建监听器。
- 切换 tab 只是显示/隐藏：**iframe 不卸载**，页面的表单、滚动和客户端状态都还在（隐藏的 tab
  带 `inert`，不进 tab 序）。这一点和浏览器标签页一致，也是“预览 dev server”必须的行为。
- 关闭 tab 不销毁 listener：目标注册是进程级的（上限 32），重开同一 origin 直接复用。
  一个窗口关掉 tab 不该打断另一个窗口正在看的同一个页面，所以不做前端引用计数删除。
- tab 标题 = `host[:port][/path]`，页面 `<title>` 不参与：同一个 app 的不同路径会得到同一个
  标题，而 host+path 恰好区分“哪个服务、哪个入口”。用户重命名是以后的事。
- `+` 是一个 kind 菜单：Web / SQLite 数据库（M3 起）；HTTP / 报告暂缓。
  数据 tab 的标签、选择器、错误文案都写 **SQLite**，而不是笼统的“数据库”——当前只有这一种引擎，
  文案不该许诺以后才有的东西。
  选 Web 得到一个空 web tab（地址栏自动聚焦），选数据库得到一个空 data tab（选择器）。
  没有 tab 的空状态也给“数据库”入口，否则只能在已有 tab 时才能开数据库。
- 空状态（没有任何 tab）保留自己的地址输入框和“检测到的目标”列表；点一条就成为第一个 tab。
- 打开一个已在某个 tab 里的 URL（空状态、终端链接、Run 后的入口）**聚焦那个 tab**，不复制；
  只有 `+` 是“再开一个”。
- 移动端隐藏模式/设备选择（自动模式与刷新保留），tab 条维持 44px。

> **命名迁移**：kind 最初叫 `data`，现在统一为 `sqlite`（连同 `SqlitePreviewTab`、`/api/sqlite/*`、
> `SqlitePreviewTabView`、`sqlite-types`）。localStorage 里旧 tab 的 `kind: "data"` 在
> `sanitizePreviewWorkspace` 里改写为 `"sqlite"`，tab id 保持原样（不透明），不需要用户手动迁移。

> 为什么不做成一级标签（Chat / Code / … / Preview 之后再排 N 个预览）？一级标签是“工作区”，
> 数量固定、按项目/会话切换；预览目标是项目内可增删的对象，属于工作区内部的 tab 条——和 Code
> 的文件标签、Terminal 的 shell 标签同构。右侧 dock 将来的预览 leaf 也用同一个组件和同一套状态，
> 只是另一份实例。

### 具体组件

- 主视图：`PreviewWorkspace`（与 `CodeWorkspace`/`GitWorkspace`/`TerminalWorkspace` 同级），
  状态 key 为 `projectKey::root`，与 code workspace 一样**按项目**记住激活的目标、模式、设备尺寸。
- 工具栏 `.main-view-tabs` 新增一项；`MainViewTabs` 的图标与文案进五套 locale。
- 空状态：列出发现到的候选和最近运行任务（“没有可预览的目标——跑一个任务，或输入 URL”），
  不画没有内容的表格。
- 数据/HTTP/报告各自有子标签，但都收在同一个 `preview` 工作区里，避免主视图标签继续膨胀。
- 终端 URL：`@xterm/addon-web-links` 提供下划线，点击/右键打开预览；任务输出头部同样给入口。
- 全部文案进五套 locale；错误/警告/成功用 `--danger`/`--warning`/`--success`；
  新增 `docs/agents/preview.md` 并在 `AGENTS.md` 的 topic notes 挂链。

## 7. API 草案

```text
GET    /api/previews?cwd=                 -> { targets, previewOrigin, sandboxSupported }
POST   /api/previews/discover             { cwd, text? }        # 从前端终端文本发现
POST   /api/previews                      { cwd, kind, name, url|path|requestRef }  # 手动
DELETE /api/previews/{id}
POST   /api/previews/{id}/probe           -> { state, detail }
GET    /api/previews/{id}/web             -> { mode, src, proxyOrigin }

GET    /api/sqlite/files?cwd=                 -> { files: [{ path, size, modifiedAt }] }
POST   /api/sqlite/open                       { cwd, path }  -> { connection: { id, label, path, tables } }
GET    /api/sqlite/{id}/schema                -> { schema: { objects } }
GET    /api/sqlite/{id}/rows?table=&limit=&offset=&order=&dir=
                                          -> { result: { columns, rows, truncated, ms } }
POST   /api/sqlite/{id}/query                 { sql, limit } -> { result: { columns, rows, truncated, ms } }
DELETE /api/sqlite/{id}                       -> { removed: true }

GET    /api/http/requests?cwd=            -> 解析后的 .http 请求列表（含位置）
POST   /api/http/send                     { cwd, file, request, overrides }  -> 响应

GET    /api/reports?cwd=                  -> 发现的报告文件
GET    /api/reports/{id}                  -> 归一化结果 + 与上次的差异

WS     /api/stream  channel: preview:<projectKey>
```

错误一律 `{ "error": "..." }`，与现有路由一致；敏感字段（dsn、cookie、Authorization）不出服务端。

## 8. 安全模型（增量）

- 预览目标 = 不可信项目代码。`direct`/`proxy` 都在自己的 origin 里；`sandbox` 是 opaque origin。
  **代理绝不在 30151 上开路径**：同源会让被预览的页面直接读写 pi-star 的 API 与 localStorage。
- 代理 → 浏览器方向的响应一律剥掉 pi-star 的 cookie；浏览器 → 代理方向剥掉 pi-star 的
  `Cookie` 与 `Authorization`；目标 cookie 单独存服务端 jar。
- SSRF：HTTP 控制台、探活、代理目标都限制 loopback/私网；阻断 169.254.0.0/16、云元数据、
  pi-star 自身端口；非私网 host 需要显式允许。
- 数据库：连接级只读 + 语句白名单 + 资源上限；DSN 脱敏；`.env` 只读不展示。
- 远程访问：预览端口默认也绑定 loopback；只有显式配置 `PI_WEB_ALLOWED_HOSTS`/反代时才随主服务
  暴露。若预览端口不可达，自动退化为 `sandbox`（单端口可用）。
- 桌面壳：主窗口零 IPC 不变；“在系统中打开”沿用现有外部打开；不新增 Tauri capability。

## 9. 分阶段

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M1 目标 + Web direct ✅ | 注册表、输出 URL 发现、探活、`preview` 工作区（主视图；dock 仍待做）、外部打开 | `npm run dev` 的 URL 出现在终端与 Run 菜单，点开在窗口里能看到页面并刷新 |
| M2 代理 ✅ | 每目标一个 listener、header/cookie/Location 处理、WS 隧道、auto/direct/proxy、console 抽屉 | 带 `X-Frame-Options` 的应用自动走代理并正常渲染；console 抽屉拿到页面日志；HMR 生效 |
| M3 SQLite ✅ | SQLite 发现/schema/浏览/查询、三层只读与上限、结果网格、kind 菜单 | 写语句在 prepare 前被拒；`NULL`/空串/0 可区分；大表分页不卡 |
| M4 端口发现 | run.pid / PTY pid → 后代进程 → 监听端口（文本规则之外的补充） | dev server 绑定 `0.0.0.0` 且输出里没有 URL 时也能发现 |
| M5 报告 | JUnit/TAP/JSON 发现与解析、失败跳转、与上次对比 | 一次失败运行能定位到 `file:line`，新增失败高亮 |
| 暂缓 | `.http` 控制台、Postgres | 用户明确暂不增加；设计留在第 3、4 节 |

每个阶段独立可发布；M1 就足以覆盖“桌面同机 + 常见 dev server”的大多数场景。

## 10. 风险与未决问题

- **dock 位置**：本设计同时进主视图和 dock。若只想保留一个，建议 dock（与 code/git/terminal 同组），
  但 Web 预览通常需要宽度，主视图更合适 —— 待确认。
- **第二个端口的代价**：代理需要额外端口，桌面/防火墙/反代都要放行；`sandbox` 是单端口退路，
  但会牺牲登录态与 storage。
- **代理对绝对 URL 无能为力**：部分框架把 API base 写成绝对地址，这类项目只能用 `direct`，
  远程模式下不可用。是否值得做有限的重写（`localhost:PORT` → 代理前缀）需要实测后再决定。
- **远程语义**：在“服务端在远端、浏览器在本地”的部署里，`localhost:5173` 是服务端那台机器上的
  端口。UI 必须说清楚“预览的是服务端主机”，否则用户会以为在预览自己的电脑。
- **`sandbox` 模式的能力边界**：没有 `allow-same-origin` 时很多 SPA 起不来；是否允许用户显式
  开启 `allow-same-origin`（并接受同源风险）需要产品决策。
- **数据库写操作**：本设计永久只读。若以后要支持写，应先加确认、事务预览与审计，而不是放开闸门。
- **Agent 能“看见”预览吗**：本变更只服务人。让 Agent 截图/读 DOM 需要 headless 浏览器（Playwright），
  是另一个变更；当前架构（服务端持有浏览器/代理）为它留了位置。
- **测试报告格式**：先 JUnit + TAP，覆盖率报告（lcov/cobertura）与快照 diff 不在本期。
