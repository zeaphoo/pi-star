//! 桌面壳自己的文案：splash、启动/失败状态、关窗确认框。
//!
//! 语言默认跟随系统 locale（`sys-locale`，与 WebView 的 `navigator.language` 同源），
//! 覆盖 `en` / `zh-CN` / `zh-TW`。用户在界面里改过语言时，关窗确认框改用页面上报的
//! `pi-locale`（见 `quit`）；splash 出现在主窗口之前，只能按系统语言。
//!
//! `desktop.log` / `pi-star.log` 的诊断日志保持中文，便于对照仓库文档。

/// 壳支持的语言，与 `ui/src/lib/i18n` 的三种 locale 对齐。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    En,
    ZhCn,
    ZhTw,
}

impl Lang {
    /// 系统语言；无法识别时按英文（与 UI 的默认一致）。
    pub fn detect() -> Self {
        Self::parse(sys_locale::get_locale().as_deref())
    }

    /// `zh-TW` / `zh-Hant*` / `zh-HK` → 繁中，其余 `zh*` → 简中，其他 → 英文。
    pub fn parse(raw: Option<&str>) -> Self {
        let raw = raw.unwrap_or_default().to_ascii_lowercase();
        if raw.starts_with("zh-tw") || raw.starts_with("zh-hk") || raw.starts_with("zh-hant") {
            Self::ZhTw
        } else if raw.starts_with("zh") {
            Self::ZhCn
        } else {
            Self::En
        }
    }

    fn pick(self, en: &'static str, zh_cn: &'static str, zh_tw: &'static str) -> &'static str {
        match self {
            Self::En => en,
            Self::ZhCn => zh_cn,
            Self::ZhTw => zh_tw,
        }
    }

    // ------------------------------------------------------------ splash 状态

    pub fn starting(self) -> &'static str {
        self.pick(
            "Starting Pi Star…",
            "正在启动 Pi Star…",
            "正在啟動 Pi Star…",
        )
    }

    pub fn running(self) -> &'static str {
        self.pick("Running", "运行中", "執行中")
    }

    pub fn running_dev(self) -> &'static str {
        self.pick(
            "Running · dev server",
            "运行中 · 开发服务器",
            "執行中 · 開發伺服器",
        )
    }

    pub fn running_at(self, addr: &str) -> String {
        format!("{} · {addr}", self.running())
    }

    pub fn port_conflict_status(self) -> &'static str {
        self.pick("Port conflict", "端口冲突", "連接埠衝突")
    }

    pub fn restarting_in(self, seconds: u64) -> String {
        match self {
            Self::En => format!("Crashed; restarting in {seconds}s"),
            Self::ZhCn => format!("异常退出，{seconds} 秒后重启"),
            Self::ZhTw => format!("異常結束，{seconds} 秒後重新啟動"),
        }
    }

    pub fn fatal_title(self) -> &'static str {
        self.pick("Startup failed", "启动失败", "啟動失敗")
    }

    // ------------------------------------------------------------ splash 按钮

    pub fn retry(self) -> &'static str {
        self.pick("Retry", "重试", "重試")
    }

    pub fn open_log(self) -> &'static str {
        self.pick("Open log", "打开日志", "開啟日誌")
    }

    pub fn log_label(self) -> &'static str {
        self.pick("Log: ", "日志：", "日誌：")
    }

    // ------------------------------------------------------------ 失败分类

    pub fn failure_title(self, kind: crate::supervisor::FailureKind) -> &'static str {
        use crate::supervisor::FailureKind as K;
        match kind {
            K::MissingBinary => self.pick(
                "Installation looks incomplete",
                "安装可能不完整",
                "安裝可能不完整",
            ),
            K::NotExecutable => {
                self.pick("pi-star cannot run", "pi-star 无法运行", "pi-star 無法執行")
            }
            K::SpawnFailed => self.pick(
                "The service failed to start",
                "服务启动失败",
                "服務啟動失敗",
            ),
            K::PortConflict => self.pick("Port already in use", "端口被占用", "連接埠已被佔用"),
            K::PortForbidden => self.pick(
                "No permission for that port",
                "没有权限使用该端口",
                "沒有權限使用該連接埠",
            ),
            K::ForeignServer => self.pick(
                "Port taken by another program",
                "端口已被其他程序占用",
                "連接埠已被其他程式佔用",
            ),
            K::UiMissing => self.pick("Frontend assets missing", "前端资源缺失", "前端資源缺失"),
            K::Crash => self.pick("Pi Star stopped", "Pi Star 已停止", "Pi Star 已停止"),
            K::Timeout => self.pick(
                "The service did not become ready in time",
                "服务没有按时就绪",
                "服務沒有準時就緒",
            ),
            K::LoadTimeout => self.pick("Page load timed out", "页面加载超时", "頁面載入逾時"),
        }
    }

    pub fn failure_hint(self, kind: crate::supervisor::FailureKind) -> &'static str {
        use crate::supervisor::FailureKind as K;
        match kind {
            K::MissingBinary => self.pick(
                "The bundled pi-star was not found. Common causes: an incomplete installer, files skipped while unzipping, or antivirus quarantine. Reinstall, or check the paths tried below.",
                "找不到随包分发的 pi-star。常见原因：安装包不完整、解压时漏了文件、被杀毒软件隔离。请重新安装，或检查下方已尝试的路径。",
                "找不到隨附的 pi-star。常見原因：安裝包不完整、解壓縮時漏了檔案、被防毒軟體隔離。請重新安裝，或檢查下方已嘗試的路徑。",
            ),
            K::NotExecutable => self.pick(
                "The bundled pi-star is missing its execute permission, usually because of how the archive was extracted. Reinstall.",
                "内置的 pi-star 缺少执行权限，通常是解压方式导致。请重新安装。",
                "內建的 pi-star 缺少執行權限，通常是解壓縮方式造成。請重新安裝。",
            ),
            K::SpawnFailed => self.pick(
                "The system refused to start pi-star; see the details below.",
                "系统拒绝启动 pi-star，详情见下方。",
                "系統拒絕啟動 pi-star，詳情見下方。",
            ),
            K::PortConflict => self.pick(
                "The listening port is taken by another process. Close it and retry; if it is another pi-star, quit that first, or change `port` in desktop.toml.",
                "监听端口已被其他进程占用。请关闭占用该端口的程序后重试；若占用者是另一个 pi-star，请先退出它，或在 desktop.toml 中修改 port。",
                "監聽連接埠已被其他行程佔用。請關閉佔用該連接埠的程式後重試；若佔用者是另一個 pi-star，請先結束它，或在 desktop.toml 中修改 port。",
            ),
            K::PortForbidden => self.pick(
                "Ports below 1024 require privileges. Use a port above 1024 in desktop.toml.",
                "1024 以下的端口需要特权。请在 desktop.toml 中改用 1024 以上的端口。",
                "1024 以下的連接埠需要特權。請在 desktop.toml 中改用 1024 以上的連接埠。",
            ),
            K::ForeignServer => self.pick(
                "The health check did not confirm pi-star. The shell will not load a foreign page; free the port or change `port` in desktop.toml.",
                "健康检查没有确认到 pi-star。桌面壳不会加载陌生页面；请释放该端口或修改 desktop.toml 中的 port。",
                "健康檢查沒有確認到 pi-star。桌面殼不會載入陌生的頁面；請釋放該連接埠或修改 desktop.toml 中的 port。",
            ),
            K::UiMissing => self.pick(
                "pi-star started but the bundled UI is empty. Rebuild the package: run `npm run build`, then compile pi-star.",
                "pi-star 已启动，但内置 UI 为空。请重新构建安装包：先执行 `npm run build`，再编译 pi-star。",
                "pi-star 已啟動，但內建 UI 是空的。請重新建置安裝包：先執行 `npm run build`，再編譯 pi-star。",
            ),
            K::Crash => self.pick(
                "The pi-star process exited unexpectedly; the end of the log is below.",
                "pi-star 进程异常退出，日志末尾见下方。",
                "pi-star 行程異常結束，日誌末尾見下方。",
            ),
            K::Timeout => self.pick(
                "20 seconds passed without a listening socket and health check; the end of the log is below.",
                "等待 20 秒仍未完成监听和健康检查，日志末尾见下方。",
                "等待 20 秒仍未完成監聽和健康檢查，日誌末尾見下方。",
            ),
            K::LoadTimeout => self.pick(
                "pi-star was ready, but the main window did not finish loading within 15 seconds. Retry, or check the log.",
                "pi-star 已就绪，但主窗口在 15 秒内没有加载完成。请重试，或查看日志。",
                "pi-star 已就緒，但主視窗在 15 秒內沒有載入完成。請重試，或查看日誌。",
            ),
        }
    }

    pub fn log_end(self) -> &'static str {
        self.pick("—— end of log ——", "—— 日志末尾 ——", "—— 日誌末尾 ——")
    }

    // ------------------------------------------------------------ 启动/驱动提示

    pub fn display_driver_title(self) -> &'static str {
        self.pick(
            "Display driver problem suspected",
            "疑似显示驱动问题",
            "疑似顯示驅動問題",
        )
    }

    pub fn display_driver_message(self) -> &'static str {
        self.pick(
            "The Pi Star main window did not appear within the startup time limit. On Linux this can be caused by a WebKitGTK rendering or graphics driver problem (especially with NVIDIA + DMABUF). Try starting Pi Star with WEBKIT_DISABLE_DMABUF_RENDERER=1, or update/reinstall your graphics driver. See the desktop log for details.",
            "Pi Star 主窗口在启动期限内没有显示出来。Linux 上这可能是 WebKitGTK 渲染或显卡驱动问题（尤其是 NVIDIA + DMABUF）。可尝试设置环境变量 WEBKIT_DISABLE_DMABUF_RENDERER=1 后重新启动 Pi Star，或更新/重装显卡驱动。详情见桌面壳日志。",
            "Pi Star 主視窗在啟動期限內沒有顯示出來。Linux 上這可能是 WebKitGTK 渲染或顯示卡驅動程式問題（尤其是 NVIDIA + DMABUF）。可嘗試設定環境變數 WEBKIT_DISABLE_DMABUF_RENDERER=1 後重新啟動 Pi Star，或更新/重新安裝顯示卡驅動程式。詳情見桌面殼日誌。",
        )
    }

    // ------------------------------------------------------------ 退出确认

    pub fn quit_title(self) -> &'static str {
        self.pick("Quit Pi Star", "退出 Pi Star", "結束 Pi Star")
    }

    pub fn quit_message(self, count: usize) -> String {
        match (self, count) {
            (Self::En, 1) => "1 session is still running. Quitting will interrupt it.".to_string(),
            (Self::En, n) => {
                format!("{n} sessions are still running. Quitting will interrupt them.")
            }
            (Self::ZhCn, 1) => "1 个会话正在运行，退出会中断它。".to_string(),
            (Self::ZhCn, n) => format!("{n} 个会话正在运行，退出会中断它们。"),
            (Self::ZhTw, 1) => "1 個工作階段正在執行，結束會中斷它。".to_string(),
            (Self::ZhTw, n) => format!("{n} 個工作階段正在執行，結束會中斷它們。"),
        }
    }

    pub fn quit(self) -> &'static str {
        self.pick("Quit", "退出", "結束")
    }

    pub fn cancel(self) -> &'static str {
        self.pick("Cancel", "取消", "取消")
    }

    // ------------------------------------------------------------ 诊断详情

    pub fn bind_failed(self, addr: &str, kind: &str) -> String {
        match self {
            Self::En => format!(
                "Cannot listen on {addr} ({kind}). Free the port, or change `port` in desktop.toml and retry."
            ),
            Self::ZhCn => format!(
                "无法监听 {addr}（{kind}）。请释放该端口，或修改 desktop.toml 中的 port 后重试。"
            ),
            Self::ZhTw => format!(
                "無法監聽 {addr}（{kind}）。請釋放該連接埠，或修改 desktop.toml 中的 port 後重試。"
            ),
        }
    }

    pub fn ui_empty(self, addr: &str, log_path: &str) -> String {
        let label = self.log_label();
        match self {
            Self::En => {
                format!("pi-star is listening on {addr} but the bundled UI has 0 files.\n{label}{log_path}")
            }
            Self::ZhCn => {
                format!("pi-star 已在 {addr} 监听，但内置 UI 文件数为 0。\n{label}{log_path}")
            }
            Self::ZhTw => {
                format!("pi-star 已在 {addr} 監聽，但內建 UI 檔案數為 0。\n{label}{log_path}")
            }
        }
    }

    pub fn exited_with(self, status: &str) -> String {
        match self {
            Self::En => format!("pi-star exited: {status}"),
            Self::ZhCn => format!("pi-star 已退出：{status}"),
            Self::ZhTw => format!("pi-star 已結束：{status}"),
        }
    }

    pub fn exited(self) -> &'static str {
        self.pick("pi-star exited", "pi-star 已退出", "pi-star 已結束")
    }

    pub fn waiting_health(self) -> &'static str {
        self.pick(
            "Timed out waiting for the health check",
            "等待健康检查超时",
            "等待健康檢查逾時",
        )
    }

    pub fn waiting_listening(self) -> &'static str {
        self.pick(
            "Did not receive the listening event",
            "未收到 listening 事件",
            "未收到 listening 事件",
        )
    }

    pub fn timeout_detail(self, prefix: &str, seconds: u64, log_path: &str) -> String {
        let label = self.log_label();
        match self {
            Self::En => format!("{prefix} ({seconds}s).\n{label}{log_path}"),
            Self::ZhCn | Self::ZhTw => format!("{prefix}（{seconds} 秒）。\n{label}{log_path}"),
        }
    }

    pub fn open_log_failed(self, path: &str, error: &str) -> String {
        match self {
            Self::En => format!("Cannot open the log {path}: {error}"),
            Self::ZhCn => format!("打开日志 {path} 失败：{error}"),
            Self::ZhTw => format!("開啟日誌 {path} 失敗：{error}"),
        }
    }

    pub fn dup_log_failed(self, error: &str) -> String {
        match self {
            Self::En => format!("Cannot duplicate the log handle: {error}"),
            Self::ZhCn => format!("复制日志句柄失败：{error}"),
            Self::ZhTw => format!("複製日誌句柄失敗：{error}"),
        }
    }

    pub fn spawn_failed(self, bin: &str, error: &str) -> String {
        match self {
            Self::En => format!("Cannot start {bin}: {error}"),
            Self::ZhCn => format!("启动 {bin} 失败：{error}"),
            Self::ZhTw => format!("啟動 {bin} 失敗：{error}"),
        }
    }

    pub fn no_stdin(self) -> &'static str {
        self.pick(
            "Cannot get pi-star's stdin pipe",
            "无法取得 pi-star 的 stdin 管道",
            "無法取得 pi-star 的 stdin 管線",
        )
    }

    pub fn data_dir_failed(self, error: &str) -> String {
        match self {
            Self::En => format!("Cannot resolve the app data directory: {error}"),
            Self::ZhCn => format!("无法解析应用数据目录：{error}"),
            Self::ZhTw => format!("無法解析應用程式資料目錄：{error}"),
        }
    }

    pub fn create_data_dir_failed(self, path: &str, error: &str) -> String {
        match self {
            Self::En => format!("Cannot create the data directory {path}: {error}"),
            Self::ZhCn => format!("创建数据目录 {path} 失败：{error}"),
            Self::ZhTw => format!("建立資料目錄 {path} 失敗：{error}"),
        }
    }

    pub fn binary_not_found(self, tried: &str) -> String {
        match self {
            Self::En => format!("pi-star executable not found. Tried:\n  - {tried}"),
            Self::ZhCn => format!("未找到 pi-star 可执行文件。已尝试：\n  - {tried}"),
            Self::ZhTw => format!("找不到 pi-star 執行檔。已嘗試：\n  - {tried}"),
        }
    }

    pub fn path_entry(self) -> &'static str {
        self.pick(
            "pi-star in PATH directories",
            "PATH 各目录下的 pi-star",
            "PATH 各目錄下的 pi-star",
        )
    }

    pub fn invalid_listen_addr(self, addr: &str) -> String {
        match self {
            Self::En => format!("Invalid listen address: {addr}"),
            Self::ZhCn => format!("监听地址非法：{addr}"),
            Self::ZhTw => format!("監聽位址無效：{addr}"),
        }
    }

    pub fn health_not_200(self, line: &str) -> String {
        match self {
            Self::En => format!("Health endpoint returned a non-200 response: {line}"),
            Self::ZhCn => format!("健康接口返回非 200：{line}"),
            Self::ZhTw => format!("健康檢查介面回傳非 200：{line}"),
        }
    }

    pub fn health_foreign(self) -> &'static str {
        self.pick(
            "The port is held by another program (health response is not pi-star)",
            "端口由其他程序占用（健康响应不是 pi-star）",
            "連接埠由其他程式佔用（健康回應不是 pi-star）",
        )
    }

    pub fn invalid_console_url(self, target: &str) -> String {
        match self {
            Self::En => format!("Invalid console URL: {target}"),
            Self::ZhCn => format!("控制台地址非法：{target}"),
            Self::ZhTw => format!("主控台位址無效：{target}"),
        }
    }

    pub fn main_window_failed(self, error: &str) -> String {
        match self {
            Self::En => format!("Cannot create the main window: {error}"),
            Self::ZhCn => format!("创建主窗口失败：{error}"),
            Self::ZhTw => format!("建立主視窗失敗：{error}"),
        }
    }

    pub fn main_window_timeout(self, seconds: u64, log_path: &str) -> String {
        let label = self.log_label();
        match self {
            Self::En => format!(
                "The main window did not finish loading within {seconds} seconds.\n{label}{log_path}"
            ),
            Self::ZhCn => format!(
                "主窗口在启动期限（{seconds} 秒）内没有加载完成。\n{label}{log_path}"
            ),
            Self::ZhTw => format!(
                "主視窗在啟動期限（{seconds} 秒）內沒有載入完成。\n{label}{log_path}"
            ),
        }
    }

    pub fn supervisor_missing(self) -> &'static str {
        self.pick(
            "The supervisor is not ready yet",
            "监督器尚未初始化",
            "監督器尚未初始化",
        )
    }

    pub fn unknown_action(self, action: &str) -> String {
        match self {
            Self::En => format!("Unknown desktop action: {action}"),
            Self::ZhCn => format!("未知桌面动作：{action}"),
            Self::ZhTw => format!("未知的桌面動作：{action}"),
        }
    }

    pub fn create_log_failed(self, error: &str) -> String {
        match self {
            Self::En => format!("Cannot create the log: {error}"),
            Self::ZhCn => format!("创建日志失败：{error}"),
            Self::ZhTw => format!("建立日誌失敗：{error}"),
        }
    }

    pub fn open_path_failed(self, path: &str, error: &str) -> String {
        match self {
            Self::En => format!("Cannot open {path}: {error}"),
            Self::ZhCn => format!("打开 {path} 失败：{error}"),
            Self::ZhTw => format!("開啟 {path} 失敗：{error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_tags_map_to_the_supported_locales() {
        assert_eq!(Lang::parse(Some("zh-CN")), Lang::ZhCn);
        assert_eq!(Lang::parse(Some("zh-Hans-CN")), Lang::ZhCn);
        assert_eq!(Lang::parse(Some("zh-TW")), Lang::ZhTw);
        assert_eq!(Lang::parse(Some("zh-Hant-TW")), Lang::ZhTw);
        assert_eq!(Lang::parse(Some("zh-HK")), Lang::ZhTw);
        assert_eq!(Lang::parse(Some("en-US")), Lang::En);
        assert_eq!(Lang::parse(Some("de")), Lang::En);
        assert_eq!(Lang::parse(None), Lang::En);
        assert_eq!(Lang::parse(Some("")), Lang::En);
    }

    #[test]
    fn every_language_has_complete_quit_copy() {
        for lang in [Lang::En, Lang::ZhCn, Lang::ZhTw] {
            assert!(!lang.starting().is_empty());
            assert!(!lang.fatal_title().is_empty());
            assert!(!lang.quit_title().is_empty());
            assert!(!lang.quit().is_empty());
            assert!(!lang.cancel().is_empty());
            assert!(lang.quit_message(2).contains('2'));
        }
        assert_eq!(
            Lang::En.quit_message(1),
            "1 session is still running. Quitting will interrupt it."
        );
        assert_eq!(
            Lang::En.quit_message(3),
            "3 sessions are still running. Quitting will interrupt them."
        );
        assert_eq!(
            Lang::ZhCn.quit_message(1),
            "1 个会话正在运行，退出会中断它。"
        );
        assert_eq!(
            Lang::ZhCn.quit_message(3),
            "3 个会话正在运行，退出会中断它们。"
        );
        assert_eq!(
            Lang::ZhTw.quit_message(2),
            "2 個工作階段正在執行，結束會中斷它們。"
        );
    }

    #[test]
    fn every_language_has_the_display_startup_notice() {
        for lang in [Lang::En, Lang::ZhCn, Lang::ZhTw] {
            assert!(!lang.display_driver_title().is_empty());
            assert!(lang
                .display_driver_message()
                .contains("WEBKIT_DISABLE_DMABUF_RENDERER"));
        }
    }

    #[test]
    fn details_keep_their_placeholders() {
        assert!(Lang::En
            .bind_failed("127.0.0.1:1", "in-use")
            .contains("127.0.0.1:1"));
        assert!(Lang::ZhCn
            .timeout_detail("等待健康检查超时", 20, "/tmp/log")
            .contains("/tmp/log"));
        assert!(Lang::ZhTw.binary_not_found("a\n  - b").contains("a\n  - b"));
        assert!(Lang::En.main_window_timeout(15, "/tmp/log").contains("15"));
    }
}
