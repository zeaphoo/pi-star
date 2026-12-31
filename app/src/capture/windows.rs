//! Windows/WebView2 可见 WebView 快照。

use std::sync::mpsc::Sender;

use webview2_com::CapturePreviewCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
use windows::Win32::UI::Shell::SHCreateMemStream;

use super::CaptureError;

/// 读取内存流中的 PNG 字节，避免无界增长。
const MAX_STREAM_BYTES: usize = 64 * 1024 * 1024;

/// 在 WebView2 UI 线程上发起 `CapturePreview(PNG)`，完成回调把内存流转成字节送回。
pub(super) fn capture_visible(
    platform_webview: &tauri::webview::PlatformWebview,
    tx: Sender<Result<Vec<u8>, CaptureError>>,
) {
    let controller = platform_webview.controller();
    let webview = match unsafe { controller.CoreWebView2() } {
        Ok(webview) => webview,
        Err(error) => {
            eprintln!("preview_capture: 获取 WebView2 失败：{error}");
            let _ = tx.send(Err(CaptureError::CaptureFailed));
            return;
        }
    };

    let stream = match unsafe { SHCreateMemStream(None) } {
        Some(stream) => stream,
        None => {
            eprintln!("preview_capture: 创建 WebView2 内存流失败");
            let _ = tx.send(Err(CaptureError::CaptureFailed));
            return;
        }
    };

    let stream_for_callback = stream.clone();
    let tx_for_callback = tx.clone();
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
        let outcome = match result {
            Ok(()) => match unsafe { read_stream(&stream_for_callback) } {
                Ok(bytes) if !bytes.is_empty() => Ok(bytes),
                Ok(_) => {
                    eprintln!("preview_capture: WebView2 CapturePreview 返回空流");
                    Err(CaptureError::CaptureFailed)
                }
                Err(error) => Err(error),
            },
            Err(error) => {
                eprintln!("preview_capture: WebView2 CapturePreview 失败：{error}");
                Err(CaptureError::CaptureFailed)
            }
        };
        let _ = tx_for_callback.send(outcome);
        Ok(())
    }));

    if let Err(error) = unsafe {
        webview.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream,
            &handler,
        )
    } {
        eprintln!("preview_capture: 调用 WebView2 CapturePreview 失败：{error}");
        let _ = tx.send(Err(CaptureError::CaptureFailed));
    }
}

unsafe fn read_stream(stream: &IStream) -> Result<Vec<u8>, CaptureError> {
    stream.Seek(0, STREAM_SEEK_SET, None).map_err(|error| {
        eprintln!("preview_capture: WebView2 流定位失败：{error}");
        CaptureError::CaptureFailed
    })?;

    let mut bytes = Vec::new();
    let mut chunk = [0u8; 32 * 1024];
    loop {
        let mut read = 0u32;
        let result = stream.Read(
            chunk.as_mut_ptr().cast::<core::ffi::c_void>(),
            chunk.len() as u32,
            Some(&mut read),
        );
        if result.is_err() {
            eprintln!("preview_capture: 读取 WebView2 流失败：{result:?}");
            return Err(CaptureError::CaptureFailed);
        }
        let count = read as usize;
        if count == 0 {
            break;
        }
        if count > chunk.len() {
            eprintln!("preview_capture: WebView2 流返回越界长度");
            return Err(CaptureError::CaptureFailed);
        }
        bytes.extend_from_slice(&chunk[..count]);
        if bytes.len() > MAX_STREAM_BYTES {
            eprintln!("preview_capture: WebView2 快照流超过保护上限");
            return Err(CaptureError::CaptureFailed);
        }
    }
    Ok(bytes)
}
