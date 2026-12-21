import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { COMMANDS } = await jiti.import("./registry.ts");
const { visibleChordsFor } = await jiti.import("./defaults.ts");
const { formatKeycap } = await jiti.import("./keycap.ts");

const root = new URL("../../../../", import.meta.url);
const docs = {
  en: readFileSync(new URL("docs/keyboard-shortcuts.md", root), "utf8"),
  zh: readFileSync(new URL("docs/keyboard-shortcuts.zh-CN.md", root), "utf8"),
  reference: readFileSync(new URL("openspec/changes/archive/2026-12-21-keyboard-shortcuts/shortcuts-reference.md", root), "utf8"),
};

function bindingStrings(commandId, platform) {
  const chords = visibleChordsFor(commandId, platform, "desktop");
  return chords.flatMap((chord) => [chord, formatKeycap(chord, platform, { preset: "desktop" })]);
}

test("user docs list every default desktop shortcut on both platforms", () => {
  for (const command of COMMANDS) {
    for (const platform of ["macos", "windows"]) {
      const candidates = bindingStrings(command.id, platform);
      if (candidates.length === 0) continue;
      for (const [name, text] of Object.entries(docs)) {
        // The design reference intentionally keeps some keys as raw "Mod+…"
        // or platform symbols; accept either the raw chord or its keycap.
        const present = candidates.some((value) => text.includes(value));
        assert.ok(present, `${name} is missing ${command.id} (${platform}): ${candidates.join(" / ")}`);
      }
    }
  }
});

test("docs explain the terminal policy and web mode", () => {
  for (const text of Object.values(docs)) {
    assert.match(text, /Ctrl\+F4/);
    assert.match(text, /Ctrl\+Alt\+N/);
  }
});
