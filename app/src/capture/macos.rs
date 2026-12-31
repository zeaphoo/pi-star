//! macOS/WKWebView 可见 WebView 快照。

use std::sync::mpsc::Sender;

use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::NSImage;
use objc2_foundation::NSError;
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

use super::CaptureError;

/// 在主线程上调用 `WKWebView takeSnapshotWithConfiguration:`，回调取 NSImage 的
/// TIFF 表示并送回；TIFF 由共享后处理用 `image` crate 解码。
pub(super) fn capture_visible(
    platform_webview: &tauri::webview::PlatformWebview,
    tx: Sender<Result<Vec<u8>, CaptureError>>,
) {
    let pointer = platform_webview.inner().cast::<WKWebView>();
    if pointer.is_null() {
        eprintln!("preview_capture: WKWebView 句柄为空");
        let _ = tx.send(Err(CaptureError::CaptureFailed));
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else {
        eprintln!("preview_capture: WKWebView 快照不在主线程");
        let _ = tx.send(Err(CaptureError::CaptureFailed));
        return;
    };

    let configuration = unsafe { WKSnapshotConfiguration::new(mtm) };
    unsafe { configuration.setAfterScreenUpdates(true) };

    let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let outcome = if !error.is_null() {
            eprintln!("preview_capture: WKWebView 快照失败");
            Err(CaptureError::CaptureFailed)
        } else if image.is_null() {
            eprintln!("preview_capture: WKWebView 快照返回空图像");
            Err(CaptureError::CaptureFailed)
        } else {
            let image = unsafe { &*image };
            match image.TIFFRepresentation() {
                Some(data) => {
                    let bytes = data.to_vec();
                    if bytes.is_empty() {
                        eprintln!("preview_capture: WKWebView 快照 TIFF 为空");
                        Err(CaptureError::CaptureFailed)
                    } else {
                        Ok(bytes)
                    }
                }
                None => {
                    eprintln!("preview_capture: WKWebView 快照无法生成 TIFF");
                    Err(CaptureError::CaptureFailed)
                }
            }
        };
        let _ = tx.send(outcome);
    });

    let webview = unsafe { &*pointer };
    unsafe {
        webview.takeSnapshotWithConfiguration_completionHandler(Some(&configuration), &block);
    }
}
