import assert from "node:assert/strict";
import test from "node:test";

import {
  loadMinimapOutlineOpen,
  saveMinimapOutlineOpen,
} from "./minimap-outline.ts";

function memoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
  };
}

test("the minimap outline starts closed", () => {
  assert.equal(loadMinimapOutlineOpen(memoryStorage()), false);
  assert.equal(loadMinimapOutlineOpen(null), false);
});

test("the outline choice survives a remount", () => {
  const storage = memoryStorage();
  saveMinimapOutlineOpen(true, storage);
  assert.equal(loadMinimapOutlineOpen(storage), true);
  saveMinimapOutlineOpen(false, storage);
  assert.equal(loadMinimapOutlineOpen(storage), false);
});

test("storage errors fall back to closed and never throw", () => {
  const broken = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("quota"); },
  };
  assert.equal(loadMinimapOutlineOpen(broken), false);
  assert.doesNotThrow(() => saveMinimapOutlineOpen(true, broken));
});
