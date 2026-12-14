import { SQLITE_FILTER_OPS, type SqliteColumnFilter, type SqliteFilterOp } from "./sqlite-types";

export const SQLITE_PAGE_SIZES = [50, 100, 200, 500] as const;
export const DEFAULT_SQLITE_PAGE_SIZE = 100;
const MAX_COLUMN_WIDTH = 1400;
const MIN_COLUMN_WIDTH = 36;

export interface SqliteTableState {
  order: { column: string; desc: boolean } | null;
  pageSize: number;
  search: string;
  filters: SqliteColumnFilter[];
  hiddenColumns: string[];
  columnWidths: Record<string, number>;
}

export function defaultSqliteTableState(): SqliteTableState {
  return {
    order: null,
    pageSize: DEFAULT_SQLITE_PAGE_SIZE,
    search: "",
    filters: [],
    hiddenColumns: [],
    columnWidths: {},
  };
}

export function sqliteTableStateKey(source: string, table: string): string {
  return `pi-star:sqlite-table-state:v1:${source}:${table}`;
}

function isOps(value: unknown): value is SqliteFilterOp {
  return typeof value === "string" && (SQLITE_FILTER_OPS as readonly string[]).includes(value);
}

export function normalizeSqliteTableState(value: unknown): SqliteTableState {
  const state = defaultSqliteTableState();
  if (!value || typeof value !== "object") return state;
  const record = value as Record<string, unknown>;
  if (
    record.order
    && typeof record.order === "object"
    && typeof (record.order as Record<string, unknown>).column === "string"
  ) {
    const order = record.order as { column: string; desc?: unknown };
    state.order = { column: order.column, desc: Boolean(order.desc) };
  }
  if (
    typeof record.pageSize === "number"
    && (SQLITE_PAGE_SIZES as readonly number[]).includes(record.pageSize)
  ) {
    state.pageSize = record.pageSize;
  }
  if (typeof record.search === "string") state.search = record.search;
  if (Array.isArray(record.filters)) {
    const seen = new Set<string>();
    for (const entry of record.filters) {
      if (!entry || typeof entry !== "object") continue;
      const filter = entry as Record<string, unknown>;
      if (typeof filter.column !== "string" || !filter.column || !isOps(filter.op)) continue;
      const id = typeof filter.id === "string" && filter.id ? filter.id : `${filter.column}-${filter.op}`;
      if (seen.has(id)) continue;
      seen.add(id);
      state.filters.push({
        id,
        column: filter.column,
        op: filter.op,
        value: typeof filter.value === "string"
          ? filter.value
          : typeof filter.value === "number" || typeof filter.value === "boolean"
            ? String(filter.value)
            : "",
      });
    }
  }
  if (Array.isArray(record.hiddenColumns)) {
    state.hiddenColumns = [...new Set(
      record.hiddenColumns.filter((name): name is string => typeof name === "string" && Boolean(name)),
    )];
  }
  if (record.columnWidths && typeof record.columnWidths === "object") {
    for (const [name, width] of Object.entries(record.columnWidths as Record<string, unknown>)) {
      if (typeof width !== "number" || !Number.isFinite(width)) continue;
      state.columnWidths[name] = Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width)));
    }
  }
  return state;
}

export function loadSqliteTableState(storage: Storage | null, key: string): SqliteTableState {
  if (!storage) return defaultSqliteTableState();
  try {
    const raw = storage.getItem(key);
    return raw ? normalizeSqliteTableState(JSON.parse(raw)) : defaultSqliteTableState();
  } catch {
    return defaultSqliteTableState();
  }
}

export function saveSqliteTableState(storage: Storage | null, key: string, state: SqliteTableState): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(state));
  } catch {
    // Private browsing or a full storage area keeps the in-memory state.
  }
}
