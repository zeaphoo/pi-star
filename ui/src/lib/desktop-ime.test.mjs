import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./desktop-ime.ts", import.meta.url), "utf8");

test("desktop IME cursor reporting stays on Linux and is cleaned up", () => {
  assert.match(source, /desktopPlatform\(\) !== "linux"/);
  assert.match(source, /desktopBridge\(\)\?\.shell !== "tauri"/);
  assert.match(source, /ime_cursor_area/);
  assert.match(source, /removeEventListener\(name, schedule, true\)/);
  assert.match(source, /compositionend/);
});
