import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { LogLineText, LogPreviewTabView } = await jiti.import("./LogPreviewTabView.tsx");

const h = React.createElement;
const noop = () => {};

function renderWithI18n(node) {
  return renderToStaticMarkup(h(I18nProvider, null, node));
}

test("a blank log tab renders the source picker and manual path input", () => {
  const html = renderWithI18n(h(LogPreviewTabView, {
    root: "/tmp/proj",
    tab: { id: "log:new", kind: "log", title: "", source: "" },
    active: true,
    onChange: noop,
  }));
  assert.match(html, /Choose a log source/);
  assert.match(html, /Task runs/);
  assert.match(html, /Log files/);
  assert.match(html, /aria-label="Log file path"/);
  assert.match(html, /placeholder="logs\/app.log"/);
  assert.match(html, /Reload sources/);
  assert.match(html, /No \.log files found/);
});

test("a selected log source shows the toolbar, scope note and empty state", () => {
  const html = renderWithI18n(h(LogPreviewTabView, {
    root: "/tmp/proj",
    tab: { id: "log:file:logs/app.log", kind: "log", title: "app.log", source: "file", path: "logs/app.log" },
    active: true,
    onChange: noop,
  }));
  assert.match(html, /aria-label="Search loaded log lines"/);
  assert.match(html, /aria-label="Log level"/);
  assert.match(html, /All levels/);
  assert.match(html, /aria-label="Follow"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Change source/);
  assert.match(html, /max 2000 retained/);
  assert.match(html, /No log lines yet/);
});

test("log line text renders URL and path:line links only with callbacks, plus search marks", () => {
  const text = "see http://localhost:5173/demo and src/app.ts:12:3 error";
  const errorStart = text.indexOf("error");
  const row = {
    id: 1,
    text,
    level: "info",
    matches: [{ start: errorStart, end: errorStart + 5 }],
  };
  const linked = renderWithI18n(h(LogLineText, {
    row,
    onOpenFile: noop,
    onOpenPreview: noop,
  }));
  assert.match(linked, /aria-label="Open preview http:\/\/localhost:5173\/demo"/);
  assert.match(linked, /aria-label="Open src\/app\.ts at line 12"/);
  assert.match(linked, /<mark class="log-match">error<\/mark>/);

  const plain = renderWithI18n(h(LogLineText, { row }));
  assert.doesNotMatch(plain, /<button/);
  assert.match(plain, /http:\/\/localhost:5173\/demo/);
  assert.match(plain, /src\/app\.ts:12:3/);
});
