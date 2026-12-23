/**
 * The read-only dataset API shapes and cell/export helpers shared by the
 * preview workspace dataset tab and the file viewer's data preview.
 *
 * The server only ever returns one bounded page or one JSON tree page; the
 * client never receives a whole file. These helpers keep that page data
 * interpretable without keeping any multi-page cache.
 */

import { apiFetch } from "./api-fetch";

export type DatasetFormat =
  | "csv"
  | "tsv"
  | "json"
  | "jsonl"
  | "ndjson"
  | "jsonc"
  | "json5";

export type DatasetKind = "table" | "json";

export type DatasetColumnType = "text" | "number" | "boolean" | "date" | "empty";

export const DATASET_FORMATS: readonly DatasetFormat[] = [
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "jsonc",
  "json5",
];

const FORMAT_BY_EXTENSION: Record<string, DatasetFormat> = {
  csv: "csv",
  tsv: "tsv",
  json: "json",
  jsonl: "jsonl",
  ndjson: "ndjson",
  jsonc: "jsonc",
  json5: "json5",
};

export function datasetFormatForPath(path: string): DatasetFormat | null {
  const base = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  return FORMAT_BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? null;
}

export function isDatasetPath(path: string): boolean {
  return datasetFormatForPath(path) !== null;
}

export function isTabularFormat(format: DatasetFormat): boolean {
  return format === "csv" || format === "tsv" || format === "jsonl" || format === "ndjson";
}

export function isJsonDocumentFormat(format: DatasetFormat): boolean {
  return format === "json" || format === "jsonc" || format === "json5";
}

export function isDelimitedFormat(format: DatasetFormat): boolean {
  return format === "csv" || format === "tsv";
}

export interface DatasetFile {
  path: string;
  format: DatasetFormat;
  size: number;
  modifiedAt: number;
}

export interface DatasetColumn {
  name: string;
  type: DatasetColumnType;
}

export interface DatasetRowError {
  line: number;
  message: string;
}

export interface DatasetResult {
  columns: DatasetColumn[];
  rows: Record<string, unknown>[];
  rowLines: number[];
  total?: number | null;
  truncated: boolean;
  hasMore: boolean;
  errors?: DatasetRowError[];
  ms: number;
}

export interface DatasetQueryFilter {
  column: string;
  op: DatasetFilterOp;
  value?: string;
}

export const DATASET_FILTER_OPS = [
  "eq",
  "ne",
  "contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "empty",
  "notEmpty",
] as const;

export type DatasetFilterOp = (typeof DATASET_FILTER_OPS)[number];

export interface DatasetQuery {
  limit?: number;
  offset?: number;
  sort?: string | null;
  desc?: boolean;
  q?: string | null;
  filters?: DatasetQueryFilter[];
  header?: boolean;
  path?: string | null;
}

export interface JsonNode {
  path: string;
  kind: "null" | "boolean" | "number" | "string" | "array" | "object";
  value?: unknown;
  children?: JsonNode[];
  /** Direct child count for containers, even before every page is loaded. */
  total?: number | null;
  truncated: boolean;
  hasMore: boolean;
}

export interface DatasetInfo {
  id: string;
  path: string;
  format: DatasetFormat;
  kind: DatasetKind;
  columns?: DatasetColumn[];
  root?: JsonNode;
}

export interface DatasetCell {
  kind: "missing" | "null" | "empty" | "number" | "boolean" | "string" | "json";
  text: string;
}

export function datasetCell(value: unknown, present: boolean): DatasetCell {
  if (!present) return { kind: "missing", text: "∅" };
  if (value === null) return { kind: "null", text: "NULL" };
  if (value === undefined) return { kind: "missing", text: "∅" };
  if (typeof value === "string") {
    return value.length === 0
      ? { kind: "empty", text: "\"\"" }
      : { kind: "string", text: value };
  }
  if (typeof value === "number") return { kind: "number", text: String(value) };
  if (typeof value === "boolean") return { kind: "boolean", text: value ? "true" : "false" };
  try {
    return { kind: "json", text: JSON.stringify(value) ?? String(value) };
  } catch {
    return { kind: "json", text: String(value) };
  }
}

export function datasetExportText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function csvField(value: unknown): string {
  const text = datasetExportText(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function datasetRowsToCsv(
  columns: readonly DatasetColumn[],
  rows: readonly Record<string, unknown>[],
): string {
  const lines = [columns.map((column) => csvField(column.name)).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvField(row[column.name])).join(","));
  }
  return lines.join("\r\n");
}

export function datasetRowsToJson(rows: readonly Record<string, unknown>[]): string {
  return JSON.stringify(rows, null, 2);
}

export function datasetRowWindow(total: number, scrollTop: number, viewport: number, rowHeight = 28, overscan = 8) {
  if (total <= 0) return { start: 0, end: 0 };
  const viewportHeight = viewport > 0 ? viewport : 600;
  const first = Math.floor(scrollTop / rowHeight);
  const visible = Math.ceil(viewportHeight / rowHeight);
  const start = Math.min(total, Math.max(0, first - overscan));
  const end = Math.max(start, Math.min(total, first + visible + overscan));
  return { start, end };
}

export function datasetResultFilename(name: string, extension: "csv" | "json"): string {
  const base = (name.split(/[\\/]/).pop() ?? name).replace(/\.[^.]+$/, "");
  return `${base || "dataset"}.${extension}`;
}

export function datasetTableUrl(id: string, query: DatasetQuery): string {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.offset !== undefined && query.offset > 0) params.set("offset", String(query.offset));
  if (query.sort) params.set("sort", query.sort);
  if (query.desc) params.set("dir", "desc");
  if (query.q) params.set("q", query.q);
  if (query.filters && query.filters.length > 0) params.set("filters", JSON.stringify(query.filters));
  if (query.header === false) params.set("header", "0");
  if (query.path) params.set("path", query.path);
  const search = params.toString();
  return `/api/datasets/${encodeURIComponent(id)}/table${search ? `?${search}` : ""}`;
}

export function datasetTreeUrl(id: string, path: string, limit = 500, offset = 0): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (path) params.set("path", path);
  if (offset > 0) params.set("offset", String(offset));
  return `/api/datasets/${encodeURIComponent(id)}/tree?${params.toString()}`;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body as T;
}

export async function fetchDatasetFiles(root: string, signal?: AbortSignal): Promise<DatasetFile[]> {
  const params = new URLSearchParams({ cwd: root });
  const response = await apiFetch(`/api/datasets/files?${params.toString()}`, { signal });
  const body = await readJson<{ files: DatasetFile[] }>(response);
  return body.files;
}

export async function openDataset(root: string, path: string, signal?: AbortSignal): Promise<DatasetInfo> {
  const response = await apiFetch("/api/datasets/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: root, path }),
    signal,
  });
  const body = await readJson<{ dataset: DatasetInfo }>(response);
  return body.dataset;
}

export async function fetchDatasetTable(
  id: string,
  query: DatasetQuery,
  signal?: AbortSignal,
): Promise<DatasetResult> {
  const response = await apiFetch(datasetTableUrl(id, query), { signal });
  const body = await readJson<{ result: DatasetResult }>(response);
  return body.result;
}

export async function fetchDatasetTree(
  id: string,
  path: string,
  limit = 500,
  signal?: AbortSignal,
  offset = 0,
): Promise<JsonNode> {
  const response = await apiFetch(datasetTreeUrl(id, path, limit, offset), { signal });
  const body = await readJson<{ node: JsonNode }>(response);
  return body.node;
}

export async function closeDataset(id: string): Promise<void> {
  try {
    await apiFetch(`/api/datasets/${encodeURIComponent(id)}`, { method: "DELETE", timeoutMs: 5_000 });
  } catch {
    // Handles are also released by TTL/eviction; closing is best-effort.
  }
}
