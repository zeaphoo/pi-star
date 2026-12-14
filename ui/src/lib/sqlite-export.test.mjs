import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  sqliteResultCsv,
  sqliteResultJson,
  sqliteResultTsv,
  sqliteResultFilename,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./sqlite-export.ts");

const result = {
  columns: ["id", "name", "note"],
  rows: [
    [1, "ada", null],
    [2, 'grace "hopper"', "a,b\nc"],
  ],
  truncated: false,
  ms: 1,
  total: 2,
};

test("CSV quotes values with commas, quotes or newlines and keeps NULL blank", () => {
  assert.equal(
    sqliteResultCsv(result),
    'id,name,note\r\n1,ada,\r\n2,"grace ""hopper""","a,b\nc"',
  );
});

test("TSV flattens tabs and newlines so it pastes as a grid", () => {
  assert.equal(
    sqliteResultTsv(result),
    'id\tname\tnote\n1\tada\t\n2\tgrace "hopper"\ta,b c',
  );
});

test("JSON keeps null, column names and values typed", () => {
  assert.deepEqual(JSON.parse(sqliteResultJson(result)), [
    { id: 1, name: "ada", note: null },
    { id: 2, name: 'grace "hopper"', note: "a,b\nc" },
  ]);
});

test("export filenames strip path and reserved characters", () => {
  assert.equal(sqliteResultFilename("users", "csv"), "users.csv");
  assert.equal(sqliteResultFilename("a/b: c", "json"), "a-b-c.json");
  assert.equal(sqliteResultFilename("  ", "csv"), "query.csv");
});
