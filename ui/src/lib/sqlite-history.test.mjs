import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  SQLITE_QUERY_HISTORY_LIMIT,
  normalizeSqliteQueryHistory,
  pushSqliteQueryHistory,
  sqliteHistoryLabel,
  sqliteQueryHistoryKey,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./sqlite-history.ts");

test("history keeps the newest statement once and drops junk", () => {
  assert.deepEqual(
    normalizeSqliteQueryHistory([" SELECT 1 ", "", 3, "SELECT 1", "SELECT 2"]),
    ["SELECT 1", "SELECT 2"],
  );
  assert.deepEqual(normalizeSqliteQueryHistory("not an array"), []);
});

test("pushing a statement moves it to the front and trims the list", () => {
  assert.deepEqual(pushSqliteQueryHistory(["SELECT 1", "SELECT 2"], "SELECT 2"), ["SELECT 2", "SELECT 1"]);
  const full = Array.from({ length: SQLITE_QUERY_HISTORY_LIMIT }, (_, index) => `SELECT ${index}`);
  const next = pushSqliteQueryHistory(full, "SELECT new");
  assert.equal(next.length, SQLITE_QUERY_HISTORY_LIMIT);
  assert.equal(next[0], "SELECT new");
  assert.equal(next.at(-1), `SELECT ${SQLITE_QUERY_HISTORY_LIMIT - 2}`);
});

test("labels fold whitespace and cap the picker row", () => {
  assert.equal(sqliteHistoryLabel("SELECT *\n  FROM users"), "SELECT * FROM users");
  assert.equal(sqliteHistoryLabel("x".repeat(120)).length, 90);
});

test("history keys are per database file", () => {
  assert.notEqual(sqliteQueryHistoryKey("/a/dev.db"), sqliteQueryHistoryKey("/b/dev.db"));
  assert.match(sqliteQueryHistoryKey("/a/dev.db"), /dev\.db$/);
});
