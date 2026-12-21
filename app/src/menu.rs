//! macOS 原生菜单：App / Edit / View / Window / Help。
//!
//! 原生菜单只负责系统 role 与少量应用级命令；应用命令通过只含 command id 的
//! `pi-star:command` 事件进入页面 dispatcher，不扩大主窗口的 Tauri IPC/ACL。
//! 系统/应用级 accelerator 由菜单独占（页面不重复监听同一 chord），上下文
//! 命令（标签、编辑器、终端、菜单）仍归页面所有。

#![cfg(target_os = "macos")]

use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime};

use crate::window::MAIN;

/// Commands the native menu may dispatch. Kept as an explicit allow-list so the
/// bridge can never carry arbitrary command ids.
const BRIDGE_COMMANDS: &[&str] = &[
    "session.new",
    "project.open",
    "command.palette",
    "settings.open",
    "view.chat",
    "view.trace",
    "view.code",
    "view.git",
    "view.terminal",
    "view.preview",
    "sidebar.toggle",
    "dock.toggle",
    "help.shortcuts",
    "window.close",
];

fn item<R: Runtime>(
    app: &AppHandle<R>,
    id: &'static str,
    text: &str,
    accelerator: Option<&str>,
) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, id, text, true, accelerator)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    use PredefinedMenuItem as Pre;

    // App menu: About / Settings / Hide / Hide Others / Show All / Quit.
    let about = Pre::about(app, None, None)?;
    let sep1 = Pre::separator(app)?;
    let settings = item(app, "settings.open", "Settings…", Some("CmdOrCtrl+,"))?;
    let sep2 = Pre::separator(app)?;
    let hide = Pre::hide(app, None)?;
    let hide_others = Pre::hide_others(app, None)?;
    let show_all = Pre::show_all(app, None)?;
    let sep3 = Pre::separator(app)?;
    let quit = Pre::quit(app, None)?;
    let app_items: [&dyn tauri::menu::IsMenuItem<R>; 9] = [
        &about,
        &sep1,
        &settings,
        &sep2,
        &hide,
        &hide_others,
        &show_all,
        &sep3,
        &quit,
    ];
    let app_menu = Submenu::with_id_and_items(app, "app", "Pi Star", true, &app_items)?;

    // Edit menu: standard roles (copy/paste/undo/…).
    let undo = Pre::undo(app, None)?;
    let redo = Pre::redo(app, None)?;
    let edit_sep1 = Pre::separator(app)?;
    let cut = Pre::cut(app, None)?;
    let copy = Pre::copy(app, None)?;
    let paste = Pre::paste(app, None)?;
    let select_all = Pre::select_all(app, None)?;
    let edit_items: [&dyn tauri::menu::IsMenuItem<R>; 7] =
        [&undo, &redo, &edit_sep1, &cut, &copy, &paste, &select_all];
    let edit_menu = Submenu::with_id_and_items(app, "edit", "Edit", true, &edit_items)?;

    // View menu: main views, panels, full screen.
    let view_chat = item(app, "view.chat", "Chat", Some("CmdOrCtrl+1"))?;
    let view_trace = item(app, "view.trace", "Trace", Some("CmdOrCtrl+2"))?;
    let view_code = item(app, "view.code", "Code", Some("CmdOrCtrl+3"))?;
    let view_git = item(app, "view.git", "Diff", Some("CmdOrCtrl+4"))?;
    let view_terminal = item(app, "view.terminal", "Terminal", Some("CmdOrCtrl+5"))?;
    let view_preview = item(app, "view.preview", "Preview", Some("CmdOrCtrl+6"))?;
    let view_sep1 = Pre::separator(app)?;
    let new_session = item(app, "session.new", "New Session", Some("CmdOrCtrl+N"))?;
    let open_project = item(app, "project.open", "Open Project…", Some("CmdOrCtrl+O"))?;
    let sep_views = Pre::separator(app)?;
    let command_palette = item(
        app,
        "command.palette",
        "Command Palette…",
        Some("CmdOrCtrl+Shift+P"),
    )?;
    let view_sep2 = Pre::separator(app)?;
    let sidebar = item(app, "sidebar.toggle", "Toggle Sidebar", Some("CmdOrCtrl+B"))?;
    let dock = item(
        app,
        "dock.toggle",
        "Toggle Right Dock",
        Some("CmdOrCtrl+Shift+B"),
    )?;
    let view_sep3 = Pre::separator(app)?;
    let fullscreen = Pre::fullscreen(app, None)?;
    let view_items: [&dyn tauri::menu::IsMenuItem<R>; 16] = [
        &view_chat,
        &view_trace,
        &view_code,
        &view_git,
        &view_terminal,
        &view_preview,
        &view_sep1,
        &new_session,
        &open_project,
        &sep_views,
        &command_palette,
        &view_sep2,
        &sidebar,
        &dock,
        &view_sep3,
        &fullscreen,
    ];
    let view_menu = Submenu::with_id_and_items(app, "view", "View", true, &view_items)?;

    // Window menu: minimize, zoom, close window (custom so it uses Cmd+Shift+W
    // and goes through the page's close guard), bring all to front.
    let minimize = Pre::minimize(app, None)?;
    let maximize = Pre::maximize(app, None)?;
    let window_sep = Pre::separator(app)?;
    let close_window = item(
        app,
        "window.close",
        "Close Window",
        Some("CmdOrCtrl+Shift+W"),
    )?;
    let window_sep2 = Pre::separator(app)?;
    let bring_all = Pre::bring_all_to_front(app, None)?;
    let window_items: [&dyn tauri::menu::IsMenuItem<R>; 6] = [
        &minimize,
        &maximize,
        &window_sep,
        &close_window,
        &window_sep2,
        &bring_all,
    ];
    let window_menu = Submenu::with_id_and_items(app, "window", "Window", true, &window_items)?;

    // Help menu: keyboard shortcuts.
    let shortcuts = item(
        app,
        "help.shortcuts",
        "Keyboard Shortcuts",
        Some("CmdOrCtrl+/"),
    )?;
    let help_items: [&dyn tauri::menu::IsMenuItem<R>; 1] = [&shortcuts];
    let help_menu = Submenu::with_id_and_items(app, "help", "Help", true, &help_items)?;

    Menu::with_items(
        app,
        &[&app_menu, &edit_menu, &view_menu, &window_menu, &help_menu],
    )
}

pub fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id: &str = event.id().as_ref();
    if !BRIDGE_COMMANDS.contains(&id) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN) else {
        return;
    };
    // Close Window goes through the native close path so the existing
    // CloseRequested guard (quit confirmation) runs as it does for the red
    // button; the other commands cross the read-only command bridge.
    if id == "window.close" {
        let _ = window.close();
        return;
    }
    let id_json = serde_json::to_string(id).unwrap_or_else(|_| "\"\"".to_string());
    let _ = window.eval(format!(
        "window.dispatchEvent(new CustomEvent('pi-star:command',{{detail:{{id:{id_json}}}}}));"
    ));
}

#[cfg(test)]
mod tests {
    use super::BRIDGE_COMMANDS;

    #[test]
    fn bridge_allow_list_only_carries_known_commands() {
        for id in BRIDGE_COMMANDS {
            assert!(!id.is_empty());
            assert!(id.contains('.'), "command ids are namespaced: {id}");
        }
        assert!(BRIDGE_COMMANDS.contains(&"session.new"));
        assert!(!BRIDGE_COMMANDS.contains(&"app.quit"));
    }
}
