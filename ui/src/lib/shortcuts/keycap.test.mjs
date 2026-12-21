import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  effectiveChord,
  formatAriaKeyshortcuts,
  formatKeycap,
  normalizeChord,
  parseChord,
  serializeChord,
} = await jiti.import("./keycap.ts");

test("chords parse and normalize in canonical order", () => {
  assert.equal(normalizeChord("shift+mod+p"), "Mod+Shift+P");
  assert.equal(normalizeChord("Ctrl+Alt+N"), "Ctrl+Alt+N");
  assert.equal(normalizeChord("Mod+/"), "Mod+/");
  assert.equal(normalizeChord("mod+,"), "Mod+,");
  assert.equal(normalizeChord("esc"), "Escape");
  assert.equal(normalizeChord("f6"), "F6");
  assert.equal(normalizeChord("Mod+"), null);
  assert.equal(normalizeChord("Nonsense+N"), null);
  assert.equal(serializeChord(parseChord("Shift+F6")), "Shift+F6");
});

test("Mod resolves to Meta on macOS and Ctrl elsewhere; literal Ctrl stays Ctrl", () => {
  assert.equal(effectiveChord("Mod+Shift+P", "macos"), "Meta+Shift+P");
  assert.equal(effectiveChord("Mod+Shift+P", "windows"), "Ctrl+Shift+P");
  assert.equal(effectiveChord("Ctrl+Tab", "macos"), "Ctrl+Tab");
  assert.equal(effectiveChord("Ctrl+Tab", "linux"), "Ctrl+Tab");
  // Mod and Ctrl collide on Windows/Linux but not on macOS.
  assert.equal(effectiveChord("Mod+P", "windows"), "Ctrl+P");
  assert.equal(effectiveChord("Ctrl+P", "windows"), "Ctrl+P");
  assert.notEqual(effectiveChord("Mod+P", "macos"), effectiveChord("Ctrl+P", "macos"));
});

test("platform keycaps", () => {
  assert.equal(formatKeycap("Mod+N", "macos"), "⌘N");
  assert.equal(formatKeycap("Mod+N", "windows"), "Ctrl+N");
  assert.equal(formatKeycap("Mod+Shift+P", "macos"), "⇧⌘P");
  assert.equal(formatKeycap("Mod+Shift+P", "linux"), "Ctrl+Shift+P");
  assert.equal(formatKeycap("Mod+Alt+I", "macos"), "⌥⌘I");
  assert.equal(formatKeycap("Ctrl+Tab", "macos"), "⌃Tab");
  assert.equal(formatKeycap("Ctrl+Tab", "windows"), "Ctrl+Tab");
  assert.equal(formatKeycap("Mod+/", "macos"), "⌘/");
  assert.equal(formatKeycap("Mod+,", "macos"), "⌘,");
  assert.equal(formatKeycap("Shift+F6", "macos"), "⇧F6");
  // Browser mode names both primary modifiers.
  assert.equal(formatKeycap("Mod+Enter", "macos", { preset: "web" }), "Ctrl/Cmd+↵");
  assert.equal(formatKeycap("Mod+Enter", "windows", { preset: "web" }), "Ctrl/Cmd+Enter");
});

test("aria-keyshortcuts uses WAI-ARIA modifier names", () => {
  assert.equal(formatAriaKeyshortcuts("Mod+Shift+P", "macos"), "Meta+Shift+P");
  assert.equal(formatAriaKeyshortcuts("Mod+Shift+P", "windows"), "Control+Shift+P");
  assert.equal(formatAriaKeyshortcuts("Ctrl+Tab", "macos"), "Control+Tab");
  assert.equal(formatAriaKeyshortcuts("Shift+F6", "linux"), "Shift+F6");
});
