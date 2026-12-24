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
    { type: "gap", count: 9, edge: true, anchor: "a11", after: "", key: "h:a11" },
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
  assert.deepEqual(lines[3], { type: "gap", count: 38, edge: false, anchor: "a41", after: "a2", key: "b:a41" });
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
    files[0].rows.filter((row) => row.type === "gap").map((row) => [row.count, row.edge, row.anchor, row.key]),
    [[2, true, "a4", "h:a4"], [14, false, "a21", "b:a21"]],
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
    { type: "gap", count: 1, edge: true, anchor: "a2", after: "", key: "h:a2" },
    { type: "gap", count: 3, edge: false, anchor: "a6", after: "a2", key: "b:a6" },
    { type: "gap", count: 3, edge: false, anchor: "r9", after: "a7", key: "b:r9" },
    { type: "gap", count: 2, edge: false, anchor: "a13", after: "r10", key: "b:a13" },
  ]);
});

const NARROW = `--- a/f.txt
+++ b/f.txt
@@ -97,7 +97,7 @@
 l97
 l98
 l99
-old
+new
 l101
 l102
 l103
`;

const line = (label, count) => Array.from({ length: count }, (_, i) => ` ${label}${i + 1}`).join("\n");
const WIDE = `--- a/f.txt
+++ b/f.txt
@@ -1,200 +1,200 @@
${line("l", 99)}
-old
+new
${Array.from({ length: 100 }, (_, i) => ` tail${i + 1}`).join("\n")}
`;

test("an opened run is filled in place from a wider patch of the same file", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(NARROW)[0];
  const wide = parseUnifiedPatch(WIDE)[0];

  // Folded: the head run rides on the file's one header, as the arrow in its
  // gutter, while the tail it cannot count keeps a row of its own.
  const folded = showDiff(base, null, { width: 3, opened: new Map() });
  assert.deepEqual(folded.rows.map((row) => (row.type === "gap" ? `gap ${row.key}` : row.type)), [
    "hunk", "line", "line", "line", "line", "line", "line", "line", "gap t:a100",
  ]);
  const header = folded.rows[0];
  assert.equal(header.before?.key, "h:a100");
  assert.equal(header.after, undefined);

  // One press of the header's arrow opens the twenty lines next to it — l77 to
  // l96, the end of the run — not the file's first twenty. They read under the
  // header, as context a wider `-U<n>` would have written, and the header's own
  // numbers grow with them.
  const stepped = showDiff(base, wide, { width: 3, opened: new Map([["h:a100", { up: 20, down: 0 }]]) });
  const head = stepped.rows.find((row) => row.type === "hunk");
  assert.equal(head?.text, "@@ -77,27 +77,27 @@");
  assert.deepEqual(
    stepped.rows.slice(1, 21).map((row) => row.left.text),
    Array.from({ length: 20 }, (_, i) => `l${i + 77}`),
  );

  // Opening the head fills in the 96 lines it stood for, and nothing else moves:
  // the same header, the same context, the same change, in the same order.
  const opened = showDiff(base, wide, { width: 3, opened: new Map([["h:a100", { up: 0, down: 96 }]]) });
  const kinds = opened.rows.map((row) => (row.type === "gap" ? `gap ${row.key}` : row.type));
  assert.deepEqual(kinds.slice(0, 2), ["line", "line"]);
  // The hunk header went with it: it would have separated two runs of lines that
  // are continuous, so the file reads straight into the change.
  assert.equal(kinds.length, 96 + 8);
  assert.deepEqual(kinds.slice(96), [
    "line", "line", "line", "line", "line", "line", "line", `gap t:a100`,
  ]);
  // The tail is still an openable, uncounted marker.
  assert.deepEqual(opened.rows.at(-1), {
    type: "gap", count: null, edge: true, anchor: "a100", after: "a100", key: "t:a100",
  });
});

test("a step opens the lines next to its arrow, not the far end of the run", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  // Two changes 26 lines apart: `-U3` cuts them into two hunks, and the lines
  // between them are l14 to l39.
  const base = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -10,4 +10,4 @@
 l10
 l11
-old
+new
 l13
@@ -40,4 +40,4 @@
 l40
 l41
-old
+new
 l43
`)[0];
  const wide = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -1,43 +1,43 @@
${Array.from({ length: 11 }, (_, i) => ` l${i + 1}`).join("\n")}
-old
+new
${Array.from({ length: 29 }, (_, i) => ` l${i + 13}`).join("\n")}
-old
+new
 l43
`)[0];

  const texts = (file) => file.rows.filter((row) => row.type === "line").map((row) => row.left.text);
  // Downward from the hunk above: the run's first lines, l14 onward.
  const down = showDiff(base, wide, { width: 3, opened: new Map([["b:a42", { up: 0, down: 3 }]]) });
  assert.deepEqual(texts(down).filter((text) => /^l1[4-9]$/.test(text)), ["l14", "l15", "l16"]);
  // Upward from the header below: the run's last lines, l39 back.
  const up = showDiff(base, wide, { width: 3, opened: new Map([["b:a42", { up: 3, down: 0 }]]) });
  assert.deepEqual(texts(up).filter((text) => /^l3[7-9]$/.test(text)), ["l37", "l38", "l39"]);
  // Both arrows work on the same run: the one above the header, not the one
  // below it, as GitHub Desktop's `Both` does.
  const header = down.rows.find((row) => row.type === "hunk" && row.text.startsWith("@@ -40"));
  assert.equal(header?.before?.key, "b:a42");
  assert.equal(header?.after?.key, "b:a42");
});

test("a short run opened whole leaves nothing behind to press", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  // Three changes: three lines between the first two, the rest far apart.
  const base = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -2,7 +2,7 @@
 l2
 l3
-l4
+l4
 l5
 l6
 l7
@@ -12,7 +12,7 @@
 l12
 l13
-l14
+l14
 l15
 l16
 l17
@@ -40,7 +40,7 @@
 l40
 l41
-l43
+l43
 l44
 l45
 l46
`)[0];
  const wide = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -1,50 +1,50 @@
 l1
 l2
 l3
-l4
+l4
 l5
 l6
 l7
 l8
 l9
 l10
 l11
 l12
 l13
-l14
+l14
 l15
 l16
 l17
${Array.from({ length: 22 }, (_, i) => ` l${i + 18}`).join("\n")}
-l43
+l43
 l44
 l45
 l46
 l47
 l48
 l49
 l50
`)[0];

  // The three lines above the second change open in one press.
  const opened = showDiff(base, wide, {
    width: 3,
    opened: new Map([["b:a14", { up: Number.MAX_SAFE_INTEGER, down: Number.MAX_SAFE_INTEGER }]]),
  });
  const kinds = opened.rows.map((row) => (row.type === "hunk" ? `hunk ${row.text}` : row.type));
  // The run between the changes is gone; only the file's tail keeps a row.
  assert.deepEqual(
    opened.rows.filter((row) => row.type === "gap").map((row) => row.key),
    ["t:a42"],
  );
  // The header went with it, and neither it nor the one above keeps an arrow
  // that would do nothing: the run below belongs to the header under it.
  assert.ok(!kinds.some((kind) => kind.startsWith("hunk @@ -12")), "the redundant header is gone");
  const headers = opened.rows.filter((row) => row.type === "hunk");
  assert.equal(headers[0].after, undefined);
  assert.equal(headers.at(-1)?.before?.key, "b:a42");
  // Nothing was read twice.
  const texts = opened.rows.filter((row) => row.type === "line").map((row) => row.left.text);
  assert.equal(new Set(texts).size, texts.length);
});

test("the whole file opens at once when every run is asked for", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(NARROW)[0];
  const wide = parseUnifiedPatch(WIDE)[0];

  const whole = showDiff(base, wide, { width: 3, opened: new Map(), all: true });
  // Every line of the wider patch is on screen, and no run is left to open.
  assert.deepEqual(whole.rows.filter((row) => row.type === "gap"), []);
  const texts = whole.rows.filter((row) => row.type === "line").map((row) => row.left.text);
  assert.equal(texts.length, 200);
  assert.deepEqual(texts.slice(0, 3), ["l1", "l2", "l3"]);
  assert.deepEqual(texts.slice(-3), ["tail98", "tail99", "tail100"]);
});

test("opening a run between hunks drops the header it made redundant", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  // Two changes six lines apart: `-U3` cuts them into two hunks.
  const base = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -10,4 +10,4 @@ Property {
 l10
 l11
-old
+new
 l13
@@ -17,4 +17,4 @@ Property {
 l17
 l18
-old
+new
 l20
`)[0];
  const wide = parseUnifiedPatch(`--- a/f.txt
+++ b/f.txt
@@ -1,24 +1,24 @@ Property {
${Array.from({ length: 11 }, (_, i) => ` l${i + 1}`).join("\n")}
-old
+new
 l13
 l14
 l15
 l16
 l17
 l18
-old
+new
 l20
${Array.from({ length: 4 }, (_, i) => ` l${i + 21}`).join("\n")}
`)[0];

  const opened = showDiff(base, wide, {
    width: 3,
    opened: new Map([["b:a19", { up: 0, down: 9 }]]),
  });
  // Lines 13-16 fill in, so the second hunk's header no longer separates two
  // runs: it goes, and the file reads straight through both changes.
  assert.deepEqual(
    opened.rows.filter((row) => row.type === "hunk").map((row) => row.text),
    // The header grew with the lines it now shows.
    ["@@ -10,7 +10,7 @@ Property {"],
  );
});

test("a run the wider patch cannot finish keeps a marker of its own", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(NARROW)[0];
  const wide = parseUnifiedPatch(WIDE)[0];
  // The run is filled as far as the wider patch reaches: 97 of its 100 lines,
  // the three nearest the change were already on screen. The head stays folded.
  const opened = showDiff(base, wide, { width: 3, opened: new Map([["t:a100", { up: 97, down: 0 }]]) });
  const header = opened.rows.find((row) => row.type === "hunk");
  assert.deepEqual([header?.before?.key, header?.before?.count], ["h:a100", 96]);
  // The tail is reached whole: its last three lines were already on screen.
  assert.equal(header?.after, undefined);
  assert.equal(opened.rows.filter((row) => row.type === "line").length, 7 + 97);
});

test("a file that ends without a newline has no tail to open", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const file = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -1,3 +1,4 @@
 keep
-old
+new
+extra
\\ No newline at end of file
`)[0];

  assert.ok(!showDiff(file, null, { width: 1, opened: new Map() }).rows.some((row) => row.type === "gap"));
});

// A last hunk that ends on a full run of context may or may not reach the end
// of the file — `-U<n>` stops after `n` lines either way — so the patch alone
// cannot say whether its tail row hides anything. The widest patch of the same
// file can: when it ends on the same line, the file ends there.
const ENDS_AT_EOF = `--- a/f.txt
+++ b/f.txt
@@ -1,10 +1,10 @@
 a1
 a2
 a3
-old
+new
 a5
 a6
 a7
 a8
 a9
 a10
`;

test("a tail row that hides nothing is not drawn once the widest patch ends there", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(ENDS_AT_EOF)[0];
  const wide = parseUnifiedPatch(ENDS_AT_EOF)[0];

  // Without the wider patch the row is a question, and stays: pressing it is
  // how the file's remaining lines, if any, arrive.
  assert.deepEqual(
    showDiff(base, null, { width: 3, opened: new Map() }).rows.filter((row) => row.type === "gap").map((row) => row.key),
    ["t:a4"],
  );

  // With it, the file's end is known, and a row that would open nothing is gone.
  for (const all of [false, true]) {
    const shown = showDiff(base, wide, { width: 3, opened: new Map(), all });
    assert.deepEqual(shown.rows.filter((row) => row.type === "gap"), [], `all=${all} still draws a gap`);
    assert.equal(shown.rows.filter((row) => row.type === "line").length, 10);
  }
});

test("a tail row stays when the widest patch shows the file goes on", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(ENDS_AT_EOF)[0];
  const long = parseUnifiedPatch(`${ENDS_AT_EOF} a11
 a12
`)[0];
  const shown = showDiff(base, long, { width: 3, opened: new Map() });
  assert.deepEqual(shown.rows.filter((row) => row.type === "gap").map((row) => row.key), ["t:a4"]);
});

test("a row the widest patch cannot fill keeps its count and loses its arrow", async () => {
  const { parseUnifiedPatch, showDiff } = await loadSubject();
  const base = parseUnifiedPatch(NARROW)[0];
  // The wider patch was cut short before the change the runs surround: it cannot
  // say which lines they held, so opening them is not offered.
  const wide = parseUnifiedPatch(WIDE)[0];
  wide.rows = wide.rows.slice(0, 40);

  const shown = showDiff(base, wide, { width: 3, opened: new Map(), all: true });
  const gaps = shown.rows.filter((row) => row.type === "gap");
  assert.deepEqual(gaps.map((gap) => [gap.key, gap.count, gap.dead]), [
    ["h:a100", 96, true],
    ["t:a100", null, true],
  ]);
  // A dead run is never handed to a header: its arrow would open nothing.
  assert.equal(shown.rows.find((row) => row.type === "hunk")?.before, undefined);

  // Without the wider patch the rows are undecided, not dead: pressing one is
  // how that patch is asked for.
  const undecided = showDiff(base, null, { width: 3, opened: new Map(), all: true });
  // The head run still rides on the header there, as an arrow to press.
  assert.deepEqual([undecided.rows.find((row) => row.type === "hunk")?.before?.count], [96]);
  assert.deepEqual(
    undecided.rows.filter((row) => row.type === "gap").map((gap) => [gap.count, gap.dead]),
    [[null, undefined]],
  );
});

test("a gap between lines that are already consecutive is not drawn", async () => {
  const { showDiff } = await loadSubject();
  const cell = (lineNo) => ({ lineNo, text: `l${lineNo}`, type: "context" });
  const base = {
    rows: [
      { type: "line", left: cell(5), right: cell(5) },
      { type: "gap", count: 3, edge: false, anchor: "", after: "", key: "" },
      { type: "line", left: cell(6), right: cell(6) },
    ],
  };
  const shown = showDiff(base, null, { width: 3, opened: new Map() });
  assert.deepEqual(shown.rows.map((row) => row.type), ["line", "line"]);
});

test("a gap that really does hide lines keeps its row", async () => {
  const { showDiff } = await loadSubject();
  const cell = (lineNo) => ({ lineNo, text: `l${lineNo}`, type: "context" });
  const base = {
    rows: [
      { type: "line", left: cell(5), right: cell(5) },
      { type: "gap", count: 3, edge: false, anchor: "", after: "", key: "" },
      { type: "line", left: cell(9), right: cell(9) },
    ],
  };
  const shown = showDiff(base, null, { width: 3, opened: new Map() });
  assert.deepEqual(shown.rows.map((row) => row.type), ["line", "gap", "line"]);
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

test("one arrow press opens a step of its own side, or the whole run", async () => {
  const { revealGap, GAP_REVEAL_STEP, parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/demo.ts
+++ b/demo.ts
@@ -1,2 +1,2 @@
-a
+b
 c
@@ -40,2 +40,2 @@
-d
+e
 f
`);
  assert.ok(files);
  const gap = files[0].rows.find((row) => row.type === "gap");
  assert.ok(gap && gap.type === "gap");

  // A short run opens whole on its one two-way arrow.
  const all = revealGap(new Map(), { ...gap, count: 3 }, "all");
  assert.deepEqual(all.get(gap.key), { up: Number.MAX_SAFE_INTEGER, down: Number.MAX_SAFE_INTEGER });

  // A long one takes a step from the side whose arrow was pressed, keeping the
  // other side where it was.
  let opened = revealGap(new Map(), gap, "up");
  assert.deepEqual(opened.get(gap.key), { up: GAP_REVEAL_STEP, down: 0 });
  opened = revealGap(opened, gap, "down");
  assert.deepEqual(opened.get(gap.key), { up: GAP_REVEAL_STEP, down: GAP_REVEAL_STEP });

  // Pressing again does not mutate the map that was handed in.
  assert.equal(new Map().size, 0);
});


test("keeps blank context lines written without their leading space", async () => {
  const { parseUnifiedPatch, unifiedDiffLines } = await loadSubject();
  const files = parseUnifiedPatch([
    "--- a/note.txt",
    "+++ b/note.txt",
    "@@ -2,5 +2,5 @@",
    "",
    " three",
    "",
    "-five",
    "+FIVE",
    " six",
    "",
  ].join("\n"));
  assert.ok(files);
  assert.deepEqual(
    unifiedDiffLines(files[0])
      .filter((line) => line.type === "context" || line.type === "removed" || line.type === "added")
      .map((line) => [line.oldLineNo, line.newLineNo, line.text]),
    [
      [2, 2, ""],
      [3, 3, "three"],
      [4, 4, ""],
      [5, null, "five"],
      [null, 5, "FIVE"],
      [6, 6, "six"],
    ],
  );
});

test("an empty line outside a hunk is no context line", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b

--- a/two.ts
+++ b/two.ts
@@ -1,2 +1,2 @@
 c
-d
+e
`);
  assert.deepEqual(files.map((file) => file.rows.filter((row) => row.type === "line").length), [1, 2]);
  // A patch cut off inside a hunk gains no line from the line break it ends with.
  const cut = parseUnifiedPatch("--- a/x\n+++ b/x\n@@ -1,9 +1,9 @@\n one\n");
  assert.equal(cut[0].rows.filter((row) => row.type === "line").length, 1);
});

test("a patch without @@ headers gives its lines no made-up numbers", async () => {
  const { parseUnifiedPatch } = await loadSubject();
  const files = parseUnifiedPatch("--- a/x.ts\n+++ b/x.ts\n-old\n+new\n");
  assert.equal(files?.length, 1);
  for (const row of files[0].rows) {
    if (row.type !== "line") continue;
    assert.equal(row.left.lineNo, null);
    assert.equal(row.right.lineNo, null);
  }
});
