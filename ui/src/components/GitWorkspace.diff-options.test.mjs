import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("the Git panel's diff requests and cache follow the Diff Options", () => {
  // Both the working-tree diff and the commit diff ask git to ignore
  // whitespace, and the LRU key separates the two answers.
  assert.equal(
    (source.match(/if \(diffOptions\.hideWhitespace\) params\.set\("whitespace", "ignore"\);/g) ?? []).length,
    2,
  );
  assert.match(source, /diffContext, diffOptions\.hideWhitespace\]\.join\("\\0"\)/);
  assert.match(source, /\[active, state\.selectedRepoPath, state\.selectedFilePath, selectedOriginalPath, state\.selectedFileScope, state\.tab, refreshToken, t, diffContext, diffOptions\.hideWhitespace\]/);
  // One entry point for both tabs.
  assert.match(source, /<DiffOptionsMenu \/>/);
});
