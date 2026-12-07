import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { DiffOptionsMenu } = await jiti.import("./DiffOptionsMenu.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const source = await readFile(new URL("./DiffOptionsMenu.tsx", import.meta.url), "utf8");

test("the trigger opens a Diff Options dialog", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(DiffOptionsMenu)));
  assert.match(html, /aria-haspopup="dialog"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-label="Diff options"/);
});

test("the panel offers whitespace hiding and Unified/Split, and saves each change", () => {
  for (const key of ["diff.options", "diff.whitespace", "diff.hideWhitespace", "diff.hideWhitespaceNote", "diff.display", "diff.unified", "diff.split"]) {
    assert.ok(source.includes(`t("${key}")`), key);
  }
  assert.match(source, /onChange=\{\(event\) => update\(\{ hideWhitespace: event\.target\.checked \}\)\}/);
  assert.match(source, /onChange=\{\(\) => update\(\{ display: "unified" \}\)\}/);
  assert.match(source, /onChange=\{\(\) => update\(\{ display: "split" \}\)\}/);
  assert.match(source, /setDiffOptions\(\{ display, hideWhitespace, \.\.\.next \}\)/);
});
