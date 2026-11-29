import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { emptyDockState } = await jiti.import("@/lib/dock-state");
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
