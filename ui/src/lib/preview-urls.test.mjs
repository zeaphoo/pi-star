import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  canonicalPreviewUrl,
  extractPreviewUrls,
  previewCandidates,
  proxyPreviewUrl,
  rememberPreviewUrls,
  reportTerminalOutput,
  resetPreviewCandidates,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-urls.ts");

test("a typed host gets a scheme; a bind address becomes a destination", () => {
  assert.equal(canonicalPreviewUrl("localhost:5173"), "http://localhost:5173/");
  assert.equal(canonicalPreviewUrl("http://0.0.0.0:8000/"), "http://127.0.0.1:8000/");
  assert.equal(canonicalPreviewUrl("http://[::1]:4321/"), "http://[::1]:4321/");
  assert.equal(canonicalPreviewUrl("http://localhost:3000/app?x=1#frag"), "http://localhost:3000/app?x=1");
});

test("a proxied target keeps its path and fragment on the proxy origin", () => {
  assert.equal(
    proxyPreviewUrl("http://127.0.0.1:4000", "http://localhost:5173/app?x=1#top"),
    "http://127.0.0.1:4000/app?x=1#top",
  );
  assert.equal(proxyPreviewUrl("http://127.0.0.1:4000", "localhost:5173"), "http://127.0.0.1:4000/");
  assert.equal(proxyPreviewUrl("", "http://localhost:5173"), null);
});

test("a non-http or empty value is not a preview url", () => {
  assert.equal(canonicalPreviewUrl(""), null);
  assert.equal(canonicalPreviewUrl("   "), null);
  assert.equal(canonicalPreviewUrl("file:///etc/passwd"), null);
  assert.equal(canonicalPreviewUrl("javascript:alert(1)"), null);
});

test("extraction keeps loopback and private addresses, drops docs links, dedupes", () => {
  const text = [
    "\u001b[32m➜\u001b[0m  Local:   http://localhost:5173/",
    "  Network: http://192.168.1.7:5173/",
    "  Docs:    https://vitejs.dev/",
    "  again:   http://localhost:5173/",
    "  bound:   http://0.0.0.0:8000/index.html",
  ].join("\r\n");
  assert.deepEqual(extractPreviewUrls(text), [
    "http://localhost:5173/",
    "http://192.168.1.7:5173/",
    "http://127.0.0.1:8000/index.html",
  ]);
});

test("extraction can exclude pi-star's own origins", () => {
  const text = "app http://127.0.0.1:30151/ and ui http://127.0.0.1:30152/";
  assert.deepEqual(
    extractPreviewUrls(text, { excludeOrigins: ["http://127.0.0.1:30151", "http://127.0.0.1:30152"] }),
    [],
  );
});

test("a URL split across two PTY frames is still found", () => {
  resetPreviewCandidates();
  reportTerminalOutput("t1", "\u001b[2mLocal:\u001b[0m http://localhost:51");
  assert.deepEqual(previewCandidates(), []);
  reportTerminalOutput("t1", "73/\r\nready");
  assert.deepEqual(previewCandidates().map((candidate) => candidate.url), ["http://localhost:5173/"]);
});

test("candidates keep their first sighting and the newest comes last", () => {
  resetPreviewCandidates();
  rememberPreviewUrls(["http://localhost:3000/", "http://localhost:5173/"]);
  rememberPreviewUrls(["http://localhost:3000/", "http://localhost:8080/"]);
  assert.deepEqual(
    previewCandidates().map((candidate) => candidate.url),
    ["http://localhost:3000/", "http://localhost:5173/", "http://localhost:8080/"],
  );
});
