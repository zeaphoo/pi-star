import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./file-links.ts");
}

test("opens local files for plain, Command, and Ctrl left clicks", async () => {
  const { shouldOpenLocalFileInApp } = await loadSubject();
  const click = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  assert.equal(shouldOpenLocalFileInApp(click), true);
  assert.equal(shouldOpenLocalFileInApp({ ...click, metaKey: true }), true);
  assert.equal(shouldOpenLocalFileInApp({ ...click, ctrlKey: true }), true);
});

test("leaves secondary modified and non-left clicks to the browser", async () => {
  const { shouldOpenLocalFileInApp } = await loadSubject();
  const click = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  assert.equal(shouldOpenLocalFileInApp({ ...click, shiftKey: true }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, altKey: true }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, button: 1 }), false);
  assert.equal(shouldOpenLocalFileInApp({ ...click, defaultPrevented: true }), false);
});

test("resolves absolute markdown file links and strips line suffixes", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/project/components/MarkdownBody.tsx:36",
      "/home/me/project",
    ),
    "/home/me/project/components/MarkdownBody.tsx",
  );
  assert.equal(
    resolveLocalFileHref(
      "/home/me/project/components/MarkdownBody.tsx:36-42",
      "/home/me/project",
    ),
    "/home/me/project/components/MarkdownBody.tsx",
  );
  assert.equal(
    resolveLocalFileHref(
      "/home/me/project/components/MarkdownBody.tsx:36:5",
      "/home/me/project",
    ),
    "/home/me/project/components/MarkdownBody.tsx",
  );
});

test("local source anchors select a line or range without changing the file path", async () => {
  const { resolveLocalFileLink } = await loadSubject();

  for (const [href, path, start, end] of [
    ["app.ts#L42", "/repo/app.ts", 42, 42],
    ["./src/app.ts#L10-L20", "/repo/src/app.ts", 10, 20],
    ["/repo/app.ts#L10-20", "/repo/app.ts", 10, 20],
    ["file:///repo/C%23/app.ts?raw=1#L7", "/repo/C#/app.ts", 7, 7],
    ["app.ts#L20-L10", "/repo/app.ts", 20, 20],
    ["app.ts:42#L99", "/repo/app.ts", 42, 42],
  ]) {
    const link = resolveLocalFileLink(href, "/repo");
    assert.equal(link?.path, path, href);
    assert.deepEqual(link?.target?.lines, { start, end }, href);
  }
});

test("unknown or invalid line fragments still open the file without a line target", async () => {
  const { resolveLocalFileLink } = await loadSubject();

  for (const fragment of ["#heading", "#L0", "#L9007199254740992", "#L42-L", "#L42#L43"]) {
    assert.deepEqual(resolveLocalFileLink(`app.ts${fragment}`, "/repo"), {
      path: "/repo/app.ts", target: undefined,
    }, fragment);
  }
});

test("source anchors do not turn other destinations into local file links", async () => {
  const { resolveLocalFileLink } = await loadSubject();

  for (const href of ["https://example.invalid/app.ts#L42", "#L42"]) {
    assert.equal(resolveLocalFileLink(href, "/repo"), null, href);
  }
});

test("carries the lines a link points at, as a page is carried for a PDF", async () => {
  const { resolveLocalFileLink } = await loadSubject();

  assert.deepEqual(
    resolveLocalFileLink("/home/me/project/src/app.ts:42", "/home/me/project"),
    { path: "/home/me/project/src/app.ts", target: { page: undefined, lines: { start: 42, end: 42 } } },
  );
  // `:42:7` is line and column: one line. `:10-20` is a range.
  assert.deepEqual(
    resolveLocalFileLink("/home/me/project/src/app.ts:42:7", "/home/me/project")?.target?.lines,
    { start: 42, end: 42 },
  );
  assert.deepEqual(
    resolveLocalFileLink("/home/me/project/src/app.ts:10-20", "/home/me/project")?.target?.lines,
    { start: 10, end: 20 },
  );
  // A reversed or non-numeric suffix is not a range; the path keeps it only
  // when it names no line at all.
  assert.deepEqual(
    resolveLocalFileLink("/home/me/project/src/app.ts:20-10", "/home/me/project")?.target?.lines,
    { start: 20, end: 20 },
  );
  assert.equal(
    resolveLocalFileLink("/home/me/project/src/app.ts", "/home/me/project")?.target,
    undefined,
  );
  // A PDF page still arrives through the same target.
  assert.deepEqual(
    resolveLocalFileLink("/home/me/project/doc.pdf#page=12", "/home/me/project")?.target,
    { page: 12, lines: undefined },
  );
});

test("resolves absolute file links outside cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref(
      "/home/me/.codex/config.toml:12",
      "/home/me/project",
    ),
    "/home/me/.codex/config.toml",
  );
});

test("resolves relative markdown file links against cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("components/AppShell.tsx#L42", "/home/me/project"),
    "/home/me/project/components/AppShell.tsx",
  );
});

test("does not let relative links escape cwd", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../outside.md", "/home/me/project"),
    null,
  );
});

test("resolves preview links from the file directory within the project root", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("../file.js", "/home/me/project/docs/nested", "/home/me/project"),
    "/home/me/project/docs/file.js",
  );
  assert.equal(
    resolveLocalFileHref("../../../outside.js", "/home/me/project/docs/nested", "/home/me/project"),
    null,
  );
});

test("does not treat app or external URLs as file links", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(resolveLocalFileHref("/api/files/home/me/project/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("https://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("ftp://example.com/a.ts", "/home/me/project"), null);
  assert.equal(resolveLocalFileHref("//example.com/a.ts", "/home/me/project"), null);
});

test("decodes file URL paths once after parsing URL delimiters", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  for (const [href, expected] of [
    ["file:///home/me/project/C%23/report.html", "/home/me/project/C#/report.html"],
    ["file:///home/me/project/report%3F.html", "/home/me/project/report?.html"],
    ["file:///home/me/project/report%2520.html", "/home/me/project/report%20.html"],
    ["file:///home/me/project/report%20one.html?raw=1#L10", "/home/me/project/report one.html"],
    ["file:///C:/Users/me/C%23/report%2520.html", "C:/Users/me/C#/report%20.html"],
    ["file://server/share/C%23/report%2520.html", "//server/share/C#/report%20.html"],
  ]) {
    assert.equal(resolveLocalFileHref(href, "/home/me/project"), expected, href);
  }
});

test("resolves Windows file URLs without a synthetic leading slash", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file:///C:/Users/me/project/file.txt:10", "C:/Users/me/project"),
    "C:/Users/me/project/file.txt",
  );
});

test("resolves UNC file URLs and backslash UNC paths", async () => {
  const { resolveLocalFileHref } = await loadSubject();

  assert.equal(
    resolveLocalFileHref("file://server/share/project/file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
  assert.equal(
    resolveLocalFileHref("\\\\server\\share\\project\\file.txt", "/home/me/project"),
    "//server/share/project/file.txt",
  );
});

test("reads the PDF page fragment from markdown links", async () => {
  const { parsePdfPageFragment } = await loadSubject();

  assert.equal(parsePdfPageFragment("/api/files/report.pdf?type=read#page=12"), 12);
  assert.equal(parsePdfPageFragment("file:///home/me/report.pdf#page=7"), 7);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#PAGE=3"), 3);
});

test("ignores fragments that are not a PDF page selector", async () => {
  const { parsePdfPageFragment } = await loadSubject();

  assert.equal(parsePdfPageFragment(undefined), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#L42"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=0"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=-1"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=abc"), null);
  assert.equal(parsePdfPageFragment("/home/me/report.pdf#page=12&zoom=100"), null);
});
