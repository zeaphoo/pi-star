import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { buildBindings } = await jiti.import("./defaults.ts");
const { resolveKeydown } = await jiti.import("./resolver.ts");

function ev(key, options = {}) {
  return {
    key,
    code: options.code ?? null,
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    altKey: options.altKey ?? false,
    shiftKey: options.shiftKey ?? false,
    isComposing: options.isComposing ?? false,
    keyCode: options.keyCode ?? 0,
    repeat: options.repeat ?? false,
    defaultPrevented: options.defaultPrevented ?? false,
  };
}

function resolve(event, platform, options = {}) {
  const bindings = options.bindings ?? buildBindings(platform, options.preset ?? "desktop");
  const handlers = options.handlers ?? new Set(["session.new", "command.palette", "view.terminal", "tab.close", "tab.new", "tab.reopen", "tabs.next", "focus.next", "help.shortcuts", "chat.abort", "sidebar.toggle", "find.inView"]);
  const disabled = new Set(options.disabled ?? []);
  return resolveKeydown({
    event,
    platform,
    bindings,
    context: {
      focusKind: options.focusKind ?? "other",
      modalOpen: options.modalOpen ?? false,
      menuOpen: options.menuOpen ?? false,
      defaultPrevented: options.defaultPrevented ?? false,
    },
    availability: {
      hasHandler: (id) => handlers.has(id),
      isEnabled: (id) => !disabled.has(id),
    },
  });
}

test("matches a desktop command with platform modifiers", () => {
  const mac = resolve(ev("n", { metaKey: true, code: "KeyN" }), "macos");
  assert.equal(mac.status, "matched");
  assert.equal(mac.command.id, "session.new");
  const win = resolve(ev("n", { ctrlKey: true, code: "KeyN" }), "windows");
  assert.equal(win.status, "matched");
  assert.equal(win.command.id, "session.new");
});

test("respects defaultPrevented, modals and open menus", () => {
  const key = ev("n", { metaKey: true, code: "KeyN" });
  assert.equal(resolve(key, "macos", { defaultPrevented: true }).reason, "default-prevented");
  assert.equal(resolve(key, "macos", { modalOpen: true }).reason, "modal-or-menu");
  assert.equal(resolve(key, "macos", { menuOpen: true }).reason, "modal-or-menu");
});

test("IME and repeat guards", () => {
  assert.equal(resolve(ev("n", { metaKey: true, code: "KeyN", isComposing: true }), "macos").reason, "ime");
  const repeated = resolve(ev("n", { metaKey: true, code: "KeyN", repeat: true }), "macos");
  assert.equal(repeated.reason, "repeat");
  // Navigation commands opt into repeat.
  const nextTab = resolve(ev("Tab", { ctrlKey: true, repeat: true }), "windows");
  assert.equal(nextTab.status, "matched");
  assert.equal(nextTab.command.id, "tabs.next");
});

test("input fields block single-letter commands but keep modifier commands", () => {
  const q = resolve(ev("q", { code: "KeyQ" }), "macos", { focusKind: "input" });
  assert.equal(q.reason, "blocked-by-input");
  const newSession = resolve(ev("n", { metaKey: true, code: "KeyN" }), "macos", { focusKind: "input" });
  assert.equal(newSession.status, "matched");
  // Help explicitly does not fire inside inputs.
  assert.equal(
    resolve(ev("/", { metaKey: true, code: "Slash" }), "macos", { focusKind: "input" }).reason,
    "blocked-by-input",
  );
});

test("editors block single-letter and excluded help commands", () => {
  assert.equal(resolve(ev("q", {}), "macos", { focusKind: "editor" }).reason, "blocked-by-editor");
  assert.equal(
    resolve(ev("/", { metaKey: true, code: "Slash" }), "macos", { focusKind: "editor" }).reason,
    "blocked-by-editor",
  );
  // Local commands are handled inside the editor component, never globally dispatched.
  assert.equal(resolve(ev("s", { metaKey: true, code: "KeyS" }), "macos", { focusKind: "editor" }).status, "none");
});

test("terminal policy: allow, mod-only and block", () => {
  // allow: command palette and F6 work in the terminal even with Ctrl.
  assert.equal(
    resolve(ev("p", { ctrlKey: true, shiftKey: true, code: "KeyP" }), "windows", { focusKind: "terminal" }).status,
    "matched",
  );
  assert.equal(resolve(ev("F6", {}), "linux", { focusKind: "terminal" }).status, "matched");
  // mod-only: Cmd+W closes a terminal tab on macOS; Ctrl+W goes to the PTY.
  assert.equal(
    resolve(ev("w", { metaKey: true, code: "KeyW" }), "macos", { focusKind: "terminal" }).status,
    "matched",
  );
  const ctrlW = resolve(ev("w", { ctrlKey: true, code: "KeyW" }), "windows", { focusKind: "terminal" });
  assert.equal(ctrlW.reason, "blocked-by-terminal-ctrl");
  const ctrlT = resolve(ev("t", { ctrlKey: true, code: "KeyT" }), "linux", { focusKind: "terminal" });
  assert.equal(ctrlT.reason, "blocked-by-terminal-ctrl");
  // Windows/Linux Ctrl+F4 still closes a tab in the terminal.
  assert.equal(
    resolve(ev("F4", { ctrlKey: true }), "windows", { focusKind: "terminal" }).status,
    "matched",
  );
  // block: Ctrl+N new session and Esc stop-agent pass through.
  const ctrlN = resolve(ev("n", { ctrlKey: true, code: "KeyN" }), "windows", { focusKind: "terminal" });
  assert.equal(ctrlN.reason, "blocked-by-terminal");
  const esc = resolve(ev("Escape", {}), "linux", { focusKind: "terminal" });
  assert.equal(esc.reason, "blocked-by-terminal");
});

test("disabled and missing handlers report skip reasons", () => {
  const key = ev("n", { metaKey: true, code: "KeyN" });
  assert.equal(resolve(key, "macos", { handlers: new Set() }).reason, "no-handler");
  assert.equal(resolve(key, "macos", { disabled: ["session.new"] }).reason, "disabled");
});

test("web preset uses Ctrl+Alt+N and ignores desktop globals", () => {
  const web = resolve(ev("n", { ctrlKey: true, altKey: true, code: "KeyN" }), "windows", { preset: "web" });
  assert.equal(web.status, "matched");
  assert.equal(web.command.id, "session.new");
  const desktopKey = resolve(ev("5", { ctrlKey: true, code: "Digit5" }), "windows", { preset: "web" });
  assert.equal(desktopKey.status, "none");
  // The macOS dead-key alias still works in web mode.
  const dead = resolve(ev("Dead", { ctrlKey: true, altKey: true, code: "KeyN" }), "macos", { preset: "web" });
  assert.equal(dead.status, "matched");
});

test("preview.capture uses Mod+Shift+S on desktop, is unbound on web and mod-only in terminal", () => {
  const handlers = new Set(["preview.capture"]);
  const mac = resolve(ev("s", { metaKey: true, shiftKey: true, code: "KeyS" }), "macos", { handlers });
  assert.equal(mac.status, "matched");
  assert.equal(mac.command.id, "preview.capture");
  const win = resolve(ev("s", { ctrlKey: true, shiftKey: true, code: "KeyS" }), "windows", { handlers });
  assert.equal(win.status, "matched");
  assert.equal(win.command.id, "preview.capture");
  const web = resolve(ev("s", { ctrlKey: true, shiftKey: true, code: "KeyS" }), "windows", {
    handlers,
    preset: "web",
  });
  assert.equal(web.status, "none");
  const termMac = resolve(ev("s", { metaKey: true, shiftKey: true, code: "KeyS" }), "macos", {
    handlers,
    focusKind: "terminal",
  });
  assert.equal(termMac.status, "matched");
  const termWin = resolve(ev("s", { ctrlKey: true, shiftKey: true, code: "KeyS" }), "windows", {
    handlers,
    focusKind: "terminal",
  });
  assert.equal(termWin.reason, "blocked-by-terminal-ctrl");
});
