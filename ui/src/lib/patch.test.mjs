import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./patch.ts");
}

test("parses paired changes into split diff rows", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -10,3 +10,3 @@
 const keep = true;
-const value = "old";
+const value = "new";
 done();
`);

  assert.equal(files?.length, 1);
  assert.equal(files?.[0].oldPath, "demo.ts");
  assert.equal(files?.[0].newPath, "demo.ts");
  assert.deepEqual(files?.[0].rows.filter((row) => row.type === "line"), [
    {
      type: "line",
      left: { lineNo: 10, text: "const keep = true;", type: "context" },
      right: { lineNo: 10, text: "const keep = true;", type: "context" },
    },
    {
      type: "line",
      left: { lineNo: 11, text: 'const value = "old";', type: "removed" },
      right: { lineNo: 11, text: 'const value = "new";', type: "added" },
    },
    {
      type: "line",
      left: { lineNo: 12, text: "done();", type: "context" },
      right: { lineNo: 12, text: "done();", type: "context" },
    },
  ]);
});

test("pads one-sided additions and removes timestamp suffixes from file paths", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts\t2026-01-01
+++ b/demo.ts\t2026-01-02
@@ -1,1 +1,2 @@
 first
+second
`);

  assert.equal(files?.[0].oldPath, "demo.ts");
  assert.equal(files?.[0].newPath, "demo.ts");
  assert.deepEqual(files?.[0].rows.at(-1), {
    type: "line",
    left: { lineNo: null, text: "", type: "empty" },
    right: { lineNo: 2, text: "second", type: "added" },
  });
});

test("treats in-hunk lines that look like file headers as content", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  // The added line's content starts with "++ " and the removed line's with
  // "-- ", so the raw diff lines are "+++ ..." and "--- ...". They must be
  // parsed as one file's added/removed content, not as new file headers.
  const files = parseUnifiedPatch(`--- a/notes.md
+++ b/notes.md
@@ -1,2 +1,2 @@
-- old bullet
++ new bullet
 tail
`);

  assert.equal(files?.length, 1);
  assert.equal(files?.[0].newPath, "notes.md");
  const lines = files?.[0].rows.filter((row) => row.type === "line");
  assert.deepEqual(lines?.[0], {
    type: "line",
    left: { lineNo: 1, text: "- old bullet", type: "removed" },
    right: { lineNo: 1, text: "+ new bullet", type: "added" },
  });
  assert.deepEqual(lines?.[1], {
    type: "line",
    left: { lineNo: 2, text: "tail", type: "context" },
    right: { lineNo: 2, text: "tail", type: "context" },
  });
});

test("parses multiple files, resuming header detection after each hunk", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b
--- a/two.ts
+++ b/two.ts
@@ -1 +1 @@
-c
+d
`);

  assert.equal(files?.length, 2);
  assert.equal(files?.[0].newPath, "one.ts");
  assert.equal(files?.[1].newPath, "two.ts");
});

test("returns null for text without diff lines", async () => {
  const { parseUnifiedPatch } = await loadSubject();

  assert.equal(parseUnifiedPatch("not a patch"), null);
});

test("a file's rows flatten to one column in patch order", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -10,3 +10,4 @@
 const keep = true;
-const value = "old";
+const value = "new";
+const extra = 1;
 done();
`);

  assert.deepEqual(unifiedDiffLines(files[0]), [
    // Lines 1-9 are not in the patch: a gap names them and points at the first
    // change below, which an expansion never moves.
    { type: "gap", count: 9, edge: true, anchor: "r11" },
    { type: "hunk", text: "@@ -10,3 +10,4 @@" },
    { type: "context", text: "const keep = true;", oldLineNo: 10, newLineNo: 10 },
    { type: "removed", text: 'const value = "old";', oldLineNo: 11, newLineNo: null },
    { type: "added", text: 'const value = "new";', oldLineNo: null, newLineNo: 11 },
    { type: "added", text: "const extra = 1;", oldLineNo: null, newLineNo: 12 },
    { type: "context", text: "done();", oldLineNo: 12, newLineNo: 13 },
  ]);
});

test("a single column keeps the hunk headers and drops the padding of a one-sided change", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -1,1 +1,2 @@
 first
+second
@@ -40,1 +41,1 @@
-older
+newer
`);

  const lines = unifiedDiffLines(files[0]);
  assert.deepEqual(
    lines.map((line) => line.type),
    ["hunk", "context", "added", "gap", "hunk", "removed", "added"],
  );
  // The lines left out between the hunks stay one gap row, as in the split view.
  assert.deepEqual(lines[3], { type: "gap", count: 38, edge: false, anchor: "r40" });
  assert.equal(lines[0].text, "@@ -1,1 +1,2 @@");
  const textLines = lines.filter((line) => line.type !== "gap" && line.type !== "hunk");
  assert.deepEqual(textLines.map((line) => line.text), ["first", "second", "older", "newer"]);
  // No padded empty row sits where the split view leaves a blank half-row.
  assert.equal(textLines.filter((line) => line.text === "").length, 0);
});

test("marks the unchanged lines left out between hunks, from their headers", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -3,3 +3,3 @@
 a
-b
+B
 c
@@ -20,3 +20,4 @@
 x
+y
 z
 w
@@ -23,2 +24,2 @@
-p
+P
 q
--- a/two.ts
+++ b/two.ts
@@ -50,1 +50,1 @@
-m
+M
`);

  const kinds = (file) => file.rows
    .filter((row) => row.type !== "hunk")
    .map((row) => (row.type === "gap" ? `gap ${row.count}` : "line"));
  // The file's head is a gap too (lines 1-2), none sits between the contiguous
  // second and third hunks, and none is carried into the next file.
  assert.deepEqual(kinds(files[0]), ["gap 2", "line", "line", "line", "gap 14", "line", "line", "line", "line", "line", "line"]);
  assert.deepEqual(kinds(files[1]), ["gap 49", "line"]);
  // A gap is named after the change it runs into; the file's head points at the
  // first change below it, whose line numbers an expansion leaves alone.
  assert.deepEqual(
    files[0].rows.filter((row) => row.type === "gap").map((row) => [row.count, row.edge, row.anchor]),
    [[2, true, "r4"], [14, false, "a21"]],
  );
});

test("counts gaps around hunks with an empty side", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  // --unified=0: "-5,0 +6,2" inserts after old line 5, "-9,2 +10,0" deletes
  // after new line 10.
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -2 +2 @@
-a
+A
@@ -5,0 +6,2 @@
+n1
+n2
@@ -9,2 +10,0 @@
-d1
-d2
@@ -13 +13 @@
-e
+E
`);

  assert.deepEqual(files[0].rows.filter((row) => row.type === "gap"), [
    { type: "gap", count: 1, edge: true, anchor: "r2" },
    { type: "gap", count: 3, edge: false, anchor: "a6" },
    { type: "gap", count: 3, edge: false, anchor: "r9" },
    { type: "gap", count: 2, edge: false, anchor: "r13" },
  ]);
});

test("the tail a patch cut off is marked, and its size asked for in one click", async () => {
  const { parseUnifiedPatch, withTrailingGap, gapExpandStep } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -40,5 +40,6 @@
 keep
-old
+new
+extra
 tail1
 tail2
 tail3
`);

  // `-U3`: the last hunk ends on three unchanged lines, so the file goes on.
  const shown = withTrailingGap(files[0], 3);
  const tail = shown.rows.at(-1);
  assert.deepEqual(tail, { type: "gap", count: null, edge: true, anchor: "a42" });
  // Asking for any more context shows the file ends here: no tail is left.
  assert.equal(withTrailingGap(files[0], 4).rows.length, files[0].rows.length);
  // An unknown length can only ask for the cap; a known one closes in one click.
  assert.equal(gapExpandStep(tail), null);
  assert.equal(gapExpandStep({ type: "gap", count: 6, edge: true, anchor: "" }), 6);
  assert.equal(gapExpandStep({ type: "gap", count: 6, edge: false, anchor: "" }), 3);
});

test("a file that ends without a newline has no tail to expand", async () => {
  const { parseUnifiedPatch, withTrailingGap } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -1,2 +1,3 @@
 keep
-old
+new
+extra
\\ No newline at end of file
`);

  assert.equal(withTrailingGap(files[0], 1).rows.length, files[0].rows.length);
});

test("labels a gap's count in the UI language", async () => {
  const { diffGapLabel } = await loadSubject();
  const t = (key, params) => `${key}${params ? JSON.stringify(params) : ""}`;

  assert.equal(diffGapLabel(1, t), "diff.unchangedLine");
  assert.equal(diffGapLabel(7, t), 'diff.unchangedLines{"count":7}');
});

test("treats /dev/null as the absent side of an added or deleted file", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- /dev/null
+++ b/new.ts
@@ -0,0 +1 @@
+hi
--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
-bye
`);

  assert.equal(files?.length, 2);
  assert.equal(files?.[0].oldPath, undefined);
  assert.equal(files?.[0].newPath, "new.ts");
  assert.equal(files?.[1].oldPath, "gone.ts");
  assert.equal(files?.[1].newPath, undefined);
});
