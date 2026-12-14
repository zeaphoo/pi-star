import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  defaultSqliteTableState,
  loadSqliteTableState,
  normalizeSqliteTableState,
  saveSqliteTableState,
  sqliteTableStateKey,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./sqlite-table-state.ts");

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

test("malformed stored table state falls back to defaults", () => {
  assert.deepEqual(normalizeSqliteTableState(null), defaultSqliteTableState());
  assert.deepEqual(normalizeSqliteTableState({ pageSize: 999, filters: [{ column: "", op: "contains" }] }), defaultSqliteTableState());
});

test("normalization keeps valid order, filters, hidden columns and widths", () => {
  const state = normalizeSqliteTableState({
    order: { column: "id", desc: true },
    pageSize: 200,
    search: " ada ",
    filters: [
      { id: "f1", column: "name", op: "contains", value: "a" },
      { id: "f1", column: "name", op: "equals", value: "dup" },
      { id: "f2", column: "score", op: "bogus", value: "1" },
      { id: "f3", column: "score", op: "gt", value: 12 },
    ],
    hiddenColumns: ["note", "note", 3],
    columnWidths: { name: 120.4, weird: 10, huge: 99999, bad: "x" },
  });
  assert.deepEqual(state.order, { column: "id", desc: true });
  assert.equal(state.pageSize, 200);
  assert.equal(state.search, " ada ");
  assert.deepEqual(state.filters.map((filter) => filter.id), ["f1", "f3"]);
  assert.equal(state.filters[1].value, "12");
  assert.deepEqual(state.hiddenColumns, ["note"]);
  assert.deepEqual(state.columnWidths, { name: 120, weird: 36, huge: 1400 });
});

test("table state round-trips through storage per file and table", () => {
  const storage = memoryStorage();
  const key = sqliteTableStateKey("/p/dev.db", "users");
  assert.notEqual(key, sqliteTableStateKey("/p/dev.db", "orders"));
  const state = { ...defaultSqliteTableState(), pageSize: 500, search: "ada" };
  saveSqliteTableState(storage, key, state);
  assert.deepEqual(loadSqliteTableState(storage, key), state);
  storage.setItem(key, "{broken");
  assert.deepEqual(loadSqliteTableState(storage, key), defaultSqliteTableState());
});
