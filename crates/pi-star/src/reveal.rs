//! "Show in file manager": hand a path to the desktop's file manager.
//!
//! On Linux the obvious route, `xdg-open <directory>`, is only as good as the
//! `inode/directory` MIME association. Any application may claim that type,
//! and a broken claim — a handler that does not accept a path — still exits
//! with status 0, so nothing opens and the caller cannot tell. Prefer the
//! standard `org.freedesktop.FileManager1.ShowItems` call: it reaches the file
//! manager itself, selects the entry, and ignores MIME defaults. Known
//! managers and `xdg-open` stay as fallbacks.

use std::path::Path;

#[cfg(all(unix, not(target_os = "macos")))]
use std::process::{Command, Stdio};

/// Show `target` (and select it, where the platform can) in the file manager.
pub fn reveal(target: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let mut command = std::process::Command::new("open");
        command.args(["-R".to_string(), target.to_string_lossy().into_owned()]);
        return crate::launcher::spawn_and_reap(command)
            .map_err(|error| format!("could not start open: {error}"));
    }
    #[cfg(target_os = "windows")]
    {
        let mut command = std::process::Command::new("explorer");
        command.arg(format!("/select,{}", target.to_string_lossy()));
        return crate::launcher::spawn_and_reap(command)
            .map_err(|error| format!("could not start explorer: {error}"));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        reveal_linux(target)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn reveal_linux(target: &Path) -> Result<(), String> {
    if file_manager1_show_items(&file_uri(target)) {
        return Ok(());
    }
    if launch_file_manager(target) {
        return Ok(());
    }
    // The last resort: open the containing directory, as before, and let the
    // desktop's association decide. It also covers file managers that accept
    // a directory but offer no "select this entry" flag.
    let directory = if target.is_dir() {
        target
    } else {
        target.parent().unwrap_or(target)
    };
    let mut command = Command::new("xdg-open");
    command.arg(directory);
    crate::launcher::spawn_and_reap(command)
        .map_err(|error| format!("could not start a file manager: {error}"))
}

/// Ask the running file manager to show and select the entry.
///
/// `gdbus` and `dbus-send` both exit non-zero when no one provides
/// `org.freedesktop.FileManager1` (no file manager running, or one that does
/// not implement the interface), which is exactly the signal to fall back.
#[cfg(all(unix, not(target_os = "macos")))]
fn file_manager1_show_items(uri: &str) -> bool {
    // Without a session bus the helpers would only print an error.
    if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
        return false;
    }
    let mut gdbus = Command::new("gdbus");
    gdbus.args([
        "call",
        "--session",
        "--dest",
        "org.freedesktop.FileManager1",
        "--object-path",
        "/org/freedesktop/FileManager1",
        "--method",
        "org.freedesktop.FileManager1.ShowItems",
    ]);
    gdbus.arg(format!("['{uri}']")).arg("");
    if succeeds(gdbus) {
        return true;
    }
    let mut dbus_send = Command::new("dbus-send");
    dbus_send.args([
        "--session",
        "--print-reply",
        "--dest=org.freedesktop.FileManager1",
        "/org/freedesktop/FileManager1",
        "org.freedesktop.FileManager1.ShowItems",
    ]);
    dbus_send.arg(format!("array:string:{uri}")).arg("string:");
    succeeds(dbus_send)
}

/// Launch a known file manager that can select the entry.
#[cfg(all(unix, not(target_os = "macos")))]
fn launch_file_manager(target: &Path) -> bool {
    const MANAGERS: &[&str] = &["nautilus", "dolphin", "thunar"];
    MANAGERS.iter().any(|manager| {
        let mut command = Command::new(manager);
        command.arg("--select").arg(target);
        succeeds(command)
    })
}

/// Run a short-lived helper; true only when it started *and* exited cleanly.
#[cfg(all(unix, not(target_os = "macos")))]
fn succeeds(mut command: Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// `file://` URI for a path, percent-encoding everything a URI cannot carry.
///
/// `ShowItems` takes URIs, and encoding keeps quoting out of the GVariant /
/// `dbus-send` arguments: the result is ASCII without quotes or backslashes.
#[cfg(all(unix, not(target_os = "macos")))]
fn file_uri(path: &Path) -> String {
    let bytes = path.as_os_str().as_encoded_bytes();
    let mut uri = String::with_capacity(bytes.len() + 7);
    uri.push_str("file://");
    for byte in bytes {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
                uri.push(*byte as char);
            }
            _ => uri.push_str(&format!("%{byte:02X}")),
        }
    }
    uri
}

#[cfg(all(test, unix, not(target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn file_uri_keeps_slashes_and_encodes_the_rest() {
        assert_eq!(
            file_uri(Path::new("/tmp/a b/文件'x'#1?.txt")),
            "file:///tmp/a%20b/%E6%96%87%E4%BB%B6%27x%27%231%3F.txt"
        );
    }

    #[test]
    fn file_uri_has_no_quoting_characters() {
        let uri = file_uri(Path::new("/tmp/it's a \"test\"\\"));
        assert!(!uri.contains('\''), "{uri}");
        assert!(!uri.contains('"'), "{uri}");
        assert!(!uri.contains('\\'), "{uri}");
    }
}
