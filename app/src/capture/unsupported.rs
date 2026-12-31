//! 其他平台没有受支持的原生 WebView 快照实现。

use std::sync::mpsc::Sender;

use super::CaptureError;

pub(super) fn capture_visible(
    _platform_webview: &tauri::webview::PlatformWebview,
    tx: Sender<Result<Vec<u8>, CaptureError>>,
) {
    let _ = tx.send(Err(CaptureError::PlatformUnsupported));
}
