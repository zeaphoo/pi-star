import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  OVERRIDES_STORAGE_KEY,
  findConflict,
  loadOverrides,
  resetAllOverrides,
  resetOverride,
  sanitizeOverrides,
  saveOverrides,
  setOverride,
} = await jiti.import("./overrides.ts");
const { buildBindings } = await jiti.import("./defaults.ts");

function storage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

test("load ignores corrupt JSON and unknown commands", () => {
  assert.deepEqual(loadOverrides("windows", "desktop", storage({ [OVERRIDES_STORAGE_KEY]: "not json" })), {});
  assert.deepEqual(loadOverrides("windows", "desktop", storage({ [OVERRIDES_STORAGE_KEY]: "[]" })), {});
  const result = loadOverrides(
    "windows",
    "desktop",
    storage({ [OVERRIDES_STORAGE_KEY]: JSON.stringify({ "no.such": "Ctrl+X", "view.code": "bad chord" }) }),
  );
  assert.deepEqual(result, {});
});

test("setOverride normalizes, persists and resets", () => {
  let overrides = {};
  const set = setOverride(overrides, "view.code", "alt+mod+k", "windows", "desktop");
  assert.equal(set.ok, true);
  overrides = set.overrides;
  assert.equal(overrides["view.code"], "Mod+Alt+K");
  const bindings = buildBindings("windows", "desktop", overrides);
  const binding = bindings.find((b) => b.command.id === "view.code" && !b.hidden);
  assert.equal(binding.chord, "Mod+Alt+K");
  assert.equal(binding.source, "override");
  // The old Mod+3 default is gone.
  assert.equal(bindings.some((b) => b.chord === "Mod+3" && !b.hidden), false);

  const store = storage();
  saveOverrides(overrides, store);
  assert.deepEqual(loadOverrides("windows", "desktop", store), overrides);
  assert.deepEqual(resetOverride(overrides, "view.code"), {});
  assert.deepEqual(resetAllOverrides(), {});
});

test("conflicting overrides are rejected with the conflicting command", () => {
  const set = setOverride({}, "view.code", "Mod+1", "windows", "desktop");
  assert.equal(set.ok, false);
  assert.equal(set.reason, "conflict");
  assert.equal(set.conflict.commandId, "view.chat");
  assert.equal("view.code" in (set.overrides ?? {}), false);
  // Same chord as the command's own current binding is allowed (no-op).
  assert.equal(setOverride({}, "view.chat", "Mod+1", "windows", "desktop").ok, true);
  assert.equal(findConflict("view.code", "Mod+1", {}, "windows", "desktop"), "view.chat");
});

test("native-locked commands cannot be overridden on macOS desktop", () => {
  assert.equal(setOverride({}, "session.new", "Mod+Alt+N", "macos", "desktop").reason, "locked");
  assert.equal(setOverride({}, "session.new", "Mod+Alt+N", "windows", "desktop").ok, true);
  assert.equal(setOverride({}, "session.new", "Mod+Alt+N", "macos", "web").ok, true);
});

test("sanitize drops conflicts and preserves valid overrides", () => {
  const raw = {
    "view.code": "Mod+1", // conflicts with view.chat default -> dropped
    "view.trace": "Mod+Alt+T", // valid
    "tab.close": "Mod+Alt+W", // valid on desktop
  };
  const clean = sanitizeOverrides(raw, "linux", "desktop");
  assert.equal("view.code" in clean, false);
  assert.equal(clean["view.trace"], "Mod+Alt+T");
  assert.equal(clean["tab.close"], "Mod+Alt+W");
});
