import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  datasetCell,
  datasetFormatForPath,
  datasetResultFilename,
  datasetRowWindow,
  datasetRowsToCsv,
  datasetRowsToJson,
  datasetTableUrl,
  datasetTreeUrl,
  isDatasetPath,
  isJsonDocumentFormat,
  isTabularFormat,
} = await createJiti(import.meta.url).import("./dataset-types.ts");

test("recognizes the supported data formats by extension", () => {
  for (const path of ["a.csv", "A.TSV", "a.json", "a.jsonl", "a.ndjson", "a.jsonc", "a.json5"]) {
    assert.equal(isDatasetPath(path), true, path);
  }
  assert.equal(datasetFormatForPath("dir/config.JSON5"), "json5");
  assert.equal(isDatasetPath("a.txt"), false);
  assert.equal(isDatasetPath("a.xlsx"), false);
  assert.equal(isDatasetPath("csv"), false);
  assert.equal(isTabularFormat("csv"), true);
  assert.equal(isTabularFormat("jsonl"), true);
  assert.equal(isTabularFormat("json5"), false);
  assert.equal(isJsonDocumentFormat("json5"), true);
});

test("distinguishes missing, null, empty and scalar cells", () => {
  assert.deepEqual(datasetCell(undefined, false), { kind: "missing", text: "∅" });
  assert.deepEqual(datasetCell(null, true), { kind: "null", text: "NULL" });
  assert.deepEqual(datasetCell("", true), { kind: "empty", text: '""' });
  assert.deepEqual(datasetCell(42, true), { kind: "number", text: "42" });
  assert.deepEqual(datasetCell(false, true), { kind: "boolean", text: "false" });
});

test("exports current page rows to CSV and JSON", () => {
  const columns = [{ name: "id", type: "number" }, { name: "note", type: "text" }, { name: "missing", type: "text" }];
  const rows = [{ id: 1, note: 'say "hi",\nthere' }, { id: 2, note: "" }];
  assert.equal(
    datasetRowsToCsv(columns, rows),
    'id,note,missing\r\n1,"say ""hi"",\nthere",\r\n2,,',
  );
  assert.deepEqual(JSON.parse(datasetRowsToJson(rows)), rows);
  assert.equal(datasetResultFilename("/p/data/orders.csv", "json"), "orders.json");
});

test("builds dataset query URLs with bounded parameters", () => {
  assert.equal(
    datasetTableUrl("abc", { limit: 100, offset: 200, sort: "total", desc: true, q: "ada", header: false, path: "/items" }),
    "/api/datasets/abc/table?limit=100&offset=200&sort=total&dir=desc&q=ada&header=0&path=%2Fitems",
  );
  assert.equal(datasetTreeUrl("abc", "/items", 500, 0), "/api/datasets/abc/tree?limit=500&path=%2Fitems");
  assert.equal(datasetTreeUrl("abc", "/items", 500, 20), "/api/datasets/abc/tree?limit=500&path=%2Fitems&offset=20");
});

test("virtualizes only the visible row window of the current page", () => {
  assert.deepEqual(datasetRowWindow(0, 0, 500), { start: 0, end: 0 });
  assert.deepEqual(datasetRowWindow(100, 0, 560, 28, 8), { start: 0, end: 28 });
  const middle = datasetRowWindow(500, 2800, 560, 28, 8);
  assert.equal(middle.start, 92);
  assert.equal(middle.end, 128);
  assert.deepEqual(datasetRowWindow(10, 1_000_000, 560, 28, 8), { start: 10, end: 10 });
});
