import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  chordMatchesEvent,
  chordUsesMeta,
  isAltGrCharacter,
  isImeEvent,
} = await jiti.import("./match.ts");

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
  };
}

test("Mod maps to Command on macOS and Control on Windows/Linux", () => {
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { metaKey: true, code: "KeyN" }), "macos"), true);
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { ctrlKey: true, code: "KeyN" }), "macos"), false);
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { ctrlKey: true, code: "KeyN" }), "windows"), true);
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { metaKey: true, code: "KeyN" }), "windows"), false);
});

test("literal Ctrl is Ctrl on every platform (Ctrl+Tab is not Cmd+Tab on macOS)", () => {
  assert.equal(chordMatchesEvent("Ctrl+Tab", ev("Tab", { ctrlKey: true }), "macos"), true);
  assert.equal(chordMatchesEvent("Ctrl+Tab", ev("Tab", { metaKey: true }), "macos"), false);
  assert.equal(chordMatchesEvent("Ctrl+Shift+Tab", ev("Tab", { ctrlKey: true, shiftKey: true }), "windows"), true);
  assert.equal(chordUsesMeta("Ctrl+Tab", "macos"), false);
  assert.equal(chordUsesMeta("Mod+W", "macos"), true);
});

test("letters follow the layout via event.key; dead keys fall back to code on macOS", () => {
  // Dvorak: physical KeyL types `n`.
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { metaKey: true, code: "KeyL" }), "macos"), true);
  // Dvorak's physical N types `b`, which must not match N.
  assert.equal(chordMatchesEvent("Mod+N", ev("b", { metaKey: true, code: "KeyN" }), "macos"), false);
  // Option+N is a dead key in US/ABC layouts; macOS reports key="Dead".
  assert.equal(
    chordMatchesEvent("Ctrl+Alt+N", ev("Dead", { ctrlKey: true, altKey: true, code: "KeyN" }), "macos"),
    true,
  );
  assert.equal(
    chordMatchesEvent("Ctrl+Alt+N", ev("Dead", { ctrlKey: true, altKey: true, code: "KeyM" }), "macos"),
    false,
  );
  assert.equal(
    chordMatchesEvent("Ctrl+Alt+N", ev("Dead", { ctrlKey: true, altKey: true, code: "KeyN" }), "windows"),
    false,
  );
});

test("Windows AltGr characters are text, not shortcuts", () => {
  // Polish AltGr+N → ń.
  assert.equal(isAltGrCharacter(ev("ń", { ctrlKey: true, altKey: true }), "windows"), true);
  assert.equal(chordMatchesEvent("Ctrl+Alt+N", ev("ń", { ctrlKey: true, altKey: true, code: "KeyN" }), "windows"), false);
  assert.equal(isAltGrCharacter(ev("n", { ctrlKey: true, altKey: true }), "windows"), false);
  assert.equal(isAltGrCharacter(ev("ń", { ctrlKey: true, altKey: true }), "macos"), false);
});

test("IME composition and keyCode 229 never match", () => {
  assert.equal(isImeEvent({ isComposing: true, keyCode: 0 }), true);
  assert.equal(isImeEvent({ isComposing: false, keyCode: 229 }), true);
  assert.equal(
    chordMatchesEvent("Mod+N", ev("n", { metaKey: true, code: "KeyN", isComposing: true }), "macos"),
    false,
  );
  assert.equal(
    chordMatchesEvent("Mod+N", ev("n", { metaKey: true, code: "KeyN", keyCode: 229 }), "macos"),
    false,
  );
});

test("extra or missing modifiers do not match", () => {
  assert.equal(chordMatchesEvent("Mod+N", ev("n", { metaKey: true, shiftKey: true }), "macos"), false);
  assert.equal(chordMatchesEvent("Mod+Shift+P", ev("p", { metaKey: true, code: "KeyP" }), "macos"), false);
  assert.equal(chordMatchesEvent("Mod+N", ev("n", {}), "macos"), false);
  assert.equal(chordMatchesEvent("F6", ev("F6", {}), "windows"), true);
  assert.equal(chordMatchesEvent("Shift+F6", ev("F6", { shiftKey: true }), "windows"), true);
  assert.equal(chordMatchesEvent("Escape", ev("Escape", {}), "macos"), true);
});
