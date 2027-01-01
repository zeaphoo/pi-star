//! 桌面壳的 IPC 命令。
//!
//! `desktop_action` 只给内置 splash 用；`read_clipboard_image` 给主窗口的
//! 输入框兜底（WebKitGTK 的 paste 事件拿不到剪贴板图片），两者由各自的
//! capability 授权，互不扩大权限面。

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::i18n::Lang;
use crate::supervisor::Supervisor;

#[tauri::command]
pub fn desktop_action(app: AppHandle, action: String) -> Result<(), String> {
    match action.as_str() {
        "retry" => {
            if let Some(supervisor) = app.try_state::<Arc<Supervisor>>() {
                supervisor.restart(&app);
            }
            Ok(())
        }
        "quit" => {
            let supervisor = app
                .try_state::<Arc<Supervisor>>()
                .map(|state| Arc::clone(&state));
            let handle = app.clone();
            // 清理可能需要几秒，放到后台，避免阻塞 IPC。
            std::thread::spawn(move || {
                if let Some(supervisor) = supervisor {
                    supervisor.shutdown();
                }
                handle.exit(0);
            });
            Ok(())
        }
        "open-log" => {
            let Some(supervisor) = app.try_state::<Arc<Supervisor>>() else {
                return Err(Lang::detect().supervisor_missing().to_string());
            };
            open_path(&supervisor.log_path(), supervisor.lang())
        }
        other => Err(Lang::detect().unknown_action(other)),
    }
}

/// 读取 Linux 剪贴板上的图片，返回 `{ data, mimeType }`；没有图片时为 `null`。
///
/// 只是图片兜底：当 WebKitGTK 的 `paste` 事件没有给出 `image/*` 项时，输入框
/// 调用它再试一次，不改变普通文本粘贴的任何行为。
#[tauri::command]
pub async fn read_clipboard_image(
) -> Result<Option<crate::clipboard::ClipboardImagePayload>, String> {
    crate::clipboard::read_image_base64().await
}

/// 把主窗口当前编辑框的光标矩形（视口坐标）交给 WebKitGTK 的输入法上下文。
#[tauri::command]
pub fn ime_cursor_area(
    window: tauri::WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    crate::ime::notify_cursor_area(&window, x, y, width, height);
    Ok(())
}

fn open_path(path: &Path, lang: Lang) -> Result<(), String> {
    if !path.exists() {
        std::fs::write(path, b"").map_err(|error| lang.create_log_failed(&error.to_string()))?;
    }

    #[cfg(target_os = "macos")]
    let command = {
        let mut command = std::process::Command::new("open");
        command.arg(path);
        command
    };
    #[cfg(windows)]
    let command = {
        let mut command = std::process::Command::new("cmd");
        command.arg("/C").arg("start").arg("").arg(path);
        command
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(path);
        command
    };

    crate::window::spawn_and_reap(command)
        .map_err(|error| lang.open_path_failed(&path.display().to_string(), &error.to_string()))
}
