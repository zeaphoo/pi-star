//! Linux/WebKitGTK 可见 WebView 快照。

use std::sync::mpsc::Sender;

use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

use super::CaptureError;

/// 在 GTK 主线程上发起 WebKitGTK 可见区域快照，回调中编码为 PNG 并送回。
pub(super) fn capture_visible(
    platform_webview: &tauri::webview::PlatformWebview,
    tx: Sender<Result<Vec<u8>, CaptureError>>,
) {
    let webview = platform_webview.inner();
    webview.snapshot(
        SnapshotRegion::Visible,
        SnapshotOptions::NONE,
        None::<&webkit2gtk::gio::Cancellable>,
        move |result| {
            let outcome = match result {
                Ok(surface) => {
                    let mut png = Vec::new();
                    match surface.write_to_png(&mut png) {
                        Ok(()) if !png.is_empty() => Ok(png),
                        Ok(()) => {
                            eprintln!("preview_capture: WebKitGTK 快照为空");
                            Err(CaptureError::CaptureFailed)
                        }
                        Err(error) => {
                            eprintln!("preview_capture: WebKitGTK 快照编码 PNG 失败：{error}");
                            Err(CaptureError::CaptureFailed)
                        }
                    }
                }
                Err(error) => {
                    eprintln!("preview_capture: WebKitGTK 快照失败：{error}");
                    Err(CaptureError::CaptureFailed)
                }
            };
            let _ = tx.send(outcome);
        },
    );
}
