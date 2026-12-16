import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./GitWorkspace.tsx", import.meta.url), "utf8");

test("History marks commits that still need pushing to origin", () => {
  // Get off the branch's current tip: an old commit on origin is not waiting
  // for a push, so only the commits `unpushed` names carry the pill.
  assert.match(source, /commit\.unpushed && \(/);
  assert.match(source, /t\("git\.notPushed", \{ target: pushTarget \?\? "origin" \}\)/);
  assert.match(source, /t\("git\.unpushed"\)/);
  assert.match(source, /import \{ ArrowDown, ArrowUp \} from "lucide-react";/);
  assert.match(source, /<ArrowUp size=\{13\} strokeWidth=\{2\.5\} aria-hidden="true" \/>/);
  assert.doesNotMatch(source, />↑</);
  assert.match(source, /background: "var\(--accent\)"/);
  assert.match(source, /pushTarget=\{selectedStatus\?\.pushTarget \?\? null\}/);
});

test("push state stays on the commits, not in the pane header", () => {
  // GitHub Desktop shows the indicator on the commit rows; the header only
  // names the branch and its changed-file count.
  assert.doesNotMatch(source, /PushBadge/);
  assert.doesNotMatch(source, /git\.pushNeeded/);
  assert.doesNotMatch(source, /selectedStatus\.ahead/);
});

test("History loads the repository status instead of waiting for Changes", () => {
  assert.match(source, /if \(!active \|\| !state\.selectedRepoPath\) return;/);
  assert.doesNotMatch(source, /!state\.selectedRepoPath \|\| state\.tab !== "changes"/);
});
