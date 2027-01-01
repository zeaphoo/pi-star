import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("line numbers and diff markers stay out of text selections and copied code", async () => {
  const css = await read("./globals.css");
  const rule = css.match(/\/\* Line numbers, diff markers and editor gutters[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(rule, "the shared non-selectable gutter rule exists");
  for (const selector of [".code-gutter", ".file-diff-split-gutter", ".cm-gutters", ".dataset-source-lineno", "span.linenumber"]) {
    assert.ok(rule.includes(selector), `${selector} is covered (including WebKit)`);
  }
  assert.match(rule, /-webkit-user-select: none;/);
  assert.match(rule, /user-select: none;/);
  assert.match(css, /\.code-gutter::selection,[\s\S]*?background: transparent;/);

  // Every renderer's gutter cells carry the shared class or are covered by CSS.
  const fileViewer = await read("../components/FileViewer.tsx");
  assert.match(fileViewer, /<span aria-hidden="true" className="code-gutter" style=\{lineNumberStyle\}>/);
  const gitDiff = await read("../components/GitDiffView.tsx");
  assert.equal(gitDiff.match(/className="code-gutter"/g)?.length, 3, "old number, new number and the +/- sign");
  const patchDiff = await read("../components/PatchDiffView.tsx");
  assert.equal(patchDiff.match(/className="code-gutter"/g)?.length, 3, "line number, marker and raw patch line number");
});
