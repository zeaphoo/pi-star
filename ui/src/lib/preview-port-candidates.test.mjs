import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  candidateServiceKey,
  mergePreviewSuggestions,
  normalizePortCandidates,
} = await createJiti(import.meta.url, { tsconfigPaths: true })
  .import("./preview-port-candidates.ts");

test("normalizes server candidates and drops malformed entries", () => {
  assert.deepEqual(
    normalizePortCandidates([
      { url: "http://127.0.0.1:5173", port: 5173, host: "127.0.0.1", processName: " node ", status: 200, title: "Vite" },
      { url: "http://127.0.0.1:5173/", port: 5173, host: "127.0.0.1" },
      { url: "file:///etc/passwd", port: 1 },
      { url: "http://127.0.0.1:99999", port: 99999 },
      { url: "not a url", port: 3000 },
      null,
    ]),
    [{
      url: "http://127.0.0.1:5173/",
      host: "127.0.0.1",
      port: 5173,
      processName: "node",
      status: 200,
      title: "Vite",
    }],
  );
  assert.deepEqual(normalizePortCandidates(null), []);
  assert.deepEqual(normalizePortCandidates("nope"), []);
});

test("loopback aliases of the same port share one service key", () => {
  assert.equal(candidateServiceKey("http://localhost:5173/app"), "loopback:5173");
  assert.equal(candidateServiceKey("http://127.0.0.1:5173/"), "loopback:5173");
  assert.equal(candidateServiceKey("http://[::1]:5173/"), "loopback:5173");
  assert.equal(candidateServiceKey("http://192.168.1.5:5173/"), "192.168.1.5:5173");
  assert.equal(candidateServiceKey("file:///x"), null);
});

test("printed URL with a path wins over the discovered origin", () => {
  const suggestions = mergePreviewSuggestions({
    text: [{ url: "http://localhost:5173/app", firstSeen: 1 }],
    port: [{
      url: "http://127.0.0.1:5173/",
      host: "127.0.0.1",
      port: 5173,
      processName: "node",
      status: 200,
    }],
    history: ["http://localhost:5173/app"],
  });
  assert.deepEqual(suggestions, [{
    url: "http://localhost:5173/app",
    source: "text",
  }]);
});

test("process candidates fill the list and recent history is deduped", () => {
  const suggestions = mergePreviewSuggestions({
    text: [],
    port: [
      { url: "http://127.0.0.1:5173/", host: "127.0.0.1", port: 5173, processName: "node", status: 200 },
      { url: "http://127.0.0.1:8000/", host: "127.0.0.1", port: 8000 },
    ],
    history: ["http://localhost:5173/old", "http://localhost:3000/"],
  });
  assert.deepEqual(suggestions.map((entry) => [entry.url, entry.source]), [
    ["http://127.0.0.1:5173/", "process"],
    ["http://127.0.0.1:8000/", "process"],
    ["http://localhost:3000/", "history"],
  ]);
  assert.equal(suggestions[0].processName, "node");
  assert.equal(suggestions[0].status, 200);
});

test("an empty successful scan removes process candidates but keeps history", () => {
  const before = mergePreviewSuggestions({
    text: [],
    port: [{ url: "http://127.0.0.1:5173/", host: "127.0.0.1", port: 5173 }],
    history: ["http://localhost:3000/"],
  });
  assert.equal(before.length, 2);
  const after = mergePreviewSuggestions({
    text: [],
    port: [],
    history: ["http://localhost:3000/"],
  });
  assert.deepEqual(after.map((entry) => entry.url), ["http://localhost:3000/"]);
});

test("limits apply after dedupe and preserve order", () => {
  const suggestions = mergePreviewSuggestions({
    text: [],
    port: [
      { url: "http://127.0.0.1:3001/", host: "127.0.0.1", port: 3001 },
      { url: "http://127.0.0.1:3002/", host: "127.0.0.1", port: 3002 },
      { url: "http://127.0.0.1:3003/", host: "127.0.0.1", port: 3003 },
    ],
    history: [],
    limit: 2,
  });
  assert.deepEqual(suggestions.map((entry) => entry.url), [
    "http://127.0.0.1:3001/",
    "http://127.0.0.1:3002/",
  ]);
});
