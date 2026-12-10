import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const cssSource = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SplitDiffView } = await jiti.import("./SplitDiffView.tsx");
const { parseUnifiedPatch, showDiff } = await jiti.import("@/lib/patch.ts");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function fileOf(lines) {
  const files = parseUnifiedPatch(lines.join("\n"));
  assert.ok(files, "the patch parses");
  return files[0];
}

/** The file as a diff view shows it: short runs folded into the headers. */
function shown(file) {
  return showDiff(file, null, { width: 3, opened: new Map() });
}

function render(file, props = {}) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(SplitDiffView, {
      file,
      language: "text",
      lineNumberStyle: {},
      ...props,
    })),
  );
}

test("the old and new sides render side by side with their own line numbers", () => {
  const file = fileOf([
    "--- a/old.ts",
    "+++ b/new.ts",
    "@@ -1,2 +1,2 @@",
    " same",
    "-old",
    "+new",
    "@@ -10,1 +10,1 @@",
    "-x",
    "+y",
  ]);
  const html = render(shown(file), { columnHeaders: { left: "old.ts", right: "new.ts" }, onExpandContext() {} });

  assert.match(html, /class="file-diff-split"/);
  assert.match(html, /class="file-diff-split-columns"/);
  assert.match(html, /title="old.ts"/);
  assert.match(html, /title="new.ts"/);
  // A paired row: the removed cell on the left, the added one on the right.
  assert.match(html, /class="file-diff-split-cell is-left is-removed"/);
  assert.match(html, /class="file-diff-split-cell is-right is-added"/);
  assert.match(html, /class="file-diff-split-number"[^>]*>2<\/span>/);
  // The `-`/`+` sign stays, inside the gutter column the number sits in.
  assert.match(html, /class="file-diff-split-gutter"[^>]*><span class="file-diff-split-number"/);
  assert.match(html, /class="file-diff-split-marker">-<\/span>/);
  assert.match(html, /class="file-diff-split-marker">\+<\/span>/);
  // A banner row spans both columns: the gutter keeps running through it, with
  // the button in that cell, and the `@@` line on the light band beside it. The
  // seven lines between the hunks are short enough to open in one press, so the
  // header carries the run instead of rows of its own.
  assert.match(html, /class="diff-expand-row"/);
  assert.match(html, /class="diff-expand-cell" data-diff-hunk="b:a10"/);
  assert.match(html, /class="diff-hunk-text" title="@@ -1,2 \+1,2 @@">@@ -1,2 \+1,2 @@/);
});

test("a changed row's gutter carries the row's own tint", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
  ]);
  const html = render(shown(file));

  // The whole gutter column wears the row's tint, not just the number.
  assert.match(html, /class="file-diff-split-gutter" style="background:rgba\(240, 60, 60, 0\.18\)"/);
  assert.match(html, /class="file-diff-split-gutter" style="background:rgba\(0, 200, 80, 0\.16\)"/);
});

// A wrapped line makes its row several line boxes tall. The number column must
// span that row instead of shrinking to one line, which cut the gutter into
// bands with gaps between them; the number still sits on the first line.
// Unchanged lines are washed as GitHub Desktop washes them, so a diff reads as
// a block of code with its changes picked out; the changed rows are tinted and
// the half of a row a side does not have stays solid gray.
test("unchanged rows are washed, changed rows tinted, missing halves gray", () => {
  const rule = (name) => cssSource.match(new RegExp(`\\.file-diff-split-cell\\.is-${name} \\{[^}]*\\}`))?.[0] ?? "";
  assert.match(rule("context"), /background: var\(--bg-subtle\)/);
  assert.match(rule("added"), /background: rgba\(0, 200, 80/);
  assert.match(rule("removed"), /background: rgba\(240, 60, 60/);
  assert.match(rule("empty"), /background: var\(--bg-panel\)/);
});

test("the number column spans the row a wrapped line made tall", () => {
  const rule = cssSource.match(/\.file-diff-split-cell \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /align-items: stretch/);
  assert.doesNotMatch(rule, /align-items: flex-start/);
});

// A run of unchanged lines is offered from the `@@` headers either side of it,
// its arrows in that header's own gutter cell, as GitHub Desktop draws them: the
// file's head opens upward alone, a short run opens whole in one press, and a
// longer one a step at a time from each end. None shows how many lines it hides
// as text.
test("the file's head opens upward alone", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -20,1 +20,1 @@",
    "-old",
    "+new",
  ]);
  const html = render(shown(file), { onExpandContext() {} });

  // One row, one arrow, however long the run above it is.
  assert.equal((html.match(/class="diff-expand-row"/g) ?? []).length, 1);
  assert.match(html, /class="diff-expand-cell" data-diff-hunk="h:a20"/);
  assert.equal((html.match(/class="diff-gap-step"/g) ?? []).length, 1);
  // The count lives in the title, not in the row.
  assert.match(html, /title="19 unchanged lines · Show 20 more lines above"/);
});

test("a short run between hunks is offered once, whole", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
    "@@ -12,1 +12,1 @@",
    "-again",
    "+changed",
  ]);
  const html = render(shown(file), { onExpandContext() {} });

  // Ten lines either way, so one button opens the run in one press and it rides
  // on the header below alone: two banners, one button between them.
  assert.equal((html.match(/class="diff-expand-row"/g) ?? []).length, 2);
  assert.equal((html.match(/class="diff-gap-step"/g) ?? []).length, 1);
  assert.match(html, /title="10 unchanged lines · Show more context"/);
});

test("a long run gets a step from each end, the header in the middle both", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,1 +1,1 @@",
    "-a",
    "+b",
    "@@ -60,1 +60,1 @@",
    "-c",
    "+d",
    "@@ -120,1 +120,1 @@",
    "-e",
    "+f",
  ]);
  const html = render(shown(file), { onExpandContext() {} });

  // A header owns the run above it: a long run is opened from both ends, the
  // downward arrow taking the lines next to the hunk above and the upward one
  // the lines next to the header. The file's first header opens nothing, and the
  // header under each run carries its two arrows.
  assert.equal((html.match(/class="diff-expand-row"/g) ?? []).length, 3);
  assert.equal((html.match(/class="diff-gap-step"/g) ?? []).length, 4);
  assert.match(html, /title="58 unchanged lines · Show 20 more lines below"/);
  assert.match(html, /title="58 unchanged lines · Show 20 more lines above"/);
  assert.match(html, /title="59 unchanged lines · Show 20 more lines below"/);
  assert.match(html, /title="59 unchanged lines · Show 20 more lines above"/);
  assert.doesNotMatch(html, /unchanged lines</);
});

test("the run at the file's tail is a row of its own with one arrow down", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,8 +1,8 @@",
    " w",
    " x",
    "-a",
    "+b",
    " y",
    " z",
    " u",
    " v",
  ]);
  const html = render(shown(file), { onExpandContext() {} });

  assert.equal((html.match(/class="diff-expand-row"/g) ?? []).length, 2);
  assert.match(html, /class="diff-expand-row" data-diff-gap="t:a3"/);
  assert.equal((html.match(/class="diff-gap-step"/g) ?? []).length, 1);
  assert.match(html, /title="Show 20 more lines below"/);
});

test("an unpaired addition leaves the other side as an empty cell", () => {
  const file = fileOf([
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,2 +1,3 @@",
    " same",
    "-old",
    "+new",
    "+extra",
  ]);
  const html = render(shown(file));
  assert.match(html, /class="file-diff-split-cell is-left is-empty"/);
  assert.match(html, /class="file-diff-split-cell is-right is-added"/);
  // No gap handler: the band is a plain row, with no arrows to press.
  assert.doesNotMatch(html, /class="diff-gap-step"/);
});
