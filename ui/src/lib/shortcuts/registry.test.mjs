import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildBindings, buildDispatchBindings, canOverrideCommand, isNativeLocked, visibleChordsFor } = await jiti.import("./defaults.ts");
const { COMMANDS, COMMAND_BY_ID } = await jiti.import("./registry.ts");
const { enLocale } = await jiti.import("../i18n/messages/en.ts");

test("every command has a localized label key", () => {
  for (const command of COMMANDS) {
    assert.equal(typeof enLocale.messages[command.labelKey], "string", `${command.id} label missing`);
    assert.ok(enLocale.messages[command.labelKey].length > 0);
  }
});

test("default bindings have no conflicts on any platform/preset", () => {
  const combinations = [
    ["macos", "desktop"],
    ["windows", "desktop"],
    ["linux", "desktop"],
    ["macos", "web"],
    ["windows", "web"],
    ["linux", "web"],
  ];
  for (const [platform, preset] of combinations) {
    const seen = new Map();
    for (const binding of buildBindings(platform, preset)) {
      if (binding.hidden) continue;
      const existing = seen.get(binding.effectiveChord);
      assert.equal(
        existing,
        undefined,
        `${platform}/${preset}: ${binding.chord} (${binding.command.id}) conflicts with ${existing}`,
      );
      seen.set(binding.effectiveChord, binding.command.id);
    }
  }
});

test("desktop and web presets differ as designed", () => {
  assert.deepEqual(visibleChordsFor("session.new", "macos", "desktop"), ["Mod+N"]);
  assert.deepEqual(visibleChordsFor("session.new", "windows", "desktop"), ["Mod+N"]);
  assert.deepEqual(visibleChordsFor("session.new", "windows", "web"), ["Ctrl+Alt+N"]);
  // Desktop keeps Ctrl+Alt+N only as a hidden alias.
  const hidden = buildBindings("linux", "desktop").find((b) => b.chord === "Ctrl+Alt+N");
  assert.equal(hidden?.command.id, "session.new");
  assert.equal(hidden?.hidden, true);
  // Web mode does not enable desktop-only globals.
  assert.equal(visibleChordsFor("view.terminal", "windows", "web").length, 0);
  assert.equal(visibleChordsFor("command.palette", "windows", "web").length, 0);
  // Local editor/chat keys stay available in the browser exactly as before.
  assert.deepEqual(visibleChordsFor("editor.save", "windows", "web"), ["Mod+S"]);
  assert.deepEqual(visibleChordsFor("quote.selection", "windows", "web"), ["Q"]);
});

test("Windows/Linux close tab also accepts Ctrl+F4", () => {
  assert.deepEqual(visibleChordsFor("tab.close", "macos", "desktop"), ["Mod+W"]);
  assert.deepEqual(visibleChordsFor("tab.close", "windows", "desktop"), ["Mod+W", "Ctrl+F4"]);
});

test("native menu commands are locked on macOS desktop only", () => {
  assert.equal(isNativeLocked("session.new", "macos", "desktop"), true);
  assert.equal(isNativeLocked("session.new", "windows", "desktop"), false);
  assert.equal(isNativeLocked("session.new", "macos", "web"), false);
  // Tab commands stay page-owned even on macOS.
  assert.equal(isNativeLocked("tab.close", "macos", "desktop"), false);
  assert.equal(COMMAND_BY_ID["session.new"].nativeOwned, true);
});

test("macOS desktop does not page-dispatch native-owned chords (single owner)", () => {
  const dispatchIds = buildDispatchBindings("macos", "desktop").map((b) => b.command.id);
  assert.equal(dispatchIds.includes("session.new"), false);
  assert.equal(dispatchIds.includes("view.terminal"), false);
  assert.equal(dispatchIds.includes("tab.close"), true);
  assert.equal(dispatchIds.includes("help.shortcuts"), false);
  // Windows/Linux dispatch them from the page.
  const winIds = buildDispatchBindings("windows", "desktop").map((b) => b.command.id);
  assert.equal(winIds.includes("session.new"), true);
  assert.equal(winIds.includes("view.terminal"), true);
});

test("preview capture is desktop-only Mod+Shift+S and editable", () => {
  assert.deepEqual(visibleChordsFor("preview.capture", "macos", "desktop"), ["Mod+Shift+S"]);
  assert.deepEqual(visibleChordsFor("preview.capture", "windows", "desktop"), ["Mod+Shift+S"]);
  assert.deepEqual(visibleChordsFor("preview.capture", "linux", "desktop"), ["Mod+Shift+S"]);
  assert.deepEqual(visibleChordsFor("preview.capture", "macos", "web"), []);
  assert.deepEqual(visibleChordsFor("preview.capture", "windows", "web"), []);
  const command = COMMAND_BY_ID["preview.capture"];
  assert.equal(command.category, "view");
  assert.equal(command.scope, "workspace");
  assert.equal(command.terminalPolicy, "mod-only");
  assert.equal(command.local, undefined);
  assert.equal(command.nativeOwned, undefined);
  for (const keyword of ["capture", "screenshot", "preview", "抓取", "截图", "预览"]) {
    assert.ok(command.keywords.includes(keyword), `missing keyword ${keyword}`);
  }
  assert.equal(isNativeLocked("preview.capture", "macos", "desktop"), false);
  assert.equal(canOverrideCommand("preview.capture", "macos", "desktop"), true);
  assert.equal(buildDispatchBindings("macos", "desktop").some((b) => b.command.id === "preview.capture"), true);
});
