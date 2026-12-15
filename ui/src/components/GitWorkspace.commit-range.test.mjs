import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("Shift selects a run of commits in History", () => {
  // A plain click names a commit and its anchor; Shift grows the run from that
  // anchor to the clicked row instead of replacing the selection.
  assert.match(source, /onClick=\{\(event\) => onSelectCommit\(commit\.sha, event\.shiftKey\)\}/);
  assert.match(source, /if \(!extend\) commitAnchorRef\.current = sha;/);
  assert.match(source, /commitSelectionRange\(/);
});

test("a run is read as one range, from its oldest parent to its newest commit", () => {
  // The detail and every patch ask for the two ends, never the newest commit
  // alone: a stack of per-commit diffs would not be the run's net change.
  assert.match(source, /oldest: shas\[shas\.length - 1\],\n\s+newest: shas\[0\],/);
  assert.match(source, /\/api\/git\/commit-range\?/);
  assert.match(source, /\/api\/git\/commit-range-diff/);
  assert.match(source, /range=\{rangeDetail\}/);
  assert.match(source, /rangeCommits=\{selectedCommits\}/);
});

test("the commit file list header repeats the commit's line totals", () => {
  assert.match(source, /const totals = range\n\s+\? \{ additions: range\.additions, deletions: range\.deletions \}\n\s+: detail \? \{ additions: detail\.additions, deletions: detail\.deletions \} : null;/);
  assert.match(source, /\+\{totals\.additions\}[\s\S]*?-\{totals\.deletions\}/);
});
