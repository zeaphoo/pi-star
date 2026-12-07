import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SplitDiffView } = await jiti.import("./SplitDiffView.tsx");
const { parseUnifiedPatch } = await jiti.import("@/lib/patch.ts");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function fileOf(lines) {
  const files = parseUnifiedPatch(lines.join("\n"));
  assert.ok(files, "the patch parses");
  return files[0];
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
  const html = render(file, { columnHeaders: { left: "old.ts", right: "new.ts" }, onExpandContext() {} });

  assert.match(html, /class="file-diff-split"/);
  assert.match(html, /class="file-diff-split-columns"/);
  assert.match(html, /title="old.ts"/);
  assert.match(html, /title="new.ts"/);
  // A paired row: the removed cell on the left, the added one on the right.
  assert.match(html, /class="file-diff-split-cell is-left is-removed"/);
  assert.match(html, /class="file-diff-split-cell is-right is-added"/);
  assert.match(html, /class="file-diff-split-number"[^>]*>2<\/span>/);
  assert.match(html, /class="file-diff-split-marker">-<\/span>/);
  assert.match(html, /class="file-diff-split-marker">\+<\/span>/);
  // Hunk headers and the gap span both columns; the gap is the expand button.
  assert.match(html, /class="file-diff-split-hunk">@@ -1,2 \+1,2 @@/);
  assert.match(html, /class="file-diff-split-gap is-button"/);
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
  const html = render(file);
  assert.match(html, /class="file-diff-split-cell is-left is-empty"/);
  assert.match(html, /class="file-diff-split-cell is-right is-added"/);
  // No gap handler: the marker is a plain row, not a button.
  assert.doesNotMatch(html, /file-diff-split-gap is-button/);
});
