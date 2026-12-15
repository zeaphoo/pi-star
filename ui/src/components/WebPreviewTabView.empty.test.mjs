import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { WebPreviewTabView } = await jiti.import("./WebPreviewTabView.tsx");

const h = React.createElement;
const noop = () => {};
const tab = { id: "web:new", kind: "web", title: "", url: "", device: "fit", mode: "auto" };

function render(suggestions) {
  return renderToStaticMarkup(h(I18nProvider, null, h(WebPreviewTabView, {
    root: "/tmp/proj", tab, isMobile: false, suggestions, onChange: noop,
  })));
}

test("a blank web tab offers the detected addresses under its own address bar", () => {
  const html = render(["http://localhost:5173/", "http://127.0.0.1:3000/"]);
  // The tab opens empty: the URL bar is still the place to type, and the body
  // lists what discovery already found so the first page is one click away.
  assert.match(html, /<input[^>]*class="preview-url"/);
  assert.match(html, /<p class="preview-empty-title">No page open yet<\/p>/);
  const suggestions = [...html.matchAll(/<button[^>]*class="preview-suggestion"[^>]*>([^<]*)<\/button>/g)]
    .map((match) => match[1]);
  assert.deepEqual(suggestions, ["http://localhost:5173/", "http://127.0.0.1:3000/"]);
});

test("a blank web tab with nothing detected shows only the hint", () => {
  const html = render([]);
  assert.match(html, /<p class="preview-empty-hint">/);
  assert.doesNotMatch(html, /preview-suggestions/);
});
