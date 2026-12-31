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

function render(suggestions, extra = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(WebPreviewTabView, {
    root: "/tmp/proj", tab, isMobile: false, active: true, captureHost: "main", suggestions, onChange: noop, ...extra,
  })));
}

test("a blank web tab offers the detected addresses under its own address bar", () => {
  const html = render([
    { url: "http://localhost:5173/", source: "text" },
    { url: "http://127.0.0.1:3000/", source: "process", processName: "node", status: 200 },
  ]);
  // The tab opens empty: the URL bar is still the place to type, and the body
  // lists what discovery already found so the first page is one click away.
  assert.match(html, /<input[^>]*class="preview-url"/);
  assert.match(html, /<p class="preview-empty-title">No page open yet<\/p>/);
  const suggestions = [...html.matchAll(/<span class="preview-suggestion-url">([^<]*)<\/span>/g)]
    .map((match) => match[1]);
  assert.deepEqual(suggestions, ["http://localhost:5173/", "http://127.0.0.1:3000/"]);
  assert.match(html, /class="preview-suggestion-meta">node<\/span>/);
  assert.match(html, /class="preview-suggestion-status" data-tone="ok">200<\/span>/);
});

test("a blank web tab with nothing detected shows only the hint", () => {
  const html = render([]);
  assert.match(html, /<p class="preview-empty-hint">/);
  assert.doesNotMatch(html, /preview-suggestions/);
});

test("the Web preview bar exposes Local services with scan status and rescan", () => {
  const html = render([], { scanState: "scanning", onRescan: noop });
  assert.match(html, /aria-label="Local services"/);
  assert.match(html, /class="preview-suggestions-empty" role="status">Scanning local HTTP services…<\/p>/);
  assert.match(html, /class="preview-suggestions-rescan"[^>]*disabled=""/);
});

