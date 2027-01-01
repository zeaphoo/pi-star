//! Linux 剪贴板上的图片：经壳自己的 Tauri command 传给页面。
//!
//! WebKitGTK 的 `paste` 事件对象不会带出剪贴板里的图片（`clipboardData.items`
//! 是空的，`text/plain` 也是空的），而 Async Clipboard 的
//! `ClipboardPermissionRequest` 在 Tauri 2.12 的权限回调里只归类成 `Other`。
//! 这里由壳直接通过 GTK 读剪贴板，把图片编码成 PNG base64 返回；页面在原生
//! 粘贴没有拿到图片时调用它兜底。

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImagePayload {
    pub data: String,
    pub mime_type: String,
}

/// 把剪贴板图片读成 PNG base64；剪贴板里没有图片时返回 `None`。
///
/// GTK 的剪贴板 API 必须在主线程上发起（异步回调也在 GLib 主循环上跑）。
/// 命令本身是异步的，主线程只负责发起请求，等待结果在阻塞线程池里完成，不会
/// 卡住界面事件循环。
#[cfg(target_os = "linux")]
pub async fn read_image_base64() -> Result<Option<ClipboardImagePayload>, String> {
    use base64::Engine;
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel();
    gtk::glib::MainContext::default().invoke(move || {
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        clipboard.request_image(move |_clipboard, pixbuf| {
            let payload = pixbuf.and_then(|pixbuf| {
                let bytes = pixbuf.save_to_bufferv("png", &[]).ok()?;
                Some(ClipboardImagePayload {
                    data: base64::engine::general_purpose::STANDARD.encode(bytes),
                    mime_type: "image/png".to_string(),
                })
            });
            let _ = tx.send(payload);
        });
    });

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(3))
            .map_err(|_| "Timed out reading the clipboard image".to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(not(target_os = "linux"))]
pub async fn read_image_base64() -> Result<Option<ClipboardImagePayload>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "linux")]
    #[test]
    fn pixbuf_encodes_png_base64() {
        use base64::Engine;
        use gtk::prelude::*;

        let pixbuf =
            gtk::gdk_pixbuf::Pixbuf::new(gtk::gdk_pixbuf::Colorspace::Rgb, true, 8, 2, 2).unwrap();
        pixbuf.fill(0xff0000ff);
        let bytes = pixbuf.save_to_bufferv("png", &[]).unwrap();
        assert!(bytes.starts_with(&[0x89, b'P', b'N', b'G']));
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .unwrap(),
            bytes
        );
    }
}
