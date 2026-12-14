/**
 * The shapes the read-only SQLite API returns, and the cell rules the grid
 * draws with. `NULL`, an empty string and `0` are three different answers; the
 * grid must not collapse them into one blank cell.
 */

export interface SqliteFile {
  path: string;
  size: number;
  modifiedAt: number;
}

export interface SqliteConnection {
  id: string;
  cwd: string;
  path: string;
  label: string;
  tables: number;
}

export interface SqliteColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  default: string | null;
  generated?: string | null;
}

export interface SqliteIndex {
  name: string;
  unique: boolean;
  origin: string;
  columns: string[];
  sql?: string | null;
}

export interface SqliteForeignKey {
  table: string;
  from: string;
  to: string | null;
  onUpdate: string;
  onDelete: string;
}

export interface SqliteTrigger {
  name: string;
  sql: string | null;
}

export interface SqliteObject {
  name: string;
  kind: "table" | "view";
  /** The CREATE statement from sqlite_master. */
  sql: string | null;
  columns: SqliteColumn[];
  indexes: SqliteIndex[];
  foreignKeys: SqliteForeignKey[];
  triggers: SqliteTrigger[];
}

export interface SqliteSchema {
  objects: SqliteObject[];
}

export interface SqliteResult {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  ms: number;
  /** Table pages count the whole filtered result; arbitrary queries do not. */
  total?: number | null;
  /** Table pages carry each row's rowid when the table has one. */
  rowIds?: unknown[] | null;
  /** A write statement's affected-row count. */
  changes?: number | null;
}

export interface SqliteFileStat {
  size: number;
  modifiedAt: number;
}

export interface SqliteCellValue {
  kind: "null" | "number" | "text" | "blob";
  text: string | null;
  base64: string | null;
  hex: string | null;
  mime: string | null;
  size: number | null;
  truncated: boolean;
}

export const SQLITE_FILTER_OPS = [
  "contains",
  "equals",
  "notEquals",
  "startsWith",
  "endsWith",
  "gt",
  "gte",
  "lt",
  "lte",
  "isNull",
  "isNotNull",
] as const;

export type SqliteFilterOp = (typeof SQLITE_FILTER_OPS)[number];

export interface SqliteColumnFilter {
  id: string;
  column: string;
  op: SqliteFilterOp;
  value: string;
}

export type SqliteCellKind = "null" | "number" | "text" | "blob";

export function sqliteCellKind(value: unknown): SqliteCellKind {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return "number";
  if (typeof value === "string" && /^<blob \d+ bytes>$/.test(value)) return "blob";
  return "text";
}

/** What a cell shows; `NULL` is a word, an empty string is nothing. */
export function sqliteCellText(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** A file size for the picker: `12 B`, `4.2 kB`, `1.1 MB`. */
export function formatSqliteBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["kB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** The objects a schema lists as tables, in the order the server returned them. */
export function sqliteTables(schema: SqliteSchema | null): SqliteObject[] {
  return (schema?.objects ?? []).filter((object) => object.kind === "table");
}

export function sqliteViews(schema: SqliteSchema | null): SqliteObject[] {
  return (schema?.objects ?? []).filter((object) => object.kind === "view");
}
