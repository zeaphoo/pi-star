"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function argValue(prefix) {
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : "";
}

const role = argValue("--pi-star-desktop-role=") || "splash";
const client = argValue("--pi-star-desktop-client=") || role;
const capture = argValue("--pi-star-desktop-capture=") === "1";
const debug = argValue("--pi-star-desktop-debug=") === "1";

// The page already knows how to talk to the desktop shell through this narrow
// command bridge; Electron implements the same commands in main.js.
contextBridge.exposeInMainWorld("__TAURI__", {
  core: {
    invoke: (command, args) => ipcRenderer.invoke("pi-star:invoke", { command, args }),
  },
});

if (role !== "splash") {
  const platform = process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform;
  const marker = Object.freeze({
    version: 1,
    desktop: true,
    platform,
    shell: "electron",
    capture,
    debug,
  });
  contextBridge.exposeInMainWorld("__PI_STAR__", marker);

  // The shell's renderer watchdog polls this heartbeat; it stops when the page
  // main thread is blocked, so a stuck renderer can be rebuilt.
  const pageLanguage = () => {
    try {
      const stored = window.localStorage.getItem("pi-locale");
      if (stored) return stored;
    } catch {
      // localStorage may be unavailable on an error page.
    }
    return navigator.language || "";
  };
  const beat = () => {
    try {
      fetch(`/api/desktop/alive?client=${encodeURIComponent(client)}&lang=${encodeURIComponent(pageLanguage())}`, {
        method: "POST",
        cache: "no-store",
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Keep the page's own errors from surfacing in the shell.
    }
  };
  beat();
  setInterval(beat, 1000);
}
