"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { parse: parseToml } = require("smol-toml");

const APP_ID = "net.quadhub.pi-star-desktop";
const SHELL_APP_ID = "net.quadhub.pi-star";
const DEFAULT_PORT = 30151;
const PREFS_FILE = "desktop.toml";
const LOG_FILE = "pi-star.log";
const DESKTOP_LOG_FILE = "desktop.log";
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;

function dataRootFor(appId, {
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
} = {}) {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  if (platform === "win32") {
    const base = env.APPDATA || join(home, "AppData", "Roaming");
    return join(base, appId);
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", appId);
  }
  const base = env.XDG_DATA_HOME || join(home, ".local", "share");
  return join(base, appId);
}

/** desktop.toml and logs are shared with the Tauri shell (`net.quadhub.pi-star`). */
function shellDataRoot(options) {
  return dataRootFor(SHELL_APP_ID, options);
}

/** Chromium keeps its own profile; WebKitGTK and Chromium stores are not interchangeable. */
function profileDataRoot(options) {
  return dataRootFor(APP_ID, options);
}

function parsePrefs(text) {
  let parsed;
  try {
    parsed = parseToml(String(text));
  } catch {
    return { state: "Unreadable", prefs: { port: null } };
  }
  if (!parsed || typeof parsed !== "object" || !Object.prototype.hasOwnProperty.call(parsed, "port")) {
    return { state: "Partial", prefs: { port: null } };
  }
  const port = parsed.port;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return { state: "Unreadable", prefs: { port: null } };
  }
  return { state: "Ok", prefs: { port } };
}

function effectivePort(prefs) {
  const port = Number(prefs && prefs.port);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_PORT;
}

function loadPrefs(dataRoot) {
  const file = path.join(dataRoot, PREFS_FILE);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { state: "Missing", prefs: { port: null } };
  }
  return parsePrefs(text);
}

function savePrefs(dataRoot, port) {
  const file = path.join(dataRoot, PREFS_FILE);
  const temp = `${file}.tmp`;
  const content = [
    "# 由 Pi Star 桌面壳维护；手工修改端口后需重启应用生效。",
    "# 修改 port 会改变 webview 的 origin，主题/侧边栏/登录状态会重置。",
    "schema = 2",
    `port = ${effectivePort({ port })}`,
    "",
  ].join("\n");
  fs.writeFileSync(temp, content, "utf8");
  fs.renameSync(temp, file);
}

function desktopLog(dataRoot, message) {
  try {
    const file = path.join(dataRoot, DESKTOP_LOG_FILE);
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, "utf8");
  } catch {
    // Diagnostics are best effort.
  }
}

function rotateLog(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size <= LOG_ROTATE_BYTES) return;
    fs.renameSync(file, path.join(path.dirname(file), `${path.basename(file)}.1`));
  } catch {
    // Missing file or an unwritable directory: the spawn path reports the error.
  }
}

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function logTail(file, lines = 20) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
  const selected = stripAnsi(text.split(/\r?\n/).slice(-lines - 1).join("\n")).trim();
  return selected.length > 2000 ? selected.slice(selected.length - 2000) : selected;
}

function withLogTail(file, lang, text) {
  const { copy } = require("./i18n");
  const tail = logTail(file, 20);
  if (!tail) return text;
  return `${text}\n\n${copy.logEnd(lang)}\n${tail}`;
}

function executableNames(platform = process.platform) {
  return platform === "win32" ? ["pi-star.exe", "pi-star"] : ["pi-star", "pi-star.exe"];
}

function findIn(dir, names, tried, seen) {
  for (const name of names) {
    const candidate = path.join(dir, name);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      if (fs.statSync(candidate).isFile()) {
        return fs.realpathSync(candidate);
      }
    } catch {
      // Keep trying the remaining locations.
    }
    tried.push(candidate);
  }
  return null;
}

function locatePiStar({
  isPackaged,
  resourcesPath,
  exeDir,
  appDir,
  platform = process.platform,
  env = process.env,
  pathDirs = String(env.PATH || "").split(path.delimiter).filter(Boolean),
} = {}) {
  const names = executableNames(platform);
  const tried = [];
  const seen = new Set();
  const override = env.PI_STAR_ELECTRON_SERVER || env.PI_STAR_DESKTOP_SERVER;
  if (override) {
    const resolved = path.resolve(override);
    const found = findIn(path.dirname(resolved), [path.basename(resolved)], tried, seen);
    if (found) return { path: found, tried };
  }
  if (exeDir) {
    const found = findIn(exeDir, names, tried, seen);
    if (found) return { path: found, tried };
  }
  if (resourcesPath) {
    const found = findIn(resourcesPath, names, tried, seen);
    if (found) return { path: found, tried };
  }
  if (!isPackaged) {
    const repo = appDir ? path.resolve(appDir, "..") : process.cwd();
    const targetDir = fs.existsSync(path.join(repo, "target"))
      ? fs.realpathSync(path.join(repo, "target"))
      : path.join(repo, "target");
    for (const profile of ["debug", "release"]) {
      const found = findIn(path.join(targetDir, profile), names, tried, seen);
      if (found) return { path: found, tried };
    }
    for (const dir of pathDirs) {
      const found = findIn(dir, names, tried, seen);
      if (found) return { path: found, tried };
    }
  }
  return { path: null, tried };
}

function consoleOriginPatterns(port, devUrl) {
  const origins = [`http://127.0.0.1:${port}/`];
  if (devUrl && devUrl.trim()) {
    const origin = `${devUrl.trim().replace(/\/+$/, "")}/`;
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

function httpRequest({ host = "127.0.0.1", port, path: requestPath, method = "GET", password, timeoutMs = 600 }) {
  return new Promise((resolve) => {
    const headers = {};
    if (password) {
      headers.Authorization = `Basic ${Buffer.from(`pi:${password}`, "utf8").toString("base64")}`;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = http.request(
      { host, port, path: requestPath, method, headers, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 1024 * 1024) req.destroy();
        });
        res.on("end", () => finish({ statusCode: res.statusCode, body }));
        res.on("error", () => finish({ error: "unreachable" }));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish({ error: "unreachable" });
    });
    req.on("error", () => finish({ error: "unreachable" }));
    req.end();
  });
}

function parseListenAddr(addr) {
  const value = String(addr || "");
  const separator = value.lastIndexOf(":");
  if (separator <= 0) return null;
  const host = value.slice(0, separator).replace(/^\[|\]$/g, "");
  const port = Number(value.slice(separator + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port };
}

async function checkHealth(addr, password, lang = "en") {
  const { copy } = require("./i18n");
  const parsed = parseListenAddr(addr);
  if (!parsed) {
    return { kind: "foreign", detail: copy.invalidListenAddr(lang, addr) };
  }
  const response = await httpRequest({
    host: parsed.host,
    port: parsed.port,
    path: "/api/health",
    password,
    timeoutMs: 600,
  });
  if (response.error) return { kind: "unreachable" };
  const statusLine = `HTTP/1.1 ${response.statusCode}`;
  if (response.statusCode !== 200) {
    return { kind: "foreign", detail: copy.healthNot200(lang, statusLine) };
  }
  if (!String(response.body).includes('"name":"pi-star"')) {
    return { kind: "foreign", detail: copy.healthForeign(lang) };
  }
  const match = String(response.body).match(/"files"\s*:\s*(\d+)/);
  return { kind: "ready", files: match ? Number(match[1]) : 0 };
}

async function getRunningState(port) {
  const response = await httpRequest({
    host: "127.0.0.1",
    port,
    path: "/api/desktop/running",
    timeoutMs: 1200,
  });
  if (response.error || !response.body) return { sessions: [], lang: "en" };
  let value;
  try {
    value = JSON.parse(response.body);
  } catch {
    return { sessions: [], lang: "en" };
  }
  const sessions = Array.isArray(value && value.sessions)
    ? value.sessions.filter((item) => typeof item === "string")
    : [];
  const { parseLang } = require("./i18n");
  return { sessions, lang: parseLang(value && value.lang) };
}

async function getAliveAge(port, client = "main") {
  const response = await httpRequest({
    host: "127.0.0.1",
    port,
    path: `/api/desktop/alive?client=${encodeURIComponent(client)}`,
    timeoutMs: 1200,
  });
  if (response.error || !response.body) return null;
  try {
    const value = JSON.parse(response.body);
    return typeof value.ageMs === "number" && Number.isFinite(value.ageMs) ? value.ageMs : null;
  } catch {
    return null;
  }
}

module.exports = {
  APP_ID,
  DEFAULT_PORT,
  LOG_FILE,
  PREFS_FILE,
  checkHealth,
  consoleOriginPatterns,
  desktopDataRoot: shellDataRoot,
  desktopLog,
  effectivePort,
  getAliveAge,
  getRunningState,
  loadPrefs,
  locatePiStar,
  logTail,
  parsePrefs,
  rotateLog,
  profileDataRoot,
  savePrefs,
  shellDataRoot,
  withLogTail,
};
