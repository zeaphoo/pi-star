//! Linux WebKitGTK 输入法光标位置修正。
//!
//! wry 保持 `set_enable_preedit(false)` 不动：在 WebKitGTK 2.52 上打开 preedit
//! 会让系统输入法在框内画下划线时穿过后面的文字，比系统候选窗更难用。
//! 但 WebKitGTK 自己的光标矩形按文档坐标计算，页面滚动后候选窗会跑偏（Tauri
//! issue #11412）。这里让页面把焦点编辑框的真实光标矩形（视口坐标）报上来，
//! 壳用 `notify_cursor_area` 覆盖 WebKit 的坐标。

/// 把焦点编辑框的光标矩形（视口坐标）告知 WebKit 的输入法上下文，让系统
/// 候选窗跟着光标走，尤其是页面滚动之后（见 Tauri issue #11412 的定位问题）。
#[cfg(target_os = "linux")]
pub fn notify_cursor_area(
    window: &tauri::WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) {
    use webkit2gtk::{InputMethodContextExt, WebViewExt};

    if let Err(error) = window.with_webview(move |platform_webview| {
        let webview = platform_webview.inner();
        if let Some(context) = webview.input_method_context() {
            context.notify_cursor_area(x, y, width, height);
        }
    }) {
        eprintln!("无法更新输入法光标位置：{error}");
    }
}

#[cfg(not(target_os = "linux"))]
pub fn notify_cursor_area(
    _window: &tauri::WebviewWindow,
    _x: i32,
    _y: i32,
    _width: i32,
    _height: i32,
) {}
