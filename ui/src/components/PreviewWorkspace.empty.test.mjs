import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { PreviewWorkspace } = await jiti.import("./PreviewWorkspace.tsx");

const h = React.createElement;
const noop = () => {};
const root = "/tmp/proj";
const state = { projectKey: root, root, tabs: [], activeTabId: null, history: [] };

function render() {
  return renderToStaticMarkup(h(I18nProvider, null, h(PreviewWorkspace, {
    root, projectKey: root, state, active: true, isMobile: false, onChange: noop,
  })));
}

/** The markup of one `.preview-empty-card` button. */
function card(html, title) {
  const cards = html.match(/<button[^>]*class="preview-empty-card"[^>]*>[\s\S]*?<\/button>/g) ?? [];
  const found = cards.find((entry) => entry.includes(`>${title}</span>`));
  assert.ok(found, `no card titled ${title}`);
  return found;
}

test("the empty state offers web, SQLite, data files and logs as parallel clickable cards", () => {
  const html = render();
  assert.equal((html.match(/class="preview-empty-card"/g) ?? []).length, 4);
  // The four cards, plus the Local services Rescan button: no URL field to
  // fill and no hidden form under them.
  assert.equal((html.match(/<button/g) ?? []).length, 5);
  assert.doesNotMatch(html, /preview-url/);
  // Process discovery is visible even when it has nothing to list yet.
  assert.match(html, /class="preview-suggestions"/);
  assert.match(html, /No local HTTP services found yet/);
  assert.match(html, /class="preview-suggestions-rescan"/);
  // Both cards are the `+` menu's kinds, named the same way.
  const web = card(html, "Web preview");
  const sqlite = card(html, "SQLite database");
  const data = card(html, "Data file");
  const logs = card(html, "Log viewer");
  assert.match(web, /class="preview-empty-card-hint"/);
  assert.doesNotMatch(web, /SQLite/);
  assert.match(sqlite, /class="preview-empty-card-hint"/);
  assert.doesNotMatch(sqlite, /preview-url/);
  assert.match(data, /class="preview-empty-card-hint"/);
  assert.doesNotMatch(data, /preview-url/);
  assert.match(logs, /class="preview-empty-card-hint"/);
  assert.doesNotMatch(logs, /preview-url/);
  // The old stacked globe icon is gone: the cards carry the kind icons.
  assert.doesNotMatch(html, /preview-empty-icon/);
});
