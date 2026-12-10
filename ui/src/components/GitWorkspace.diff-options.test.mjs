import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("the Git panel's diff requests and cache follow the Diff Options", () => {
  // The working-tree and commit diffs each ask git to ignore whitespace, both
  // for the patch on screen and for the wider one an opened run is filled from;
  // the LRU key separates the answers.
  assert.equal(
    (source.match(/if \(diffOptions\.hideWhitespace\) params\.set\("whitespace", "ignore"\);/g) ?? []).length,
    4,
  );
  assert.match(source, /DIFF_CONTEXT_START, diffOptions\.hideWhitespace\]\.join\("\\0"\)/);
  assert.match(source, /\[active, state\.selectedRepoPath, state\.selectedFilePath, selectedOriginalPath, state\.selectedFileScope, state\.tab, refreshToken, t, diffOptions\.hideWhitespace\]/);
  // One entry point for both tabs.
  assert.match(source, /<DiffOptionsMenu \/>/);
});

test("every diff pane can fill in the runs it opens", () => {
  // A pane handed the wider patch but not the folding (or the other way round)
  // looks right until a reader presses an arrow, and then does nothing.
  const panes = source.match(/<GitDiffView[\s\S]*?\/>/g) ?? [];
  assert.ok(panes.length > 0);
  for (const pane of panes) {
    assert.match(pane, /widePatch=\{/, pane.slice(0, 80));
    assert.match(pane, /fold=\{/, pane.slice(0, 80));
  }
});
