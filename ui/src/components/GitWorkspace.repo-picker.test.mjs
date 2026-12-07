import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("the current repository sits above the Changes/History tabs", () => {
  // The Git view names the repository being browsed before its tabs, not in a
  // native select at the right of the diff header where it was easy to miss.
  assert.ok(source.indexOf("{repoBar}") > 0);
  assert.ok(source.indexOf("{repoBar}") < source.indexOf("{tabStrip}"), "the repository bar comes first");
  assert.match(source, /className="git-repo-bar"/);
  assert.match(source, /className="git-repo-picker"/);
  assert.match(source, /git-repo-picker-count/, "more than one repository shows a count");
  assert.doesNotMatch(source, /<select|<option/);
  assert.doesNotMatch(source, /git-repo-select/);
  // The full list opens in the shared menu; its rescan and the scan's reach
  // sit in a pinned footer, so a long list never scrolls them away.
  assert.match(source, /ariaLabel=\{t\("git\.repositories"\)\}/);
  assert.match(source, /className="git-repo-menu-footer"/);
  assert.match(source, /git-repo-menu-rescan/);
  assert.match(source, /git-repo-menu-hint/);
  assert.match(source, /pinFooter/);
  // The project block is not drawn here any more.
  assert.doesNotMatch(source, /projectContextNode/);
});

test("the Git view's drag widths are remembered per project", () => {
  assert.match(source, /storageKey: gitPanelStorageKey\("sidebar", projectRoot\)/);
  assert.match(source, /storageKey: gitPanelStorageKey\("commit-file", projectRoot\)/);
  assert.equal((source.match(/persistClamp: false/g) ?? []).length, 2, "both dividers keep the user's width");
  assert.match(source, /fallbackStorageKey: GIT_LEGACY_WIDTH_KEYS\.sidebar/);
  assert.match(source, /fallbackStorageKey: GIT_LEGACY_WIDTH_KEYS\["commit-file"\]/);
});
