//! 窗口编排：内置 splash、主窗口、关窗确认、状态注入与提示窗口。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    Wry,
};
#[cfg(target_os = "linux")]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::i18n::Lang;
use crate::supervisor::{FailureKind, StatusView, Supervisor};

pub const SPLASH: &str = "splash";
pub const MAIN: &str = "main";
pub const SPLASH_SIZE: (f64, f64) = (520.0, 380.0);
pub const MAIN_SIZE: (f64, f64) = (1280.0, 840.0);
pub const MIN_MAIN_SIZE: (f64, f64) = (900.0, 600.0);

/// Unique labels for windows opened by `window.open`.
static POPUP_SEQ: AtomicUsize = AtomicUsize::new(0);

/// 控制台页面（生产回环端口与 debug dev URL）的精确 origin 匹配模式。
///
/// 只匹配 scheme、host、port 与末尾 `/`，不授权 `127.0.0.1:*`。
pub fn console_origin_patterns(port: u16, dev_url: Option<&str>) -> Vec<String> {
    let mut origins = vec![format!("http://127.0.0.1:{port}/")];
    if let Some(dev_url) = dev_url {
        let origin = format!("{}/", dev_url.trim_end_matches('/'));
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    origins
}

/// 注入到 pi-star 页面的只读桌面标记。
///
/// 只有具备 `preview_capture` capability 的主窗口传 `capture: true`；同源
/// `window.open` 新窗口传 `false`，splash 不注入该标记。同时装入渲染器心跳：
/// 它在页面的主线程上每秒跑一次，主线程一旦被死循环占住心跳就停，
/// `watchdog` 据此重建卡死的主窗口。心跳顺带上报界面语言（页面自己保存的
/// `pi-locale`，没有则用 `navigator.language`），壳用它本地化自己的关窗确认
/// 框；只在同一个 origin 内读 localStorage，不涉及任何权限。
fn marker_script(client: &str, capture: bool) -> String {
    format!(
        r#"(function(){{var m={{version:1,desktop:true,platform:"{platform}",shell:"tauri",capture:{capture},debug:{debug}}};try{{Object.defineProperty(window,"__PI_STAR__",{{value:Object.freeze(m),writable:false,configurable:false}});}}catch(e){{window.__PI_STAR__=Object.freeze(m);}}var lang=function(){{try{{var v=localStorage.getItem("pi-locale");if(v)return v;}}catch(e){{}}return (navigator.language||"");}};var beat=function(){{try{{fetch("/api/desktop/alive?client={client}&lang="+encodeURIComponent(lang()),{{method:"POST",cache:"no-store",keepalive:true}}).catch(function(){{}});}}catch(e){{}}}};beat();setInterval(beat,1000);}})();"#,
        platform = std::env::consts::OS,
        capture = capture,
        debug = cfg!(debug_assertions),
        client = client,
    )
}

pub fn ensure_splash(app: &AppHandle, supervisor: &Arc<Supervisor>) {
    if let Some(window) = app.get_webview_window(SPLASH) {
        let _ = window.show();
        let _ = window.set_focus();
        supervisor.apply_status_to(&window);
        return;
    }

    let sup = Arc::clone(supervisor);
    let Ok(window) = WebviewWindowBuilder::new(app, SPLASH, WebviewUrl::App("index.html".into()))
        .title("Pi Star")
        .inner_size(SPLASH_SIZE.0, SPLASH_SIZE.1)
        .resizable(false)
        .on_page_load(move |window, _payload| sup.apply_status_to(&window))
        .build()
    else {
        return;
    };
    let _ = window.set_size(LogicalSize::new(SPLASH_SIZE.0, SPLASH_SIZE.1));
    let _ = window.center();
    supervisor.apply_status_to(&window);
}

pub fn open_main(app: &AppHandle, supervisor: &Arc<Supervisor>, target: &str) {
    if let Some(window) = app.get_webview_window(MAIN) {
        bring_to_front(&window);
        return;
    }

    let lang = supervisor.lang();
    let Ok(url) = target.parse::<tauri::Url>() else {
        supervisor.fail(
            app,
            FailureKind::LoadTimeout,
            lang.invalid_console_url(target),
        );
        return;
    };

    let sup = Arc::clone(supervisor);
    let popup_app = app.clone();
    let popup_origin = url.clone();
    // The page handles file drops itself through HTML5 `DataTransfer`; Tauri's
    // native drag-drop handler would consume them before they reach the page.
    let built = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("Pi Star")
        .inner_size(MAIN_SIZE.0, MAIN_SIZE.1)
        .min_inner_size(MIN_MAIN_SIZE.0, MIN_MAIN_SIZE.1)
        .visible(false)
        .initialization_script(marker_script(MAIN, true))
        .disable_drag_drop_handler()
        .on_new_window(move |url, features| {
            handle_new_window(&popup_app, &popup_origin, url, features)
        })
        .on_page_load(move |window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                sup.mark_main_ready();
                let _ = window.show();
                let _ = window.set_focus();
                if let Some(splash) = window.app_handle().get_webview_window(SPLASH) {
                    let _ = splash.close();
                }
            }
        })
        .build();

    let window = match built {
        Ok(window) => window,
        Err(error) => {
            supervisor.fail(
                app,
                FailureKind::LoadTimeout,
                lang.main_window_failed(&error.to_string()),
            );
            #[cfg(target_os = "linux")]
            warn_display_startup_failure(app, supervisor);
            return;
        }
    };
    let _ = window.set_size(LogicalSize::new(MAIN_SIZE.0, MAIN_SIZE.1));
    let _ = window.center();
    install_close_guard(&window, supervisor);

    let sup = Arc::clone(supervisor);
    let handle = app.clone();
    let log_path = supervisor.log_path();
    let remaining = supervisor.startup_remaining();
    std::thread::spawn(move || {
        if !remaining.is_zero() {
            std::thread::sleep(remaining);
        }
        if !sup.main_ready() {
            sup.fail(
                &handle,
                FailureKind::LoadTimeout,
                lang.main_window_timeout(
                    remaining.as_secs().max(1),
                    &log_path.display().to_string(),
                ),
            );
            #[cfg(target_os = "linux")]
            warn_display_startup_failure(&handle, &sup);
        }
    });
}

/// Linux 下 WebKitGTK/显卡驱动异常时，splash 这个 WebView 也可能根本显示不出来；
/// 主窗口在启动期限内一直没有出现时再弹一个原生 GTK 对话框，确保用户能看到驱动提示。
#[cfg(target_os = "linux")]
fn warn_display_startup_failure(app: &AppHandle, supervisor: &Arc<Supervisor>) {
    let lang = supervisor.lang();
    app.dialog()
        .message(lang.display_driver_message())
        .title(lang.display_driver_title())
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::Ok)
        .show(|_| {});
}

/// Create a native window for same-origin `window.open` requests. External
/// links go to the system browser; they never get a Tauri webview.
fn handle_new_window(
    app: &AppHandle,
    origin: &tauri::Url,
    url: tauri::Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<Wry> {
    if url.origin() == origin.origin() {
        let label = format!(
            "pi-star-window-{}",
            POPUP_SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let nested_app = app.clone();
        let nested_origin = origin.clone();
        let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
            .title("Pi Star")
            .inner_size(1200.0, 800.0)
            .window_features(features)
            .initialization_script(marker_script(&label, false))
            .disable_drag_drop_handler()
            .on_document_title_changed(|window, title| {
                let _ = window.set_title(&title);
            })
            .on_new_window(move |url, features| {
                handle_new_window(&nested_app, &nested_origin, url, features)
            });
        match builder.build() {
            Ok(window) => NewWindowResponse::Create { window },
            Err(error) => {
                eprintln!("创建新窗口失败：{error}");
                NewWindowResponse::Deny
            }
        }
    } else {
        open_external(&url);
        NewWindowResponse::Deny
    }
}

fn open_external(url: &tauri::Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto") {
        return;
    }
    #[cfg(target_os = "macos")]
    let command = {
        let mut command = std::process::Command::new("open");
        command.arg(url.as_str());
        command
    };
    #[cfg(windows)]
    let command = {
        let mut command = std::process::Command::new("cmd");
        command.arg("/C").arg("start").arg("").arg(url.as_str());
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(url.as_str());
        command
    };
    let _ = spawn_and_reap(command);
}

/// Spawn a short-lived launcher (`open`, `xdg-open`, …) and reap it on a
/// background thread. Dropping a `std::process::Child` without `wait()` leaves
/// a zombie entry in the process table until the shell exits; on macOS those
/// zombies show up in Activity Monitor and cannot be killed from there.
pub(crate) fn spawn_and_reap(mut command: std::process::Command) -> std::io::Result<()> {
    let mut child = command.spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// 主窗口的关闭按钮就是“退出”：有会话在跑时先确认，取消则窗口原样保留。
///
/// 只装在主窗口上；弹窗、splash 的关闭走默认路径。壳自己的拆窗（看门狗、
/// 失败清理）用 `destroy()`，不会触发这里。
fn install_close_guard(window: &WebviewWindow, supervisor: &Arc<Supervisor>) {
    let app = window.app_handle().clone();
    let supervisor = Arc::clone(supervisor);
    window.on_window_event(move |event| {
        let WindowEvent::CloseRequested { api, .. } = event else {
            return;
        };
        // 控制台在跑才需要保护；启动中/失败页关窗就是直接退出。
        if !supervisor.running() || supervisor.is_quitting() {
            return;
        }
        api.prevent_close();
        crate::quit::request_quit(&app, &supervisor);
    });
}

/// Close every console window (main and popups) but keep splash.
pub fn close_console_windows(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label != SPLASH {
            // destroy 而不是 close：不受关窗确认拦截，也不会发出 CloseRequested。
            let _ = window.destroy();
        }
    }
}

pub fn bring_to_front(window: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn inject_status_to_splash(app: &AppHandle, supervisor: &Arc<Supervisor>) {
    if let Some(window) = app.get_webview_window(SPLASH) {
        supervisor.apply_status_to(&window);
    }
}

pub fn inject_status(window: &WebviewWindow, view: &StatusView, lang: Lang) {
    let status = json_string(&view.status);
    let hint = json_option(&view.hint);
    let detail = json_option(&view.detail);
    let log_path = json_option(&view.log_path);
    let strings = status_strings(lang);
    let _ = window.eval(format!(
        "{strings}window.pistarSetStatus && window.pistarSetStatus({status}, {hint}, {detail}, {}, {log_path});",
        if view.failed { "true" } else { "false" },
    ));
}

/// splash 页自己的按钮/前缀文案，随状态一起推给页面；页面只负责渲染。
fn status_strings(lang: Lang) -> String {
    format!(
        "window.pistarSetStrings && window.pistarSetStrings({{retry:{},openLog:{},quit:{},logPrefix:{}}});",
        json_string(lang.retry()),
        json_string(lang.open_log()),
        json_string(lang.quit()),
        json_string(lang.log_label()),
    )
}

pub fn show_fatal(app: &AppHandle, lang: Lang, message: &str) {
    let view = StatusView {
        status: lang.fatal_title().to_string(),
        hint: None,
        detail: Some(message.to_string()),
        failed: true,
        log_path: None,
    };
    let for_load = view.clone();
    let Ok(window) = WebviewWindowBuilder::new(app, SPLASH, WebviewUrl::App("index.html".into()))
        .title("Pi Star")
        .inner_size(SPLASH_SIZE.0, SPLASH_SIZE.1)
        .resizable(false)
        .on_page_load(move |window, _payload| inject_status(&window, &for_load, lang))
        .build()
    else {
        return;
    };
    let _ = window.set_size(LogicalSize::new(SPLASH_SIZE.0, SPLASH_SIZE.1));
    let _ = window.center();
    inject_status(&window, &view, lang);
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

fn json_option(value: &Option<String>) -> String {
    match value {
        Some(value) => serde_json::to_string(value).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splash_strings_are_pushed_as_json() {
        let js = status_strings(Lang::ZhCn);
        assert!(js.contains("window.pistarSetStrings"));
        assert!(js.contains("重试"));
        assert!(js.contains("日志："));
        assert!(status_strings(Lang::En).contains("Open log"));
    }

    #[test]
    fn marker_script_installs_the_renderer_heartbeat() {
        let script = marker_script(MAIN, true);
        assert!(script.contains("__PI_STAR__"));
        assert!(script.contains("capture:true"));
        assert!(script.contains("/api/desktop/alive?client=main&lang="));
        assert!(script.contains("pi-locale"));
        assert!(script.contains("setInterval(beat,1000)"));
    }

    #[test]
    fn popup_marker_does_not_report_capture_capability() {
        let script = marker_script("pi-star-window-0", false);
        assert!(script.contains("__PI_STAR__"));
        assert!(script.contains("capture:false"));
        assert!(!script.contains("capture:true"));
    }

    #[test]
    fn console_origin_patterns_are_exact() {
        let origins = console_origin_patterns(4321, None);
        assert_eq!(origins, vec!["http://127.0.0.1:4321/".to_string()]);
        assert!(!origins.iter().any(|origin| origin.contains('*')));

        let origins = console_origin_patterns(4321, Some("http://127.0.0.1:30152/"));
        assert_eq!(
            origins,
            vec![
                "http://127.0.0.1:4321/".to_string(),
                "http://127.0.0.1:30152/".to_string(),
            ]
        );
        assert_eq!(
            console_origin_patterns(4321, Some("http://127.0.0.1:4321")),
            vec!["http://127.0.0.1:4321/".to_string()]
        );
    }
}
