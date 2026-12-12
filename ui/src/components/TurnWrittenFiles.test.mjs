import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { TurnWrittenFiles } = await jiti.import("./TurnWrittenFiles.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TurnWrittenFiles, props)),
  );
}

test("renders a button per file showing the basename and full path", () => {
  const html = render({
    files: [{ filePath: "/abs/out/report.html" }, { filePath: "/abs/out/data.json" }],
    onOpenFile() {},
  });
  assert.match(html, /<button/);
  assert.match(html, /report\.html/);
  assert.match(html, /data\.json/);
  assert.match(html, /title="\/abs\/out\/report\.html"/);
  assert.match(html, /title="\/abs\/out\/data\.json"/);
});

test("renders nothing when no files were written", () => {
  assert.equal(render({ files: [], onOpenFile() {} }), "");
});

test("the files sit in a labelled block with an artifacts shortcut", () => {
  const html = render({
    files: [{ filePath: "/abs/out/report.html" }],
    onOpenFile() {},
    onOpenArtifacts() {},
  });
  assert.match(html, /Files changed/);
  assert.match(html, /Artifacts/);
  assert.match(html, /title="Show artifacts"/);

  const withoutShortcut = render({ files: [{ filePath: "/abs/out/report.html" }], onOpenFile() {} });
  assert.doesNotMatch(withoutShortcut, /title="Show artifacts"/);
});

test("a written file that no longer exists is marked deleted and disabled", () => {
  const html = render({
    files: [{ filePath: "/abs/out/report.html" }],
    missingPaths: new Set(["/abs/out/report.html"]),
    onOpenFile() {},
  });
  assert.match(html, /disabled=""/);
  assert.match(html, /Deleted/);
  assert.match(html, /line-through/);
});
