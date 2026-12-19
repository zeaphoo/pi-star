import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { projectContextOf } = await jiti.import("@/lib/project-context");
const { ProjectContextBar } = await jiti.import("./ProjectContextBar.tsx");

const h = React.createElement;
const noop = () => {};

function context(extra = {}) {
  return projectContextOf({
    projectKey: "/work/app",
    projectRoot: "/work/app",
    cwd: "/work/app-feature/packages/web",
    branch: "feat/login",
    worktreePath: "/work/app-feature",
    worktrees: [
      { path: "/work/app", branch: "main", isMain: true },
      { path: "/work/app-feature", branch: "feat/login", isMain: false },
    ],
    ...extra,
  });
}

function render(value, props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(ProjectContextBar, {
    context: value,
    isMobile: false,
    onRevealInSidebar: noop,
    onOpenWorktree: noop,
    ...props,
  })));
}

test("the row names the project and its checkout, and says what a click does", () => {
  const html = render(context());
  assert.match(html, /class="project-context project-context-bar"/);
  assert.match(html, />app</);
  assert.match(html, /feat\/login/);
  assert.match(html, /aria-label="Current project app · feat\/login"/);
  assert.match(html, /aria-haspopup="menu"/);
  assert.match(html, /aria-expanded="false"/);
  // The tooltip carries the project and checkout paths, and the cwd inside it.
  assert.match(html, /title="\/work\/app[\s\S]*\/work\/app-feature[\s\S]*packages\/web"/);
});

test("a main checkout has no checkout chip; the dock variant is the header's title", () => {
  const main = render(context({ worktreePath: "/work/app", cwd: "/work/app" }));
  assert.doesNotMatch(main, /project-context-worktree/);
  assert.match(main, /aria-label="Current project app"/);

  const dock = render(context(), { variant: "dock" });
  assert.match(dock, /class="project-context project-context-dock"/);
  assert.match(dock, /aria-label="Current project app · feat\/login"/);

  const inline = render(context(), { variant: "inline" });
  assert.match(inline, /class="project-context project-context-inline"/);
  assert.match(inline, />app</, "the inline toolbar row names the project too");

  const colored = render(context({ projectColor: "teal" }));
  assert.match(colored, /class="project-context-name" data-project-color="teal">app</);
});
