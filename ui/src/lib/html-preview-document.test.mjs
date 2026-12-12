import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { htmlPreviewDocument, PREVIEW_BASE_MARKER } = await jiti.import("./html-preview-document.ts");

const BASE = "/api/preview/aG9tZS9wcm9qZWN0.abc123/";

test("puts the base before the page's first script, after the real head", () => {
  const html = '<!doctype html><html><head data-x="a>b"><script src="/app.js"></script></head></html>';
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.startsWith('<!doctype html><html><head data-x="a>b">'));
  assert.ok(preview.indexOf(PREVIEW_BASE_MARKER) < preview.indexOf('<script'));
});

test("a document with no head still gets its base before anything else", () => {
  const html = '<!doctype html><script src="/app.js"></script>';
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.startsWith(`<!doctype html><base href="${BASE}" ${PREVIEW_BASE_MARKER}>`));
});

test("URL attributes become absolute under the base, remote ones do not", () => {
  const html = [
    "<html><head>",
    '<script type="module" src="/src/main.js"></script>',
    '<link rel="stylesheet" href="/assets/app.css">',
    '<link rel="icon" href="favicon.ico">',
    '<link rel="preconnect" href="//cdn.example.com">',
    '<link rel="preconnect" href="https://cdn.example.com">',
    '<img srcset="/a.png 1x, https://cdn/b.png 2x" src="./a.png">',
    '<object data="/movie.swf"></object>',
    '<a href="/about.html#x">about</a>',
    '<a href="#top">top</a>',
    "</head></html>",
  ].join("");
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.includes(`src="${BASE}src/main.js"`));
  assert.ok(preview.includes(`href="${BASE}assets/app.css"`));
  assert.ok(preview.includes(`href="${BASE}favicon.ico"`));
  assert.ok(preview.includes('href="//cdn.example.com"'));
  assert.ok(preview.includes('href="https://cdn.example.com"'));
  assert.ok(preview.includes(`srcset="${BASE}a.png 1x, https://cdn/b.png 2x"`));
  assert.ok(preview.includes(`src="${BASE}a.png"`));
  assert.ok(preview.includes(`data="${BASE}movie.swf"`));
  assert.ok(preview.includes(`href="${BASE}about.html#x"`));
  assert.ok(preview.includes('href="#top"'));
});

test("a data: URL in srcset survives its commas", () => {
  const html = '<img srcset="data:image/png;base64,AAAA 1x, /b.png 2x">';
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.includes(`srcset="data:image/png;base64,AAAA 1x, ${BASE}b.png 2x"`));
});

test("script and style bodies are left alone", () => {
  const html = [
    "<html><body>",
    '<script>const markup = \'<img src="/not-an-attribute">\';</script>',
    "<style>body { background: url(/bg.png) }</style>",
    "</body></html>",
  ].join("");
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.includes('const markup = \'<img src="/not-an-attribute">\''));
  assert.ok(preview.includes("background: url(/bg.png)"));
});

test("a base written in a comment or a script string is not the document's base", () => {
  const html = '<html><head><!-- <base href="/elsewhere/"> --><script>const x = \'<base href="/x/">\';</script><script src="/app.js"></script></head></html>';
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(preview.includes(PREVIEW_BASE_MARKER));
  assert.ok(preview.includes(`src="${BASE}app.js"`));
});

test("a document that brings its own base keeps it", () => {
  const html = '<html><head><base href="https://example.com/app/"><script src="/app.js"></script></head></html>';
  const preview = htmlPreviewDocument(html, BASE);
  assert.ok(!preview.includes(PREVIEW_BASE_MARKER));
  assert.ok(preview.includes('src="/app.js"'));
});

test("is idempotent and keeps the storage shim", () => {
  const html = '<html><head><script src="/app.js"></script></head></html>';
  const preview = htmlPreviewDocument(html, BASE);
  assert.equal(htmlPreviewDocument(preview, BASE), preview);
  assert.ok(preview.includes('data-pi-star-polyfill="storage"'));
});

test("without a base it is the plain sandboxed preview", () => {
  const html = '<html><head><script src="/app.js"></script></head></html>';
  const preview = htmlPreviewDocument(html);
  assert.ok(!preview.includes(PREVIEW_BASE_MARKER));
  assert.ok(preview.includes('src="/app.js"'));
  assert.ok(preview.includes('data-pi-star-polyfill="storage"'));
  assert.equal(htmlPreviewDocument("", BASE), "");
});
