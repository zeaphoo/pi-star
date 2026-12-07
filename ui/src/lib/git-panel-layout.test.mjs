import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { GIT_LEGACY_WIDTH_KEYS, gitPanelStorageKey } = await jiti.import("./git-panel-layout.ts");

test("each project remembers its own Git panel widths", () => {
  assert.equal(gitPanelStorageKey("sidebar", "/home/me/app"), "pi-star:git-sidebar-width:/home/me/app");
  assert.equal(gitPanelStorageKey("commit-file", "/home/me/app"), "pi-star:git-commit-file-width:/home/me/app");
  // A different project gets a different key, so switching projects restores
  // that project's own drag position.
  assert.notEqual(
    gitPanelStorageKey("sidebar", "/home/me/app"),
    gitPanelStorageKey("sidebar", "/home/me/other"),
  );
});

test("before a project is known the key has a stable fallback", () => {
  assert.equal(gitPanelStorageKey("sidebar", null), "pi-star:git-sidebar-width:default");
  assert.equal(gitPanelStorageKey("sidebar", undefined), "pi-star:git-sidebar-width:default");
  assert.equal(gitPanelStorageKey("sidebar", ""), "pi-star:git-sidebar-width:default");
});

test("the old global keys stay readable for migration", () => {
  assert.equal(GIT_LEGACY_WIDTH_KEYS.sidebar, "pi-star:git-sidebar-width");
  assert.equal(GIT_LEGACY_WIDTH_KEYS["commit-file"], "pi-star:git-commit-file-width");
});
