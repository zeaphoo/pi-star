import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { FileStatusIcon } = await jiti.import("./FileStatusIcon.tsx");
const { fileStatusColor, fileStatusMessageKey } = await jiti.import("@/lib/file-status");

function render(props) {
  return renderToStaticMarkup(React.createElement(FileStatusIcon, props));
}

// One glyph per status, the same in every list that names a changed file —
// GitHub Desktop's dot/plus/minus/arrow, never the `M`/`A`/`D` letters that
// `git status --short` uses and that only a Git user can read.

test("added and untracked draw a plus", () => {
  for (const status of ["added", "untracked"]) {
    const html = render({ status });
    assert.match(html, /M8 4\.6v6\.8M4\.6 8h6\.8/, `${status} has no plus`);
    assert.match(html, /var\(--file-status-added\)/, `${status} takes the added colour`);
  }
});

test("modified draws a filled dot", () => {
  const html = render({ status: "modified" });
  assert.match(html, /<circle cx="8" cy="8" r="2\.4" fill="currentColor"/);
  assert.match(html, /var\(--file-status-modified\)/);
});

test("deleted draws a minus", () => {
  const html = render({ status: "deleted" });
  assert.match(html, /M4\.6 8h6\.8/);
  assert.doesNotMatch(html, /M8 4\.6v6\.8/, "a minus, not a plus");
  assert.match(html, /var\(--file-status-deleted\)/);
});

test("renamed and copied draw an arrow", () => {
  for (const status of ["renamed", "copied"]) {
    const html = render({ status });
    assert.match(html, /M4\.6 8h6\.8M8\.9 5\.6 11\.4 8l-2\.5 2\.4/, `${status} has no arrow`);
    assert.match(html, /var\(--file-status-renamed\)/, `${status} takes the rename colour`);
  }
});

test("conflict draws an exclamation", () => {
  const html = render({ status: "conflict" });
  assert.match(html, /M8 4\.6v4\.2/);
  assert.match(html, /cy="11\.1"/);
  assert.match(html, /var\(--file-status-conflict\)/);
});

test("no status renders a letter", () => {
  for (const status of ["modified", "added", "deleted", "renamed", "untracked", "conflict"]) {
    const html = render({ status });
    assert.doesNotMatch(html, />[MADRTUC]<\/span>/, `${status} still shows a letter`);
  }
});

test("an unknown status reads as modified", () => {
  assert.equal(fileStatusColor("weird"), "var(--file-status-modified)");
  assert.equal(fileStatusMessageKey("weird"), "files.modified");
});

test("a named status carries its own name on the wrapper", () => {
  const html = render({ status: "deleted", title: "Deleted" });
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="Deleted"/);
  assert.match(html, /title="Deleted"/);
  // Without a name there is no wrapper to announce.
  assert.doesNotMatch(render({ status: "deleted" }), /role="img"/);
});
