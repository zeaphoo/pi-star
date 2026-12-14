import { sqliteCellText, type SqliteResult } from "./sqlite-types";

function exportCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : sqliteCellText(value);
}

function csvCell(value: unknown): string {
  const text = exportCell(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The result as RFC 4180 CSV, header row first. */
export function sqliteResultCsv(result: SqliteResult): string {
  const rows = [result.columns, ...result.rows];
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/** A tab-separated copy that pastes into a spreadsheet cell grid. */
export function sqliteResultTsv(result: SqliteResult): string {
  const cell = (value: unknown) => exportCell(value).replace(/[\t\r\n]+/g, " ");
  const rows = [result.columns, ...result.rows];
  return rows.map((row) => row.map(cell).join("\t")).join("\n");
}

/** The result as an array of objects, keyed by column name. */
export function sqliteResultJson(result: SqliteResult): string {
  const objects = result.rows.map((row) => {
    const entry: Record<string, unknown> = {};
    result.columns.forEach((column, index) => {
      entry[column] = row[index] ?? null;
    });
    return entry;
  });
  return JSON.stringify(objects, null, 2);
}

export function sqliteResultFilename(base: string, extension: string): string {
  const cleaned = base
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return `${cleaned || "query"}.${extension}`;
}
