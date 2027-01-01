"use strict";

// macOS application menu, mirroring app/src/menu.rs. Native menu items own
// their accelerators and dispatch only allow-listed command ids to the page's
// shortcut dispatcher.

const BRIDGE_COMMANDS = Object.freeze([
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
]);

function buildMenuTemplate({ dispatch, closeWindow }) {
  const send = (id) => () => dispatch(id);
  const separator = { type: "separator" };
  return [
    {
      label: "Pi Star Desktop",
      submenu: [
        { role: "about" },
        separator,
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: send("settings.open") },
        separator,
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        separator,
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        separator,
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Chat", accelerator: "CmdOrCtrl+1", click: send("view.chat") },
        { label: "Trace", accelerator: "CmdOrCtrl+2", click: send("view.trace") },
        { label: "Code", accelerator: "CmdOrCtrl+3", click: send("view.code") },
        { label: "Diff", accelerator: "CmdOrCtrl+4", click: send("view.git") },
        { label: "Terminal", accelerator: "CmdOrCtrl+5", click: send("view.terminal") },
        { label: "Preview", accelerator: "CmdOrCtrl+6", click: send("view.preview") },
        separator,
        { label: "New Session", accelerator: "CmdOrCtrl+N", click: send("session.new") },
        { label: "Open Project…", accelerator: "CmdOrCtrl+O", click: send("project.open") },
        separator,
        { label: "Command Palette…", accelerator: "CmdOrCtrl+Shift+P", click: send("command.palette") },
        separator,
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: send("sidebar.toggle") },
        { label: "Toggle Right Dock", accelerator: "CmdOrCtrl+Shift+B", click: send("dock.toggle") },
        separator,
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        separator,
        {
          label: "Close Window",
          accelerator: "CmdOrCtrl+Shift+W",
          click: () => closeWindow(),
        },
        separator,
        { role: "front" },
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "Keyboard Shortcuts", accelerator: "CmdOrCtrl+/", click: send("help.shortcuts") },
      ],
    },
  ];
}

function dispatchMenuCommand(id, { dispatch, closeWindow }) {
  if (!BRIDGE_COMMANDS.includes(id)) return false;
  if (id === "window.close") {
    closeWindow();
    return true;
  }
  dispatch(id);
  return true;
}

module.exports = {
  BRIDGE_COMMANDS,
  buildMenuTemplate,
  dispatchMenuCommand,
};
