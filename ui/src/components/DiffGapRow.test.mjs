import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { DiffGapRow } = await jiti.import("./DiffGapRow.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const gap = { type: "gap", count: 7, edge: false, anchor: "a9", after: "a5", key: "b:a9" };

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(DiffGapRow, props)),
  );
}

test("a run that can be opened is an arrow to press", () => {
  const html = render({ gap, onReveal() {} });
  assert.match(html, /data-gap-key="b:a9"/);
});

test("a run the widest patch cannot reach is a count, not an arrow", () => {
  // The row still says what is missing; what it does not do is offer a button
  // that would print no line, which is what a diff that will not open looked like.
  const html = render({ gap: { ...gap, dead: true }, onReveal() {} });
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /unchanged lines/);
});

test("a view that cannot expand says the same thing without a button", () => {
  const html = render({ gap });
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /unchanged lines/);
});
