"use strict";

// Desktop shell copy for splash, failures and quit confirmation, matching
// app/src/i18n.rs. Language comes from the system locale at startup; the quit
// dialog follows the page's `pi-locale` reported by the heartbeat endpoint.

function parseLang(raw) {
  const value = String(raw ?? "").toLowerCase();
  if (value.startsWith("zh-tw") || value.startsWith("zh-hk") || value.startsWith("zh-hant")) {
    return "zh-TW";
  }
  if (value.startsWith("zh")) return "zh-CN";
  return "en";
}

function detectLang(env = process.env) {
  const raw =
    env.LC_ALL ||
    env.LC_MESSAGES ||
    env.LANG ||
    (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().locale : "") ||
    "";
  return parseLang(raw);
}

function pick(lang, en, zhCn, zhTw) {
  if (lang === "zh-CN") return zhCn;
  if (lang === "zh-TW") return zhTw;
  return en;
}

const FAILURE_COPY = {
  MissingBinary: {
    title: [
      "Installation looks incomplete",
      "安装可能不完整",
      "安裝可能不完整",
    ],
    hint: [
      "The bundled pi-star was not found. Common causes: an incomplete installer, files skipped while unzipping, or antivirus quarantine. Reinstall, or check the paths tried below.",
      "找不到随包分发的 pi-star。常见原因：安装包不完整、解压时漏了文件、被杀毒软件隔离。请重新安装，或检查下方已尝试的路径。",
      "找不到隨附的 pi-star。常見原因：安裝包不完整、解壓縮時漏了檔案、被防毒軟體隔離。請重新安裝，或檢查下方已嘗試的路徑。",
    ],
  },
  NotExecutable: {
    title: ["pi-star cannot run", "pi-star 无法运行", "pi-star 無法執行"],
    hint: [
      "The bundled pi-star is missing its execute permission, usually because of how the archive was extracted. Reinstall.",
      "内置的 pi-star 缺少执行权限，通常是解压方式导致。请重新安装。",
      "內建的 pi-star 缺少執行權限，通常是解壓縮方式造成。請重新安裝。",
    ],
  },
  SpawnFailed: {
    title: [
      "The service failed to start",
      "服务启动失败",
      "服務啟動失敗",
    ],
    hint: [
      "The system refused to start pi-star; see the details below.",
      "系统拒绝启动 pi-star，详情见下方。",
      "系統拒絕啟動 pi-star，詳情見下方。",
    ],
  },
  PortConflict: {
    title: ["Port already in use", "端口被占用", "連接埠已被佔用"],
    hint: [
      "The listening port is taken by another process. Close it and retry; if it is another pi-star, quit that first, or change `port` in desktop.toml.",
      "监听端口已被其他进程占用。请关闭占用该端口的程序后重试；若占用者是另一个 pi-star，请先退出它，或在 desktop.toml 中修改 port。",
      "監聽連接埠已被其他行程佔用。請關閉佔用該連接埠的程式後重試；若佔用者是另一個 pi-star，請先結束它，或在 desktop.toml 中修改 port。",
    ],
  },
  PortForbidden: {
    title: [
      "No permission for that port",
      "没有权限使用该端口",
      "沒有權限使用該連接埠",
    ],
    hint: [
      "Ports below 1024 require privileges. Use a port above 1024 in desktop.toml.",
      "1024 以下的端口需要特权。请在 desktop.toml 中改用 1024 以上的端口。",
      "1024 以下的連接埠需要特權。請在 desktop.toml 中改用 1024 以上的連接埠。",
    ],
  },
  ForeignServer: {
    title: [
      "Port taken by another program",
      "端口已被其他程序占用",
      "連接埠已被其他程式佔用",
    ],
    hint: [
      "The health check did not confirm pi-star. The shell will not load a foreign page; free the port or change `port` in desktop.toml.",
      "健康检查没有确认到 pi-star。桌面壳不会加载陌生页面；请释放该端口或修改 desktop.toml 中的 port。",
      "健康檢查沒有確認到 pi-star。桌面殼不會載入陌生的頁面；請釋放該連接埠或修改 desktop.toml 中的 port。",
    ],
  },
  UiMissing: {
    title: ["Frontend assets missing", "前端资源缺失", "前端資源缺失"],
    hint: [
      "pi-star started but the bundled UI is empty. Rebuild the package: run `npm run build`, then compile pi-star.",
      "pi-star 已启动，但内置 UI 为空。请重新构建安装包：先执行 `npm run build`，再编译 pi-star。",
      "pi-star 已啟動，但內建 UI 是空的。請重新建置安裝包：先執行 `npm run build`，再編譯 pi-star。",
    ],
  },
  Crash: {
    title: ["Pi Star stopped", "Pi Star 已停止", "Pi Star 已停止"],
    hint: [
      "The pi-star process exited unexpectedly; the end of the log is below.",
      "pi-star 进程异常退出，日志末尾见下方。",
      "pi-star 行程異常結束，日誌末尾見下方。",
    ],
  },
  Timeout: {
    title: [
      "The service did not become ready in time",
      "服务没有按时就绪",
      "服務沒有準時就緒",
    ],
    hint: [
      "20 seconds passed without a listening socket and health check; the end of the log is below.",
      "等待 20 秒仍未完成监听和健康检查，日志末尾见下方。",
      "等待 20 秒仍未完成監聽和健康檢查，日誌末尾見下方。",
    ],
  },
  LoadTimeout: {
    title: ["Page load timed out", "页面加载超时", "頁面載入逾時"],
    hint: [
      "pi-star was ready, but the main window did not finish loading within 15 seconds. Retry, or check the log.",
      "pi-star 已就绪，但主窗口在 15 秒内没有加载完成。请重试，或查看日志。",
      "pi-star 已就緒，但主視窗在 15 秒內沒有載入完成。請重試，或查看日誌。",
    ],
  },
};

function failureCopy(lang, kind) {
  const copy = FAILURE_COPY[kind] || FAILURE_COPY.SpawnFailed;
  return {
    title: pick(lang, copy.title[0], copy.title[1], copy.title[2]),
    hint: pick(lang, copy.hint[0], copy.hint[1], copy.hint[2]),
  };
}

const copy = {
  starting: (l) => pick(l, "Starting Pi Star…", "正在启动 Pi Star…", "正在啟動 Pi Star…"),
  runningAt: (l, addr) =>
    `${pick(l, "Running", "运行中", "執行中")} · ${addr}`,
  runningDev: (l) =>
    pick(l, "Running · dev server", "运行中 · 开发服务器", "執行中 · 開發伺服器"),
  restartingIn: (l, seconds) =>
    pick(
      l,
      `Crashed; restarting in ${seconds}s`,
      `异常退出，${seconds} 秒后重启`,
      `異常結束，${seconds} 秒後重新啟動`,
    ),
  fatalTitle: (l) => pick(l, "Startup failed", "启动失败", "啟動失敗"),
  retry: (l) => pick(l, "Retry", "重试", "重試"),
  openLog: (l) => pick(l, "Open log", "打开日志", "開啟日誌"),
  logLabel: (l) => pick(l, "Log: ", "日志：", "日誌："),
  logEnd: (l) => pick(l, "—— end of log ——", "—— 日志末尾 ——", "—— 日誌末尾 ——"),
  quitTitle: (l) => pick(l, "Quit Pi Star", "退出 Pi Star", "結束 Pi Star"),
  quitting: (l) => pick(l, "Quitting…", "正在退出…", "正在結束…"),
  quit: (l) => pick(l, "Quit", "退出", "結束"),
  cancel: (l) => pick(l, "Cancel", "取消", "取消"),
  quitMessage: (l, count) => {
    if (l === "zh-CN") {
      return count === 1
        ? "1 个会话正在运行，退出会中断它。"
        : `${count} 个会话正在运行，退出会中断它们。`;
    }
    if (l === "zh-TW") {
      return count === 1
        ? "1 個工作階段正在執行，結束會中斷它。"
        : `${count} 個工作階段正在執行，結束會中斷它們。`;
    }
    return count === 1
      ? "1 session is still running. Quitting will interrupt it."
      : `${count} sessions are still running. Quitting will interrupt them.`;
  },
  bindFailed: (l, addr, kind) => {
    if (l === "zh-CN") {
      return `无法监听 ${addr}（${kind}）。请释放该端口，或修改 desktop.toml 中的 port 后重试。`;
    }
    if (l === "zh-TW") {
      return `無法監聽 ${addr}（${kind}）。請釋放該連接埠，或修改 desktop.toml 中的 port 後重試。`;
    }
    return `Cannot listen on ${addr} (${kind}). Free the port, or change \`port\` in desktop.toml and retry.`;
  },
  uiEmpty: (l, addr, logPath) => {
    if (l === "zh-CN") {
      return `pi-star 已在 ${addr} 监听，但内置 UI 文件数为 0。\n${copy.logLabel(l)}${logPath}`;
    }
    if (l === "zh-TW") {
      return `pi-star 已在 ${addr} 監聽，但內建 UI 檔案數為 0。\n${copy.logLabel(l)}${logPath}`;
    }
    return `pi-star is listening on ${addr} but the bundled UI has 0 files.\n${copy.logLabel(l)}${logPath}`;
  },
  exitedWith: (l, status) =>
    pick(l, `pi-star exited: ${status}`, `pi-star 已退出：${status}`, `pi-star 已結束：${status}`),
  exited: (l) => pick(l, "pi-star exited", "pi-star 已退出", "pi-star 已結束"),
  waitingHealth: (l) =>
    pick(
      l,
      "Timed out waiting for the health check",
      "等待健康检查超时",
      "等待健康檢查逾時",
    ),
  waitingListening: (l) =>
    pick(
      l,
      "Did not receive the listening event",
      "未收到 listening 事件",
      "未收到 listening 事件",
    ),
  timeoutDetail: (l, prefix, seconds, logPath) => {
    if (l === "en") {
      return `${prefix} (${seconds}s).\n${copy.logLabel(l)}${logPath}`;
    }
    return `${prefix}（${seconds} 秒）。\n${copy.logLabel(l)}${logPath}`;
  },
  openLogFailed: (l, file, error) =>
    pick(
      l,
      `Cannot open the log ${file}: ${error}`,
      `打开日志 ${file} 失败：${error}`,
      `開啟日誌 ${file} 失敗：${error}`,
    ),
  spawnFailed: (l, bin, error) =>
    pick(
      l,
      `Cannot start ${bin}: ${error}`,
      `启动 ${bin} 失败：${error}`,
      `啟動 ${bin} 失敗：${error}`,
    ),
  noStdin: (l) =>
    pick(l, "Cannot get pi-star's stdin pipe", "无法取得 pi-star 的 stdin 管道", "無法取得 pi-star 的 stdin 管線"),
  dataDirFailed: (l, error) =>
    pick(
      l,
      `Cannot resolve the app data directory: ${error}`,
      `无法解析应用数据目录：${error}`,
      `無法解析應用程式資料目錄：${error}`,
    ),
  createDataDirFailed: (l, dir, error) =>
    pick(
      l,
      `Cannot create the data directory ${dir}: ${error}`,
      `创建数据目录 ${dir} 失败：${error}`,
      `建立資料目錄 ${dir} 失敗：${error}`,
    ),
  binaryNotFound: (l, tried) =>
    pick(
      l,
      `pi-star executable not found. Tried:\n  - ${tried}`,
      `未找到 pi-star 可执行文件。已尝试：\n  - ${tried}`,
      `找不到 pi-star 執行檔。已嘗試：\n  - ${tried}`,
    ),
  pathEntry: (l) =>
    pick(l, "pi-star in PATH directories", "PATH 各目录下的 pi-star", "PATH 各目錄下的 pi-star"),
  healthForeign: (l) =>
    pick(
      l,
      "The port is held by another program (health response is not pi-star)",
      "端口由其他程序占用（健康响应不是 pi-star）",
      "連接埠由其他程式佔用（健康回應不是 pi-star）",
    ),
  healthNot200: (l, line) =>
    pick(
      l,
      `Health endpoint returned a non-200 response: ${line}`,
      `健康接口返回非 200：${line}`,
      `健康檢查介面回傳非 200：${line}`,
    ),
  invalidListenAddr: (l, addr) =>
    pick(l, `Invalid listen address: ${addr}`, `监听地址非法：${addr}`, `監聽位址無效：${addr}`),
  invalidConsoleUrl: (l, target) =>
    pick(
      l,
      `Invalid console URL: ${target}`,
      `控制台地址非法：${target}`,
      `主控台位址無效：${target}`,
    ),
  mainWindowFailed: (l, error) =>
    pick(
      l,
      `Cannot create the main window: ${error}`,
      `创建主窗口失败：${error}`,
      `建立主視窗失敗：${error}`,
    ),
  mainWindowTimeout: (l, seconds, logPath) => {
    if (l === "zh-CN") {
      return `主窗口在启动期限（${seconds} 秒）内没有加载完成。\n${copy.logLabel(l)}${logPath}`;
    }
    if (l === "zh-TW") {
      return `主視窗在啟動期限（${seconds} 秒）內沒有載入完成。\n${copy.logLabel(l)}${logPath}`;
    }
    return `The main window did not finish loading within ${seconds} seconds.\n${copy.logLabel(l)}${logPath}`;
  },
  supervisorMissing: (l) =>
    pick(l, "The supervisor is not ready yet", "监督器尚未初始化", "監督器尚未初始化"),
  unknownAction: (l, action) =>
    pick(
      l,
      `Unknown desktop action: ${action}`,
      `未知桌面动作：${action}`,
      `未知的桌面動作：${action}`,
    ),
  createLogFailed: (l, error) =>
    pick(l, `Cannot create the log: ${error}`, `创建日志失败：${error}`, `建立日誌失敗：${error}`),
  openPathFailed: (l, target, error) =>
    pick(l, `Cannot open ${target}: ${error}`, `打开 ${target} 失败：${error}`, `開啟 ${target} 失敗：${error}`),
  displayDriverTitle: (l) =>
    pick(l, "Display driver problem suspected", "疑似显示驱动问题", "疑似顯示驅動問題"),
  displayDriverMessage: (l) =>
    pick(
      l,
      "The Pi Star main window did not appear within the startup time limit. On Linux this can be caused by a WebKitGTK rendering or graphics driver problem (especially with NVIDIA + DMABUF). Try starting Pi Star with WEBKIT_DISABLE_DMABUF_RENDERER=1, or update/reinstall your graphics driver. See the desktop log for details.",
      "Pi Star 主窗口在启动期限内没有显示出来。Linux 上这可能是 WebKitGTK 渲染或显卡驱动问题（尤其是 NVIDIA + DMABUF）。可尝试设置环境变量 WEBKIT_DISABLE_DMABUF_RENDERER=1 后重新启动 Pi Star，或更新/重装显卡驱动。详情见桌面壳日志。",
      "Pi Star 主視窗在啟動期限內沒有顯示出來。Linux 上這可能是 WebKitGTK 渲染或顯示卡驅動程式問題（尤其是 NVIDIA + DMABUF）。可嘗試設定環境變數 WEBKIT_DISABLE_DMABUF_RENDERER=1 後重新啟動 Pi Star，或更新/重新安裝顯示卡驅動程式。詳情見桌面殼日誌。",
    ),
  displayDriverMessageElectron: (l) =>
    pick(
      l,
      "The Pi Star Desktop main window did not appear within the startup time limit. On Linux this can be caused by a Chromium/Electron rendering or graphics driver problem. Try updating/reinstalling your graphics driver, or start with --disable-gpu. See the desktop log for details.",
      "Pi Star Desktop 主窗口在启动期限内没有显示出来。Linux 上这可能是 Chromium/Electron 渲染或显卡驱动问题。请更新/重装显卡驱动，或使用 --disable-gpu 启动。详情见桌面壳日志。",
      "Pi Star Desktop 主視窗在啟動期限內沒有顯示出來。Linux 上這可能是 Chromium/Electron 渲染或顯示卡驅動程式問題。請更新/重新安裝顯示卡驅動程式，或使用 --disable-gpu 啟動。詳情見桌面殼日誌。",
    ),
};

module.exports = {
  copy,
  detectLang,
  failureCopy,
  parseLang,
};
