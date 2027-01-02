import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const settings = require("../settings.js");
const i18n = require("../i18n.js");
const capture = require("../capture.js");
const menuBridge = require("../menu.js");

test("electron shell maps system locales to the three UI languages", () => {
  assert.equal(i18n.parseLang("zh-CN"), "zh-CN");
  assert.equal(i18n.parseLang("zh-Hans-CN"), "zh-CN");
  assert.equal(i18n.parseLang("zh-TW"), "zh-TW");
  assert.equal(i18n.parseLang("zh-Hant-TW"), "zh-TW");
  assert.equal(i18n.parseLang("zh-HK"), "zh-TW");
  assert.equal(i18n.parseLang("en-US"), "en");
  assert.equal(i18n.parseLang("de"), "en");
  assert.equal(i18n.parseLang(null), "en");
});

test("quit and failure copy stay complete in every language", () => {
  for (const lang of ["en", "zh-CN", "zh-TW"]) {
    assert.ok(i18n.copy.starting(lang));
    assert.ok(i18n.copy.fatalTitle(lang));
    assert.ok(i18n.copy.quitTitle(lang));
    assert.ok(i18n.copy.quitting(lang));
    assert.match(i18n.copy.quitMessage(lang, 2), /2/);
    assert.match(i18n.failureCopy(lang, "MissingBinary").hint, /pi-star/);
  }
});

test("shell config is shared with Tauri while the Chromium profile stays separate", () => {
  const options = { platform: "linux", env: { XDG_DATA_HOME: "/tmp/xdg" }, home: "/home/me" };
  assert.equal(settings.shellDataRoot(options), "/tmp/xdg/net.quadhub.pi-star");
  assert.equal(settings.profileDataRoot(options), "/tmp/xdg/net.quadhub.pi-star-desktop");
  const windows = {
    platform: "win32",
    env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
    home: "C:\\Users\\me",
  };
  assert.equal(
    settings.shellDataRoot(windows),
    "C:\\Users\\me\\AppData\\Roaming\\net.quadhub.pi-star",
  );
  assert.equal(
    settings.profileDataRoot(windows),
    "C:\\Users\\me\\AppData\\Roaming\\net.quadhub.pi-star-desktop",
  );
});

test("desktop.toml parses, falls back and roundtrips", () => {
  assert.deepEqual(settings.parsePrefs("schema = 2\nport = 30152\n"), {
    state: "Ok",
    prefs: { port: 30152 },
  });
  assert.equal(settings.effectivePort({ port: 0 }), settings.DEFAULT_PORT);
  assert.equal(settings.effectivePort({ port: 30152 }), 30152);
  assert.equal(settings.effectivePort({ port: "bad" }), settings.DEFAULT_PORT);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-star-desktop-"));
  try {
    assert.equal(settings.loadPrefs(root).state, "Missing");
    settings.savePrefs(root, 30155);
    assert.deepEqual(settings.loadPrefs(root), { state: "Ok", prefs: { port: 30155 } });
    assert.ok(!fs.existsSync(path.join(root, `${settings.PREFS_FILE}.tmp`)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("desktop.toml parsing matches the Tauri shell's TOML semantics", () => {
  assert.deepEqual(settings.parsePrefs("# comment\nport = 30152 # inline\n"), {
    state: "Ok",
    prefs: { port: 30152 },
  });
  assert.deepEqual(
    settings.parsePrefs("schema = 1\nautostart = true\nclose_to_tray = false\nport = 30152\n"),
    { state: "Ok", prefs: { port: 30152 } },
  );
  assert.deepEqual(settings.parsePrefs("schema = 2\n"), { state: "Partial", prefs: { port: null } });
  assert.deepEqual(settings.parsePrefs("port = 0\n"), { state: "Ok", prefs: { port: 0 } });
  for (const invalid of [
    "port = [oops\n",
    "port = 70000\n",
    "port = -1\n",
    'port = "30152"\n',
    "port = 30152\nport = 30153\n",
  ]) {
    assert.deepEqual(settings.parsePrefs(invalid), { state: "Unreadable", prefs: { port: null } });
  }
});

test("locatePiStar prefers bundled resources in packaged mode and repo target in dev", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-star-desktop-locate-"));
  try {
    const resources = path.join(root, "resources");
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(resources, "pi-star"), "");
    const packaged = settings.locatePiStar({
      isPackaged: true,
      resourcesPath: resources,
      exeDir: path.join(root, "bin"),
      appDir: path.join(root, "app"),
      platform: "linux",
      env: {},
      pathDirs: [],
    });
    assert.equal(packaged.path, fs.realpathSync(path.join(resources, "pi-star")));

    const repo = path.join(root, "repo");
    fs.mkdirSync(path.join(repo, "target", "debug"), { recursive: true });
    fs.writeFileSync(path.join(repo, "target", "debug", "pi-star"), "");
    const dev = settings.locatePiStar({
      isPackaged: false,
      resourcesPath: null,
      exeDir: path.join(root, "bin"),
      appDir: path.join(repo, "electron"),
      platform: "linux",
      env: {},
      pathDirs: [],
    });
    assert.equal(dev.path, fs.realpathSync(path.join(repo, "target", "debug", "pi-star")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("preview capture validates requests and maps scaled crop geometry", () => {
  const request = {
    rect: { x: 10, y: 20, width: 100, height: 50 },
    viewport: { width: 1000, height: 800 },
  };
  assert.deepEqual(capture.cropGeometry(1250, 1000, request), {
    x: 13,
    y: 25,
    width: 125,
    height: 63,
  });
  assert.throws(
    () => capture.validateRequest({ ...request, rect: { ...request.rect, x: -1 } }),
    (error) => error instanceof capture.CaptureError && error.code === "invalid-request",
  );
  assert.throws(
    () => capture.cropGeometry(100, 100, {
      rect: { x: 0, y: 0, width: 10, height: 10 },
      viewport: { width: 0, height: 100 },
    }),
    (error) => error.code === "invalid-request",
  );
});

test("macOS menu mirrors the Tauri allow-list and routes window.close natively", () => {
  assert.ok(menuBridge.BRIDGE_COMMANDS.includes("settings.open"));
  assert.ok(menuBridge.BRIDGE_COMMANDS.includes("help.shortcuts"));
  assert.ok(!menuBridge.BRIDGE_COMMANDS.includes("app.quit"));
  for (const id of menuBridge.BRIDGE_COMMANDS) {
    assert.ok(id.includes("."), id);
  }
  const dispatched = [];
  let closed = 0;
  const fake = { dispatch: (id) => dispatched.push(id), closeWindow: () => { closed += 1; } };
  assert.equal(menuBridge.dispatchMenuCommand("settings.open", fake), true);
  assert.deepEqual(dispatched, ["settings.open"]);
  assert.equal(menuBridge.dispatchMenuCommand("window.close", fake), true);
  assert.equal(dispatched.length, 1);
  assert.equal(closed, 1);
  assert.equal(menuBridge.dispatchMenuCommand("app.quit", fake), false);
  const template = menuBridge.buildMenuTemplate(fake);
  assert.deepEqual(template.map((entry) => entry.label), ["Pi Star Desktop", "Edit", "View", "Window", "Help"]);
  const viewItems = template[2].submenu;
  assert.equal(viewItems.find((item) => item.label === "Chat").accelerator, "CmdOrCtrl+1");
  assert.equal(viewItems.find((item) => item.label === "Command Palette…").accelerator, "CmdOrCtrl+Shift+P");
  const closeItem = template[3].submenu.find((item) => item.label === "Close Window");
  closeItem.click();
  assert.equal(closed, 2);
});

test("supervisor exposes mainReady() as a method, not a boolean field", () => {
  const source = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.match(source, /markMainReady\(\) \{\s*this\.mainReadyState = true;/);
  assert.match(source, /mainReady\(\) \{\s*return this\.mainReadyState;/);
  assert.doesNotMatch(source, /this\.mainReady = (?:true|false)/);
});

test("quitting shows an immediate overlay and cleans it up on cancel", () => {
  const source = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.match(source, /function showQuittingFeedback\(\)/);
  assert.match(source, /function clearQuittingFeedback\(\)/);
  assert.match(source, /pi-star-quitting-overlay/);
  assert.match(source, /if \(confirmingQuit\) \{\s*showQuittingFeedback\(\);/);
  assert.match(source, /clearQuittingFeedback\(\);/);
});


test("watchdog reconstruction is not mistaken for a user closing the last window", () => {
  const source = fs.readFileSync(new URL("../main.js", import.meta.url), "utf8");
  assert.match(source, /let rebuildingMainWindow = false;/);
  assert.match(source, /rebuildingMainWindow = true;\s*\n\s*if \(mainWindow[^\n]*\) mainWindow\.destroy\(\);/);
  assert.match(source, /app\.on\("window-all-closed", \(\) => \{\s*\n\s*if \(rebuildingMainWindow\) return;\s*\n\s*app\.quit\(\);/);
  assert.match(source, /setTimeout\(\(\) => \{\s*\n\s*rebuildingMainWindow = false;/);
});

test("electron release config covers Windows and macOS artifacts", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.build.mac.hardenedRuntime, true);
  assert.equal(pkg.build.mac.entitlements, "../packaging/macos/entitlements.plist");
  const workflow = fs.readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /^  desktop-windows:/m);
  assert.match(workflow, /^  desktop-macos:/m);
  assert.match(workflow, /artifacts\/pi-star-desktop-windows\/\*\.exe/);
  assert.match(workflow, /artifacts\/pi-star-desktop-macos-\*\/\*\.dmg/);
});
