import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { addDockView, emptyDockState } = await jiti.import("@/lib/dock-state");
const { RightDock } = await jiti.import("./RightDock.tsx");

const h = React.createElement;
const noop = () => {};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(RightDock, {
    context: { projectKey: "/work/app", root: "/work/app" },
    state: emptyDockState(),
    active: false,
    isMobile: false,
    codeRoot: "/work/app",
    gitRoot: "/work/app",
    defaultCwd: "/work/app",
    projectName: "app",
    refreshKey: 0,
    expanded: false,
    onChange: noop,
    onToggleExpanded: noop,
    onClose: noop,
    ...props,
  })));
}

test("the dock header names the project the workbench belongs to", () => {
  const html = render({ projectContextNode: h("span", { className: "project-context-stub" }, "app") });
  assert.match(html, /class="dock-header-project"><span class="project-context-stub">app<\/span>/);
  assert.doesNotMatch(html, /class="dock-header-title">Dock</);
});

test("without a project the dock keeps its generic title", () => {
  const html = render({ projectContextNode: null });
  assert.match(html, /class="dock-header-title">Dock</);
});

test("the dock offers a Preview view with its own workspace", () => {
  const empty = render();
  assert.match(empty, /data-dock-add="preview"/);
  assert.match(empty, /Add Preview view/);

  const state = addDockView(emptyDockState(), "preview", "row", { projectKey: "/work/app", root: "/work/app" });
  const html = render({ state, active: true });
  assert.match(html, /data-dock-view="preview"/);
  assert.match(html, /class="dock-leaf-title"[^>]*>Preview</);
  // The preview leaf opens on the same three-card empty state as the main view.
  assert.match(html, /class="preview-empty-cards"/);
  assert.equal((html.match(/class="preview-empty-card"/g) ?? []).length, 3);
});
