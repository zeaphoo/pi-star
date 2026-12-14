import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  sqliteCellKind,
  sqliteCellText,
  sqliteTables,
  sqliteViews,
  formatSqliteBytes,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./sqlite-types.ts");

test("NULL, an empty string and zero stay three different cells", () => {
  assert.equal(sqliteCellKind(null), "null");
  assert.equal(sqliteCellKind(undefined), "null");
  assert.equal(sqliteCellKind(""), "text");
  assert.equal(sqliteCellKind(0), "number");
  assert.equal(sqliteCellKind("0"), "text");

  assert.equal(sqliteCellText(null), "NULL");
  assert.equal(sqliteCellText(""), "");
  assert.equal(sqliteCellText(0), "0");
  // A string that happens to read NULL is still a string.
  assert.equal(sqliteCellText("NULL"), "NULL");
  assert.equal(sqliteCellKind("NULL"), "text");
  assert.equal(sqliteCellKind("<blob 12 bytes>"), "blob");
  assert.equal(sqliteCellText("<blob 12 bytes>"), "<blob 12 bytes>");
});

test("non-primitive values are shown as JSON, never as [object Object]", () => {
  assert.equal(sqliteCellText([1, 2]), "[1,2]");
  assert.equal(sqliteCellText({ a: 1 }), '{"a":1}');
});

test("sizes read like file sizes", () => {
  assert.equal(formatSqliteBytes(0), "0 B");
  assert.equal(formatSqliteBytes(900), "900 B");
  assert.equal(formatSqliteBytes(4096), "4.0 kB");
  assert.equal(formatSqliteBytes(1024 * 1024 * 3), "3.0 MB");
  assert.equal(formatSqliteBytes(Number.NaN), "");
});

test("tables and views are split without reordering", () => {
  const schema = {
    objects: [
      { name: "users", kind: "table" },
      { name: "rich", kind: "view" },
      { name: "orders", kind: "table" },
    ],
  };
  assert.deepEqual(sqliteTables(schema).map((object) => object.name), ["users", "orders"]);
  assert.deepEqual(sqliteViews(schema).map((object) => object.name), ["rich"]);
  assert.deepEqual(sqliteTables(null), []);
});
