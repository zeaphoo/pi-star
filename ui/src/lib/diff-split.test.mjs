import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { parseUnifiedPatch } = await jiti.import("./patch.ts");
const { splitDiffRows } = await jiti.import("./diff-split.ts");

function fileOf(lines) {
  const files = parseUnifiedPatch(lines.join("\n"));
  assert.ok(files, "the patch parses");
  return files[0];
}

test("a context row and a paired change map to their single-column lines", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,3 +1,3 @@",
    " one",
    "-two",
    "+2",
    " three",
  ]);
  const { unified, slots } = splitDiffRows(file);
  assert.deepEqual(
    unified.map((row) => row.type),
    ["hunk", "context", "removed", "added", "context"],
  );
  assert.deepEqual(slots, [
    { left: null, right: null },
    { left: 1, right: 1 },
    { left: 2, right: 3 },
    { left: 4, right: 4 },
  ]);
});

test("an unpaired addition or removal leaves the other cell empty", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,2 +1,3 @@",
    " same",
    "-old",
    "+new",
    "+extra",
  ]);
  const { unified, slots } = splitDiffRows(file);
  assert.deepEqual(
    unified.map((row) => row.type),
    ["hunk", "context", "removed", "added", "added"],
  );
  assert.deepEqual(slots, [
    { left: null, right: null },
    { left: 1, right: 1 },
    { left: 2, right: 3 },
    { left: null, right: 4 },
  ]);
});

test("a gap between hunks keeps its single-column index", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-one",
    "+ONE",
    "@@ -20,1 +20,1 @@",
    "-twenty",
    "+TWENTY",
  ]);
  const { unified, slots } = splitDiffRows(file);
  assert.deepEqual(
    unified.map((row) => row.type),
    ["hunk", "removed", "added", "gap", "hunk", "removed", "added"],
  );
  assert.deepEqual(slots, [
    { left: null, right: null },
    { left: 1, right: 2 },
    { left: null, right: null },
    { left: null, right: null },
    { left: 5, right: 6 },
  ]);
});
