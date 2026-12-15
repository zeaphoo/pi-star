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

/** The markup of one `.preview-empty-card` section. */
function card(html, title) {
  const cards = html.match(/<section class="preview-empty-card">[\s\S]*?<\/section>/g) ?? [];
  const found = cards.find((entry) => entry.includes(`>${title}</p>`));
  assert.ok(found, `no card titled ${title}`);
  return found;
}

test("the empty state offers web and SQLite as two parallel cards", () => {
  const html = render();
  assert.equal((html.match(/class="preview-empty-card"/g) ?? []).length, 2);
  // Both cards are the `+` menu's kinds, named the same way, side by side in
  // one grid — not a URL field with a stray button under it.
  const web = card(html, "Web preview");
  const sqlite = card(html, "SQLite database");
  assert.match(web, /<input[^>]*class="preview-url"/);
  assert.match(web, /<button type="submit" class="preview-open"[^>]*>Open<\/button>/);
  assert.doesNotMatch(web, /SQLite/);
  assert.match(sqlite, /class="preview-open preview-empty-sqlite"[^>]*>Browse SQLite databases<\/button>/);
  assert.doesNotMatch(sqlite, /preview-url/);
  // The old stacked globe icon is gone: the cards carry the kind icons.
  assert.doesNotMatch(html, /preview-empty-icon/);
});
