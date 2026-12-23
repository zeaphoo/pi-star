/**
 * Read-only client for the preview workspace's log endpoints.
 *
 * All requests are GETs under `/api/logs/*`; cursors are opaque server tokens
 * passed back verbatim. Response shapes are validated enough that a malformed
 * payload becomes a readable error rather than crashing the tab.
 */

import { apiFetch } from "./api-fetch";

export interface LogFileInfo {
  path: string;
  size: number;
  modifiedAt: number;
}

export interface LogRunInfo {
  id: string;
  taskId: string;
  label: string;
  command: string;
  running: boolean;
  exitCode: number | null;
  startedMs: number;
}

export interface LogSources {
  files: LogFileInfo[];
  runs: LogRunInfo[];
}

export interface LogLineData {
  text: string;
  truncated?: boolean;
}

export interface LogFileResponse {
  source: "file";
  path: string;
  lines: LogLineData[];
  partial?: string;
  cursor: string;
  eof: boolean;
  hasMore: boolean;
  truncated: boolean;
  reset: boolean;
  file: { size: number; modifiedAt: number };
}

export interface LogTaskResponse {
  source: "task";
  run: LogRunInfo;
  lines: LogLineData[];
  partial?: string;
  cursor: string;
  truncated: boolean;
  eof: boolean;
  hasMore: boolean;
  expired?: boolean;
}

export type LogClientErrorKind =
  | "aborted"
  | "network"
  | "http"
  | "badRequest"
  | "forbidden"
  | "notFound"
  | "expired"
  | "nonText";

export class LogClientError extends Error {
  constructor(
    message: string,
    public readonly kind: LogClientErrorKind,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "LogClientError";
  }
}

export const LOG_MAX_LINES = 1000;
export const LOG_MAX_TAIL = 256 * 1024;

export function logSourcesUrl(cwd: string): string {
  const params = new URLSearchParams({ cwd });
  return `/api/logs/sources?${params.toString()}`;
}

export function logFileUrl(
  cwd: string,
  path: string,
  options: { cursor?: string | null; tail?: number; maxLines?: number } = {},
): string {
  const params = new URLSearchParams({ cwd, path });
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.tail !== undefined) {
    params.set("tail", String(Math.max(1, Math.min(LOG_MAX_TAIL, Math.trunc(options.tail)))));
  }
  if (options.maxLines !== undefined) {
    params.set("maxLines", String(Math.max(1, Math.min(LOG_MAX_LINES, Math.trunc(options.maxLines)))));
  }
  return `/api/logs/file?${params.toString()}`;
}

export function logTaskUrl(
  cwd: string,
  runId: string,
  options: { cursor?: string | null; maxLines?: number } = {},
): string {
  const params = new URLSearchParams({ cwd });
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.maxLines !== undefined) {
    params.set("maxLines", String(Math.max(1, Math.min(LOG_MAX_LINES, Math.trunc(options.maxLines)))));
  }
  return `/api/logs/task/${encodeURIComponent(runId)}?${params.toString()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeFileInfo(value: unknown): LogFileInfo | null {
  if (!isRecord(value) || typeof value.path !== "string" || !value.path) return null;
  return {
    path: value.path,
    size: Math.max(0, asNumber(value.size)),
    modifiedAt: asNumber(value.modifiedAt),
  };
}

function normalizeRunInfo(value: unknown): LogRunInfo | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  return {
    id: value.id,
    taskId: typeof value.taskId === "string" ? value.taskId : "",
    label: typeof value.label === "string" ? value.label : "",
    command: typeof value.command === "string" ? value.command : "",
    running: value.running === true,
    exitCode: typeof value.exitCode === "number" && Number.isFinite(value.exitCode) ? value.exitCode : null,
    startedMs: asNumber(value.startedMs),
  };
}

function normalizeLines(value: unknown): LogLineData[] {
  if (!Array.isArray(value)) return [];
  const out: LogLineData[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.text !== "string") continue;
    out.push({ text: item.text, ...(item.truncated === true ? { truncated: true } : {}) });
  }
  return out;
}

function errorKindFor(status: number, body: Record<string, unknown> | null): LogClientErrorKind {
  if (status === 404) return body?.expired === true ? "expired" : "notFound";
  if (status === 403) return "forbidden";
  if (status === 400) return "badRequest";
  if (status === 422) return "nonText";
  return "http";
}

async function requestJson<T>(url: string, signal?: AbortSignal, timeoutMs = 15_000): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(url, {
      lane: "background",
      timeoutMs,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new LogClientError("Request aborted", "aborted");
    }
    throw new LogClientError(error instanceof Error ? error.message : String(error), "network");
  }
  const body = await response.json().catch(() => null) as unknown;
  if (!response.ok) {
    const record = isRecord(body) ? body : null;
    const message = record && typeof record.error === "string"
      ? record.error
      : `HTTP ${response.status}`;
    throw new LogClientError(message, errorKindFor(response.status, record), response.status);
  }
  if (!isRecord(body)) {
    throw new LogClientError("Invalid log response", "http", response.status);
  }
  return body as T;
}

export async function fetchLogSources(cwd: string, signal?: AbortSignal): Promise<LogSources> {
  const body = await requestJson<Record<string, unknown>>(logSourcesUrl(cwd), signal);
  const files = Array.isArray(body.files)
    ? body.files.map(normalizeFileInfo).filter((entry): entry is LogFileInfo => entry !== null)
    : [];
  const runs = Array.isArray(body.runs)
    ? body.runs.map(normalizeRunInfo).filter((entry): entry is LogRunInfo => entry !== null)
    : [];
  return { files, runs };
}

export async function fetchLogFile(
  cwd: string,
  path: string,
  options: { cursor?: string | null; tail?: number; maxLines?: number; signal?: AbortSignal } = {},
): Promise<LogFileResponse> {
  const body = await requestJson<Record<string, unknown>>(
    logFileUrl(cwd, path, options),
    options.signal,
  );
  if (body.source !== "file" || typeof body.cursor !== "string" || typeof body.path !== "string") {
    throw new LogClientError("Invalid log file response", "http");
  }
  const file = isRecord(body.file) ? body.file : {};
  return {
    source: "file",
    path: body.path,
    lines: normalizeLines(body.lines),
    ...(typeof body.partial === "string" ? { partial: body.partial } : {}),
    cursor: body.cursor,
    eof: body.eof === true,
    hasMore: body.hasMore === true,
    truncated: body.truncated === true,
    reset: body.reset === true,
    file: {
      size: Math.max(0, asNumber(file.size)),
      modifiedAt: asNumber(file.modifiedAt),
    },
  };
}

export async function fetchLogTask(
  cwd: string,
  runId: string,
  options: { cursor?: string | null; maxLines?: number; signal?: AbortSignal } = {},
): Promise<LogTaskResponse> {
  const body = await requestJson<Record<string, unknown>>(
    logTaskUrl(cwd, runId, options),
    options.signal,
  );
  const run = normalizeRunInfo(body.run);
  if (body.source !== "task" || typeof body.cursor !== "string" || !run) {
    throw new LogClientError("Invalid task log response", "http");
  }
  return {
    source: "task",
    run,
    lines: normalizeLines(body.lines),
    ...(typeof body.partial === "string" ? { partial: body.partial } : {}),
    cursor: body.cursor,
    truncated: body.truncated === true,
    eof: body.eof === true,
    hasMore: body.hasMore === true,
    ...(body.expired === true ? { expired: true } : {}),
  };
}
