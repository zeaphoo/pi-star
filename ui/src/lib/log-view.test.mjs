import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { filterLogRows, findMatchRanges, parseLogSegments } = await createJiti(import.meta.url).import("./log-view.ts");

test("search is case-insensitive and reports every match range", () => {
  assert.deepEqual(findMatchRanges("Error and ERROR again", "error"), [
    { start: 0, end: 5 },
    { start: 10, end: 15 },
  ]);
  assert.deepEqual(findMatchRanges("no needle", "   "), []);
});

test("level and search filters combine over loaded lines", () => {
  const lines = [
    { id: 1, text: "ERROR first failure" },
    { id: 2, text: "WARN failure soon" },
    { id: 3, text: "ERROR unrelated" },
    { id: 4, text: "plain failure line" },
  ];
  const rows = filterLogRows(lines, "failure", "error");
  assert.deepEqual(rows.map((row) => row.id), [1]);
  assert.deepEqual(rows[0].matches, [{ start: 12, end: 19 }]);
  assert.deepEqual(filterLogRows(lines, "", "other").map((row) => row.id), [4]);
  assert.deepEqual(filterLogRows(lines, "", "all").map((row) => row.id), [1, 2, 3, 4]);
});

test("parses preview URLs and path:line links without grabbing URLs as files", () => {
  const segments = parseLogSegments("see http://localhost:5173/a.ts:1 and src/app.ts:42:7 plus lib/util.rs:9");
  assert.deepEqual(segments.map((segment) => segment.kind), ["text", "url", "text", "file", "text", "file"]);
  assert.equal(segments[1].url, "http://localhost:5173/a.ts:1");
  assert.deepEqual(segments[3], { kind: "file", text: "src/app.ts:42:7", path: "src/app.ts", line: 42, column: 7 });
  assert.deepEqual(segments[5], { kind: "file", text: "lib/util.rs:9", path: "lib/util.rs", line: 9 });
});

test("incomplete or non-link text stays plain", () => {
  assert.deepEqual(parseLogSegments("plain text only"), [{ kind: "text", text: "plain text only" }]);
  assert.deepEqual(parseLogSegments("broken src/app.ts: and 12:34"), [{ kind: "text", text: "broken src/app.ts: and 12:34" }]);
  const trailing = parseLogSegments("visit http://localhost:3000/path.");
  assert.equal(trailing[1].kind, "url");
  assert.equal(trailing[1].url, "http://localhost:3000/path");
  assert.equal(trailing[2].text, ".");
});
