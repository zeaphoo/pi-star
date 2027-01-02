"use strict";

// Pi Star Desktop shell.
//
// A separate, Chromium-based companion to the Tauri shell in app/. It owns the
// same lifecycle contract: locate the bundled pi-star server, spawn it with a
// dedicated stdin pipe, wait for its listening/health events, open one main
// window (plus same-origin popups) and stop the server when the window closes.
// The page bridge keeps the same narrow command surface as the Tauri shell so
// the UI works unchanged in either shell.

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  shell,
} = require("electron");

const i18n = require("./i18n");
const settings = require("./settings");
const capture = require("./capture");
const menuBridge = require("./menu");

const copy = i18n.copy;
const MAIN_SIZE = { width: 1280, height: 840 };
const MIN_MAIN_SIZE = { width: 900, height: 600 };
const SPLASH_SIZE = { width: 520, height: 380 };
const STARTUP_DEADLINE = 20_000;
const MAX_RESTARTS = 5;
const APP_TITLE = "Pi Star Desktop";

let lang = i18n.detectLang();
let mainWindow = null;
let splashWindow = null;
let supervisor = null;
let watchdogTimer = null;
let popupSeq = 0;
let forceQuit = false;
let confirmingQuit = false;
let finishingQuit = false;
let quittingFeedbackShown = false;
let fatalMessage = null;
let port = settings.DEFAULT_PORT;
let consoleOrigins = [`http://127.0.0.1:${port}/`];
let devUrl = null;
// Watchdog rebuilds briefly leave no window; do not treat that as a user quit.
let rebuildingMainWindow = false;

// Keep the shell's data separate from the Tauri shell while using the same
// per-user layout. Set before requesting the single-instance lock so Electron
// also keys that lock on this directory.
const dataRoot = settings.shellDataRoot();
const profileRoot = settings.profileDataRoot();
let dataRootError = null;
try {
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(profileRoot, { recursive: true });
  app.setPath("userData", profileRoot);
} catch (error) {
  dataRootError = error;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function desktopLog(message) {
  settings.desktopLog(dataRoot, message);
}

function openExternal(target) {
  try {
    const parsed = new URL(target);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      void shell.openExternal(target).catch(() => {});
    }
  } catch {
    // Ignore malformed links.
  }
}

function originOf(target) {
  try {
    return new URL(target).origin;
  } catch {
    return null;
  }
}

function isConsoleOrigin(target) {
  const origin = originOf(target);
  if (!origin) return false;
  return consoleOrigins.some((pattern) => originOf(pattern) === origin);
}

function windowOptions({ role, client, capture: captureFlag, width, height, minWidth, minHeight, resizable = true }) {
  return {
    width,
    height,
    minWidth,
    minHeight,
    resizable,
    title: APP_TITLE,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      additionalArguments: [
        `--pi-star-desktop-role=${role}`,
        `--pi-star-desktop-client=${client}`,
        `--pi-star-desktop-capture=${captureFlag ? "1" : "0"}`,
        `--pi-star-desktop-debug=${app.isPackaged ? "0" : "1"}`,
      ],
    },
  };
}

function splashPath() {
  if (app.isPackaged) return path.join(process.resourcesPath, "ui", "index.html");
  return path.resolve(__dirname, "..", "app", "ui", "index.html");
}

function splashStrings() {
  return {
    retry: copy.retry(lang),
    openLog: copy.openLog(lang),
    quit: copy.quit(lang),
    logPrefix: copy.logLabel(lang),
  };
}

function currentStatusView() {
  if (fatalMessage) {
    return {
      status: copy.fatalTitle(lang),
      hint: null,
      detail: fatalMessage,
      failed: true,
      logPath: null,
    };
  }
  if (supervisor) return supervisor.statusView();
  return {
    status: copy.starting(lang),
    hint: null,
    detail: null,
    failed: false,
    logPath: null,
  };
}

function pushSplashStatus() {
  const win = splashWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  const view = currentStatusView();
  const script = `(function(){var strings=${JSON.stringify(splashStrings())};var view=${JSON.stringify(view)};` +
    `window.pistarSetStrings&&window.pistarSetStrings(strings);` +
    `window.pistarSetStatus&&window.pistarSetStatus(view.status,view.hint,view.detail,view.failed,view.logPath);` +
    `})();`;
  void win.webContents.executeJavaScript(script).catch(() => {});
}

function ensureSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    if (!splashWindow.isVisible()) splashWindow.show();
    splashWindow.focus();
    pushSplashStatus();
    return;
  }
  const win = new BrowserWindow(
    windowOptions({
      role: "splash",
      client: "splash",
      capture: false,
      ...SPLASH_SIZE,
      resizable: false,
    }),
  );
  splashWindow = win;
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) {
      win.center();
      win.show();
    }
  });
  win.webContents.on("did-finish-load", () => {
    if (splashWindow === win) pushSplashStatus();
  });
  win.on("closed", () => {
    if (splashWindow === win) splashWindow = null;
  });
  void win.loadFile(splashPath()).catch((error) => {
    desktopLog(`无法加载 splash 页面：${error.message}`);
    fatalMessage = copy.dataDirFailed(lang, error.message);
    pushSplashStatus();
  });
  pushSplashStatus();
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.destroy();
  splashWindow = null;
}

function closeConsoleWindows() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win !== splashWindow && !win.isDestroyed()) win.destroy();
  }
  mainWindow = null;
}

function attachConsoleWindow(win, consoleOrigin, isMain) {
  const sameOrigin = (target) => originOf(target) === consoleOrigin;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) {
      popupSeq += 1;
      const options = windowOptions({
        role: "popup",
        client: `pi-star-window-${popupSeq}`,
        capture: false,
        width: 1200,
        height: 800,
      });
      return {
        action: "allow",
        overrideBrowserWindowOptions: { ...options, show: true },
      };
    }
    openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", (child) => {
    attachConsoleWindow(child, consoleOrigin, false);
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!sameOrigin(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  if (!isMain) {
    win.webContents.on("page-title-updated", (_event, title) => {
      if (title && !win.isDestroyed()) win.setTitle(title);
    });
  }
}

let displayWarningShown = false;

function warnDisplayFailure() {
  if (process.platform !== "linux" || displayWarningShown) return;
  displayWarningShown = true;
  void dialog
    .showMessageBox({
      type: "warning",
      title: copy.displayDriverTitle(lang),
      message: copy.displayDriverMessageElectron(lang),
      buttons: ["OK"],
      noLink: true,
    })
    .catch(() => {});
}

function openMain(target) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const consoleOrigin = originOf(target);
  if (!consoleOrigin) {
    supervisor.fail("LoadTimeout", copy.invalidConsoleUrl(lang, target));
    return;
  }
  displayWarningShown = false;
  const win = new BrowserWindow({
    ...windowOptions({
      role: "main",
      client: "main",
      capture: true,
      ...MAIN_SIZE,
      minWidth: MIN_MAIN_SIZE.width,
      minHeight: MIN_MAIN_SIZE.height,
    }),
  });
  mainWindow = win;
  win.once("ready-to-show", () => {
    if (mainWindow === win && !win.isDestroyed()) win.center();
  });
  attachConsoleWindow(win, consoleOrigin, true);
  win.webContents.on("did-finish-load", () => {
    if (mainWindow !== win || win.isDestroyed()) return;
    supervisor.markMainReady();
    win.show();
    win.focus();
    closeSplash();
  });
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    supervisor.fail("LoadTimeout", copy.mainWindowFailed(lang, errorDescription));
    warnDisplayFailure();
  });
  win.on("close", (event) => {
    if (forceQuit) return;
    if (supervisor && supervisor.running()) {
      event.preventDefault();
      void requestQuit();
    }
  });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  const remaining = supervisor.startupRemaining();
  const timer = setTimeout(() => {
    if (mainWindow !== win || win.isDestroyed() || forceQuit) return;
    if (!supervisor.mainReady()) {
      supervisor.fail(
        "LoadTimeout",
        copy.mainWindowTimeout(lang, Math.max(1, Math.ceil(remaining / 1000)), supervisor.logPath),
      );
      warnDisplayFailure();
    }
  }, Math.max(1, remaining));
  timer.unref();
  win.loadURL(target).catch((error) => {
    if (mainWindow !== win || win.isDestroyed()) return;
    supervisor.fail("LoadTimeout", copy.mainWindowFailed(lang, error.message));
    warnDisplayFailure();
  });
}

class Supervisor {
  constructor() {
    this.lang = lang;
    this.port = port;
    this.dataRoot = dataRoot;
    this.password = process.env.PI_WEB_PASSWORD || null;
    this.logPath = path.join(dataRoot, settings.LOG_FILE);
    this.binResult = settings.locatePiStar({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      exeDir: path.dirname(process.execPath),
      appDir: __dirname,
      platform: process.platform,
      env: process.env,
    });
    this.state = "starting";
    this.status = copy.starting(lang);
    this.detail = null;
    this.failure = null;
    this.child = null;
    this.childStdin = null;
    this.logFd = null;
    this.reader = null;
    this.addr = null;
    this.assetsFiles = null;
    this.generation = 0;
    this.restarts = 0;
    this.startedAt = Date.now();
    this.mainReadyState = false;
    this.quitting = false;
    this.restartTimer = null;
  }

  statusView() {
    const failure = this.failure ? i18n.failureCopy(this.lang, this.failure) : null;
    return {
      status: this.status,
      hint: failure ? failure.hint : null,
      detail: this.detail,
      failed: this.state === "failed",
      logPath: this.failure ? this.logPath : null,
    };
  }

  running() {
    return this.state === "running";
  }

  markMainReady() {
    this.mainReadyState = true;
  }

  mainReady() {
    return this.mainReadyState;
  }

  startupRemaining() {
    return Math.max(0, STARTUP_DEADLINE - (Date.now() - this.startedAt));
  }

  closeLogFd() {
    if (this.logFd !== null) {
      try {
        fs.closeSync(this.logFd);
      } catch {
        // Already closed.
      }
      this.logFd = null;
    }
  }

  applyStatusToSplash() {
    pushSplashStatus();
  }

  openConsole() {
    if (devUrl) {
      openMain(devUrl);
      return;
    }
    if (this.state === "running" && this.addr) {
      openMain(`http://${this.addr}/`);
      return;
    }
    ensureSplash();
    this.applyStatusToSplash();
  }

  async start() {
    if (this.quitting) return;
    this.clearRestartTimer();
    this.mainReadyState = false;
    this.quitting = false;
    if (devUrl) {
      this.state = "running";
      this.status = copy.runningDev(this.lang);
      this.detail = null;
      this.failure = null;
      this.addr = devUrl;
      this.applyStatusToSplash();
      openMain(devUrl);
      return;
    }
    ensureSplash();
    closeConsoleWindows();

    if (!this.binResult.path) {
      this.fail(
        "MissingBinary",
        copy.binaryNotFound(this.lang, this.binResult.tried.join("\n  - ")),
      );
      return;
    }

    settings.rotateLog(this.logPath);
    try {
      this.logFd = fs.openSync(this.logPath, "a");
    } catch (error) {
      this.fail("SpawnFailed", copy.createLogFailed(this.lang, error.message));
      return;
    }

    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const args = [
      "--hostname",
      "127.0.0.1",
      "--port",
      String(this.port),
      "--exit-on-stdin-eof",
    ];
    let child;
    try {
      child = spawn(this.binResult.path, args, {
        stdio: ["pipe", "pipe", this.logFd],
        detached: process.platform !== "win32",
        windowsHide: true,
        env,
      });
      await new Promise((resolve, reject) => {
        let settled = false;
        child.once("spawn", () => {
          settled = true;
          resolve();
        });
        child.once("error", (error) => {
          if (!settled) reject(error);
        });
      });
    } catch (error) {
      this.closeLogFd();
      const kind = error && error.code === "ENOENT"
        ? "MissingBinary"
        : error && error.code === "EACCES"
          ? "NotExecutable"
          : "SpawnFailed";
      this.fail(kind, copy.spawnFailed(this.lang, this.binResult.path, error.message || String(error)));
      return;
    }

    this.generation += 1;
    const generation = this.generation;
    this.child = child;
    this.childStdin = child.stdin;
    this.state = "starting";
    this.status = copy.starting(this.lang);
    this.detail = null;
    this.failure = null;
    this.addr = null;
    this.assetsFiles = null;
    this.startedAt = Date.now();

    if (child.stdin) child.stdin.on("error", () => {});
    if (child.stdout) {
      this.reader = readline.createInterface({ input: child.stdout });
      this.reader.on("line", (line) => {
        if (this.logFd !== null) {
          try {
            fs.writeSync(this.logFd, `${line}\n`);
          } catch {
            // Logging must not break supervision.
          }
        }
        this.handleEvent(generation, line);
      });
    }
    child.once("exit", (code, signal) => {
      this.onChildExit(generation, code, signal);
    });
    this.applyStatusToSplash();
    if (child.exitCode !== null || child.signalCode !== null) {
      this.onChildExit(generation, child.exitCode, child.signalCode);
      return;
    }
    void this.monitor(generation);
  }

  clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  handleEvent(generation, line) {
    if (generation !== this.generation) return;
    const prefix = "pi-star: ";
    if (!line.startsWith(prefix)) return;
    const parts = line.slice(prefix.length).trim().split(/\s+/);
    const event = parts.shift();
    const fields = {};
    for (const token of parts) {
      const separator = token.indexOf("=");
      if (separator > 0) fields[token.slice(0, separator)] = token.slice(separator + 1);
    }
    if (event === "assets") {
      this.assetsFiles = Number(fields.files) || 0;
    } else if (event === "listening") {
      if (fields.addr) this.addr = fields.addr;
    } else if (event === "bind-failed") {
      const addr = fields.addr || "?";
      const kind = fields.kind || "other";
      const failureKind = kind === "permission-denied" ? "PortForbidden" : "PortConflict";
      this.fail(failureKind, copy.bindFailed(this.lang, addr, kind));
    }
  }

  async monitor(generation) {
    while (generation === this.generation && !this.quitting && this.state !== "failed") {
      await sleep(300);
      if (generation !== this.generation || this.quitting || this.state === "failed") return;
      if (!this.child) return;
      if (this.state === "running") continue;
      const elapsed = Date.now() - this.startedAt;
      if (this.addr) {
        const health = await settings.checkHealth(this.addr, this.password, this.lang);
        if (generation !== this.generation || this.quitting || this.state === "failed") return;
        if (health.kind === "ready") {
          if (this.state !== "running") this.onRunning(generation, this.addr, health.files);
        } else if (health.kind === "foreign") {
          this.fail("ForeignServer", health.detail);
          return;
        } else if (elapsed > STARTUP_DEADLINE) {
          this.fail(
            "Timeout",
            copy.timeoutDetail(
              this.lang,
              copy.waitingHealth(this.lang),
              Math.round(STARTUP_DEADLINE / 1000),
              this.logPath,
            ),
          );
          return;
        }
      } else if (elapsed > STARTUP_DEADLINE) {
        this.fail(
          "Timeout",
          copy.timeoutDetail(
            this.lang,
            copy.waitingListening(this.lang),
            Math.round(STARTUP_DEADLINE / 1000),
            this.logPath,
          ),
        );
        return;
      }
    }
  }

  onRunning(generation, addr, files) {
    if (generation !== this.generation || this.quitting) return;
    if (files === 0) {
      this.fail("UiMissing", copy.uiEmpty(this.lang, addr, this.logPath));
      return;
    }
    this.state = "running";
    this.status = copy.runningAt(this.lang, addr);
    this.detail = null;
    this.failure = null;
    this.addr = addr;
    this.assetsFiles = files;
    this.applyStatusToSplash();
    openMain(`http://${addr}/`);
  }

  fail(kind, detail) {
    if (this.quitting || this.state === "failed") return;
    this.state = "failed";
    this.failure = kind;
    this.status = i18n.failureCopy(this.lang, kind).title;
    this.detail = settings.withLogTail(this.logPath, this.lang, detail);
    this.addr = null;
    const generation = this.generation;
    ensureSplash();
    closeConsoleWindows();
    void this.killChild(generation);
    this.applyStatusToSplash();
  }

  exitDetail(code, signal) {
    if (code !== null && code !== undefined) return copy.exitedWith(this.lang, `exit status: ${code}`);
    if (signal) return copy.exitedWith(this.lang, `signal: ${signal}`);
    return copy.exited(this.lang);
  }

  onChildExit(generation, code, signal) {
    if (this.quitting || generation !== this.generation) return;
    const exitDetail = this.exitDetail(code, signal);
    this.child = null;
    this.childStdin = null;
    if (this.reader) {
      this.reader.close();
      this.reader = null;
    }
    this.addr = null;
    this.closeLogFd();
    if (this.failure) return;

    if (this.restarts < MAX_RESTARTS) {
      this.restarts += 1;
      const delaySeconds = Math.min(1 << Math.min(this.restarts - 1, 5), 32);
      this.state = "starting";
      this.status = copy.restartingIn(this.lang, delaySeconds);
      this.detail = exitDetail;
      ensureSplash();
      closeConsoleWindows();
      this.applyStatusToSplash();
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (!this.quitting && this.generation === generation) void this.start();
      }, delaySeconds * 1000);
      this.restartTimer.unref();
      return;
    }

    this.fail("Crash", exitDetail);
  }

  async killChild(expectedGeneration) {
    if (expectedGeneration !== undefined && expectedGeneration !== this.generation) return;
    this.generation += 1;
    this.addr = null;
    this.childStdin = null;
    const child = this.child;
    this.child = null;
    if (this.reader) {
      this.reader.close();
      this.reader = null;
    }
    if (!child) {
      this.closeLogFd();
      return;
    }
    const pid = child.pid;
    const killWindowsTree = () => {
      if (process.platform !== "win32" || !pid) return;
      try {
        spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
          timeout: 5000,
        });
      } catch {
        // Fall back to child.kill() below if taskkill is unavailable.
      }
    };
    const signalGroup = (signal) => {
      try {
        if (process.platform === "win32") {
          killWindowsTree();
          child.kill(signal === "SIGKILL" ? "SIGKILL" : "SIGTERM");
        } else if (pid) {
          process.kill(-pid, signal);
        } else {
          child.kill(signal === "SIGKILL" ? "SIGKILL" : "SIGTERM");
        }
      } catch {
        // The process may have exited between checks.
      }
    };
    signalGroup("SIGTERM");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      await sleep(50);
    }
    if (child.exitCode === null && child.signalCode === null) {
      signalGroup("SIGKILL");
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    this.closeLogFd();
  }

  async restart() {
    this.clearRestartTimer();
    await this.killChild();
    this.restarts = 0;
    this.failure = null;
    this.state = "starting";
    this.status = copy.starting(this.lang);
    this.detail = null;
    await this.start();
  }

  async shutdown() {
    this.quitting = true;
    this.clearRestartTimer();
    await this.killChild();
  }
}

function openLogFile() {
  const logPath = supervisor ? supervisor.logPath : path.join(dataRoot, settings.LOG_FILE);
  try {
    if (!fs.existsSync(logPath)) fs.writeFileSync(logPath, "");
  } catch (error) {
    throw new Error(copy.createLogFailed(lang, error.message));
  }
  return shell.openPath(logPath).then((error) => {
    if (error) throw new Error(copy.openPathFailed(lang, logPath, error));
  });
}

async function desktopAction(action) {
  if (action === "retry") {
    if (supervisor) await supervisor.restart();
    return;
  }
  if (action === "quit") {
    await finishQuit();
    return;
  }
  if (action === "open-log") {
    await openLogFile();
    return;
  }
  throw new Error(copy.unknownAction(lang, action));
}

async function captureMainWindow(request) {
  if (!mainWindow || mainWindow.isDestroyed()) throw new capture.CaptureError("window-unavailable");
  if (!mainWindow.isVisible() || mainWindow.isMinimized()) throw new capture.CaptureError("window-unavailable");
  capture.validateRequest(request);
  const image = await mainWindow.webContents.capturePage();
  if (!image || image.isEmpty()) throw new capture.CaptureError("capture-failed");
  const size = image.getSize();
  const region = capture.cropGeometry(size.width, size.height, request);
  const cropped = image.crop(region);
  if (!cropped || cropped.isEmpty()) throw new capture.CaptureError("capture-failed");
  const png = cropped.toPNG();
  capture.checkPngSize(png.length);
  let clipboardCopied = false;
  try {
    clipboard.writeImage(cropped);
    clipboardCopied = true;
  } catch {
    clipboardCopied = false;
  }
  return {
    pngBase64: png.toString("base64"),
    width: region.width,
    height: region.height,
    clipboardCopied,
  };
}

function registerIpc() {
  ipcMain.handle("pi-star:invoke", async (event, payload) => {
    const command = payload && payload.command;
    const args = (payload && payload.args) || {};
    const sender = event.sender;
    const fromSplash = splashWindow && !splashWindow.isDestroyed() && sender === splashWindow.webContents;
    if (fromSplash) {
      if (command !== "desktop_action") {
        throw new Error(copy.unknownAction(lang, String(command || "")));
      }
      return desktopAction(args.action);
    }
    const senderUrl = (event.senderFrame && event.senderFrame.url) || sender.getURL();
    if (!isConsoleOrigin(senderUrl)) {
      throw new Error("forbidden");
    }
    if (command === "read_clipboard_image") {
      const image = clipboard.readImage();
      if (!image || image.isEmpty()) return null;
      return {
        data: image.toPNG().toString("base64"),
        mimeType: "image/png",
      };
    }
    if (command === "ime_cursor_area") {
      // Chromium/Electron keeps the IME candidate window on the caret itself.
      return undefined;
    }
    if (command === "preview_capture") {
      const isMain = mainWindow && !mainWindow.isDestroyed() && sender === mainWindow.webContents;
      if (!isMain) throw new Error("invalid-request");
      try {
        return await captureMainWindow(args.request);
      } catch (error) {
        if (error instanceof capture.CaptureError) throw new Error(error.code);
        desktopLog(`预览截图失败：${error && error.message ? error.message : String(error)}`);
        throw new Error("capture-failed");
      }
    }
    throw new Error(copy.unknownAction(lang, String(command || "")));
  });
}

function startWatchdog(serverPort) {
  const CLIENT = "main";
  const WATCH_STARTUP_GRACE = 20_000;
  const RELOAD_GRACE = 20_000;
  const COOLDOWN = 120_000;
  const STALE = 8000;
  const MAX_RELOADS = 3;
  let watchedSince = null;
  let lastReload = null;
  let reloads = 0;
  let checking = false;

  watchdogTimer = setInterval(async () => {
    if (checking) return;
    const win = mainWindow;
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized() || !win.isFocused()) {
      watchedSince = null;
      return;
    }
    const now = Date.now();
    if (watchedSince === null) watchedSince = now;
    if (now - watchedSince < WATCH_STARTUP_GRACE) return;
    if (lastReload !== null && now - lastReload < (reloads >= MAX_RELOADS ? COOLDOWN : RELOAD_GRACE)) return;

    checking = true;
    const age = await settings.getAliveAge(serverPort, CLIENT);
    checking = false;
    if (age !== null && age <= STALE) {
      if (reloads > 0) desktopLog(`渲染器心跳恢复（age=${age}ms），看门狗计数清零`);
      reloads = 0;
      return;
    }
    reloads += 1;
    lastReload = Date.now();
    watchedSince = null;
    const detail = age === null ? "从未收到心跳" : `${age}ms 未收到心跳`;
    desktopLog(`渲染器无响应：${detail}，重建主窗口（连续第 ${reloads} 次）`);
    rebuildingMainWindow = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    mainWindow = null;
    setTimeout(() => {
      rebuildingMainWindow = false;
      if (supervisor && supervisor.running() && !forceQuit) supervisor.openConsole();
    }, 800).unref();
  }, 2000);
  if (typeof watchdogTimer.unref === "function") watchdogTimer.unref();
}

function quittingOverlayScript() {
  const labels = {
    en: copy.quitting("en"),
    zhCn: copy.quitting("zh-CN"),
    zhTw: copy.quitting("zh-TW"),
  };
  return `(function(){var id="pi-star-quitting-overlay";if(document.getElementById(id))return;` +
    `var labels=${JSON.stringify(labels)};` +
    `var raw="";try{raw=localStorage.getItem("pi-locale")||"";}catch(e){}` +
    `if(!raw){try{raw=navigator.language||"";}catch(e){}}` +
    `var lc=String(raw).toLowerCase();` +
    `var text=lc.indexOf("zh-tw")===0||lc.indexOf("zh-hk")===0||lc.indexOf("zh-hant")===0?labels.zhTw:lc.indexOf("zh")===0?labels.zhCn:labels.en;` +
    `var styleId=id+"-style";if(!document.getElementById(styleId)){var style=document.createElement("style");style.id=styleId;style.textContent="@keyframes pi-star-quitting-spin{to{transform:rotate(360deg)}}";(document.head||document.documentElement).appendChild(style);}` +
    `var el=document.createElement("div");el.id=id;el.setAttribute("role","status");el.setAttribute("aria-live","polite");` +
    `el.style.cssText="position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.32);backdrop-filter:blur(2px);cursor:progress;user-select:none;";` +
    `var box=document.createElement("div");box.style.cssText="display:flex;align-items:center;gap:10px;padding:12px 18px;border-radius:10px;background:var(--bg-panel,#1f1f1f);color:var(--text,#eee);border:1px solid var(--border,rgba(255,255,255,0.2));box-shadow:0 8px 28px rgba(0,0,0,0.28);font:600 14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;";` +
    `var spinner=document.createElement("span");spinner.style.cssText="width:16px;height:16px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:pi-star-quitting-spin .8s linear infinite;";` +
    `var label=document.createElement("span");label.textContent=text;box.appendChild(spinner);box.appendChild(label);el.appendChild(box);` +
    `(document.body||document.documentElement).appendChild(el);})();`;
}

function clearQuittingOverlayScript() {
  return `(function(){var el=document.getElementById("pi-star-quitting-overlay");if(el)el.remove();})();`;
}

function showQuittingFeedback() {
  if (quittingFeedbackShown) return;
  quittingFeedbackShown = true;
  const script = quittingOverlayScript();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) continue;
    void win.webContents.executeJavaScript(script).catch(() => {});
  }
}

function clearQuittingFeedback() {
  if (!quittingFeedbackShown) return;
  quittingFeedbackShown = false;
  const script = clearQuittingOverlayScript();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) continue;
    void win.webContents.executeJavaScript(script).catch(() => {});
  }
}

async function finishQuit() {
  if (finishingQuit) return;
  finishingQuit = true;
  forceQuit = true;
  showQuittingFeedback();
  if (watchdogTimer) clearInterval(watchdogTimer);
  watchdogTimer = null;
  if (supervisor) await supervisor.shutdown();
  app.quit();
}

async function requestQuit() {
  if (finishingQuit) return;
  if (confirmingQuit) {
    showQuittingFeedback();
    return;
  }
  if (!supervisor || !supervisor.running()) {
    await finishQuit();
    return;
  }
  confirmingQuit = true;
  showQuittingFeedback();
  const running = await settings.getRunningState(port);
  if (!running.sessions.length) {
    confirmingQuit = false;
    await finishQuit();
    return;
  }
  const dialogLang = running.lang || supervisor.lang;
  const options = {
    type: "warning",
    title: copy.quitTitle(dialogLang),
    message: copy.quitMessage(dialogLang, running.sessions.length),
    buttons: [copy.quit(dialogLang), copy.cancel(dialogLang)],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  let result;
  try {
    result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
  } catch {
    confirmingQuit = false;
    clearQuittingFeedback();
    return;
  }
  confirmingQuit = false;
  if (result.response === 0) {
    await finishQuit();
  } else {
    clearQuittingFeedback();
  }
}

function dispatchMenuCommand(id) {
  menuBridge.dispatchMenuCommand(id, {
    dispatch: (commandId) => {
      const win = mainWindow;
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      const script = `window.dispatchEvent(new CustomEvent('pi-star:command',{detail:{id:${JSON.stringify(commandId)}}}));`;
      void win.webContents.executeJavaScript(script).catch(() => {});
    },
    closeWindow: () => {
      const win = mainWindow;
      if (win && !win.isDestroyed()) win.close();
    },
  });
}

function installApplicationMenu() {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const template = menuBridge.buildMenuTemplate({
    dispatch: dispatchMenuCommand,
    closeWindow: () => {
      const win = mainWindow;
      if (win && !win.isDestroyed()) win.close();
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function focusExistingWindow() {
  const win = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow
    : splashWindow && !splashWindow.isDestroyed()
      ? splashWindow
      : null;
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function bootstrap() {
  app.on("second-instance", () => focusExistingWindow());
  app.on("window-all-closed", () => {
    if (rebuildingMainWindow) return;
    app.quit();
  });
  app.on("before-quit", (event) => {
    if (!forceQuit) {
      event.preventDefault();
      void requestQuit();
    }
  });

  process.on("SIGTERM", () => void finishQuit());
  process.on("SIGINT", () => void finishQuit());

  registerIpc();

  await app.whenReady();
  installApplicationMenu();

  if (dataRootError) {
    fatalMessage = copy.createDataDirFailed(lang, dataRoot, dataRootError.message || String(dataRootError));
    ensureSplash();
    return;
  }

  const loaded = settings.loadPrefs(dataRoot);
  if (loaded.state !== "Ok") {
    try {
      settings.savePrefs(dataRoot, settings.effectivePort(loaded.prefs));
    } catch (error) {
      desktopLog(`写入桌面偏好失败：${error.message}`);
    }
  }
  port = settings.effectivePort(loaded.prefs);
  devUrl = !app.isPackaged && process.env.PI_STAR_DESKTOP_URL
    ? process.env.PI_STAR_DESKTOP_URL.trim() || null
    : null;
  consoleOrigins = settings.consoleOriginPatterns(port, devUrl);

  supervisor = new Supervisor();
  app.on("activate", () => {
    if (!mainWindow && !splashWindow && supervisor && supervisor.running()) {
      supervisor.openConsole();
    }
  });
  if (!devUrl) startWatchdog(port);
  await supervisor.start();
}

if (app.requestSingleInstanceLock()) {
  void bootstrap();
} else {
  app.quit();
}
