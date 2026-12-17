import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("./SessionArtifactsPane.tsx", import.meta.url), "utf8");

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { EMPTY_ARTIFACT_PANE, SessionArtifactsPane } = await jiti.import("./SessionArtifactsPane.tsx");

const h = React.createElement;
const noop = () => {};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(SessionArtifactsPane, {
    sessionId: "s1",
    cwd: "/work/app",
    artifacts: [],
    scanning: false,
    pane: EMPTY_ARTIFACT_PANE,
    onChange: noop,
    onOpenFile: noop,
    onOpenInCode: noop,
    onOpenCodeView: noop,
    onViewerStateChange: noop,
    onClose: noop,
    ...props,
  })));
}

test("the artifacts pane lists what the session wrote, with its count and path", () => {
  const html = render({
    artifacts: [
      { filePath: "/work/app/src/a.ts", relativePath: "src/a.ts", lastWriteAt: Date.now(), writes: 2 },
      { filePath: "/work/app/docs/spec.md", relativePath: "docs/spec.md", writes: 1 },
    ],
  });
  assert.match(html, /id="session-artifacts"/);
  assert.match(html, /class="artifacts-count"[^>]*>2</);
  assert.match(html, />a\.ts</);
  assert.match(html, />src\/a\.ts</);
  assert.match(html, />spec\.md</);
  assert.match(html, />docs\/spec\.md</);
  // The first tab is the artifacts list, marked as the current view.
  assert.match(html, /class="artifacts-home is-active"/);
});

test("an empty session says so, and a scan in progress says that", () => {
  const empty = render();
  assert.match(empty, /No artifacts in this session/);
  assert.match(empty, /Files the agent writes or edits appear here\./);
  assert.match(empty, /Open Code view/);

  const scanning = render({ scanning: true });
  assert.match(scanning, /Scanning history…/);
});

test("the open file tab replaces the list and can go back to it", () => {
  const html = render({
    pane: {
      tabs: [{ id: "file:/work/app/src/a.ts", filePath: "/work/app/src/a.ts", label: "a.ts", sourceSessionId: "s1" }],
      activeTabId: "file:/work/app/src/a.ts",
    },
  });
  assert.doesNotMatch(html, /class="artifacts-home is-active"/);
  assert.match(html, /role="tab"/);
  assert.match(html, />a\.ts</);
  // The list and the file viewers both stay mounted; switching only toggles
  // display, so going back never reloads a viewer.
  assert.match(source, /style=\{showList \? undefined : \{ display: "none" \}\}/);
  assert.match(source, /const visible = !showList && tab\.id === pane\.activeTabId;/);
});

test("crowded artifact tabs scroll, and Open in Code lives in the viewer toolbar", () => {
  const html = render({
    pane: {
      tabs: [{ id: "file:/work/app/src/a.ts", filePath: "/work/app/src/a.ts", label: "a.ts", sourceSessionId: "s1" }],
      activeTabId: "file:/work/app/src/a.ts",
    },
  });
  // TabBar's chevrons and scroll shell: many open artifacts stay reachable.
  assert.match(html, /class="tabbar-scroll-shell"/);
  assert.match(html, /aria-label="Scroll tabs left"/);
  assert.match(html, /aria-label="Scroll tabs right"/);
  // The pane header only keeps Close; Open in Code moved into the file viewer.
  assert.equal(html.match(/class="artifacts-header-button"/g)?.length, 1);
  assert.match(source, /<TabBar[\s\S]{0,400}scrollControls/);
  assert.match(source, /<FileViewer[\s\S]{0,1600}onOpenInCode=\{tab\.filePath/);
  assert.doesNotMatch(source, /artifacts-header-button[\s\S]{0,200}onOpenInCode/);
});

test("a missing artifact is marked deleted and cannot be opened", () => {
  const html = render({
    artifacts: [{ filePath: "/work/app/gone.ts", relativePath: "gone.ts", writes: 1 }],
    missingPaths: new Set(["/work/app/gone.ts"]),
  });
  assert.match(html, /class="artifacts-row is-deleted"/);
  assert.match(html, /Deleted/);
  assert.match(html, /disabled=""/);
});
