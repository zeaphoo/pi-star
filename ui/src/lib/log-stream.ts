/**
 * Pure state and polling helpers for one log tab view.
 *
 * The server cursor is the source of truth: responses append only what came
 * after it, `reset` replaces the buffer, and clearing the view keeps the
 * cursor so following resumes from new data rather than replaying history.
 */

import { stripAnsi } from "./ansi";
import type { LogLineData, LogFileResponse, LogTaskResponse } from "./log-client";

export const MAX_LOG_LINES = 2000;
export const MAX_LOG_BYTES = 2 * 1024 * 1024;
export const LOG_POLL_INTERVAL_MS = 800;
export const MAX_LOG_RETRIES = 5;
export const LOG_ERROR_BACKOFF_MS = [800, 1600, 3200, 5000, 8000] as const;

export interface LogLineItem {
  id: number;
  text: string;
  truncated?: boolean;
}

export interface LogStreamState {
  lines: LogLineItem[];
  partial: string | null;
  cursor: string | null;
  nextId: number;
  bytes: number;
  droppedOldest: boolean;
  serverTruncated: boolean;
  resetNotice: boolean;
}

export function emptyLogStream(): LogStreamState {
  return {
    lines: [],
    partial: null,
    cursor: null,
    nextId: 1,
    bytes: 0,
    droppedOldest: false,
    serverTruncated: false,
    resetNotice: false,
  };
}

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

export function enforceLogLimits(
  lines: LogLineItem[],
  maxLines = MAX_LOG_LINES,
  maxBytes = MAX_LOG_BYTES,
): { lines: LogLineItem[]; bytes: number; dropped: boolean } {
  let bytes = lines.reduce((sum, line) => sum + utf8Bytes(line.text), 0);
  let start = 0;
  while (
    start < lines.length
    && (lines.length - start > maxLines || (bytes > maxBytes && start < lines.length - 1))
  ) {
    bytes -= utf8Bytes(lines[start].text);
    start += 1;
  }
  if (start === 0) return { lines, bytes, dropped: false };
  return { lines: lines.slice(start), bytes, dropped: true };
}

type LogResponse = LogFileResponse | LogTaskResponse;

/** Fold one server response into the tab's in-memory stream. */
export function applyLogResponse(state: LogStreamState, response: LogResponse): LogStreamState {
  const reset = "reset" in response && response.reset === true;
  let nextId = state.nextId;
  const incoming: LogLineItem[] = response.lines.map((line: LogLineData) => ({
    id: nextId++,
    text: stripAnsi(line.text),
    ...(line.truncated ? { truncated: true } : {}),
  }));
  const combined = reset ? incoming : [...state.lines, ...incoming];
  const limited = enforceLogLimits(combined);
  const partialBytes = response.partial ? utf8Bytes(response.partial) : 0;
  return {
    lines: limited.lines,
    partial: response.partial !== undefined ? stripAnsi(response.partial) : null,
    cursor: response.cursor,
    nextId,
    bytes: limited.bytes + partialBytes,
    droppedOldest: reset ? limited.dropped : state.droppedOldest || limited.dropped,
    serverTruncated: reset ? response.truncated : state.serverTruncated || response.truncated,
    resetNotice: reset ? true : state.resetNotice,
  };
}

/** Clear loaded rows from the view while keeping the cursor to follow new data. */
export function clearLogStreamView(state: LogStreamState): LogStreamState {
  return {
    ...state,
    lines: [],
    partial: null,
    bytes: 0,
    droppedOldest: false,
    resetNotice: false,
  };
}

export interface LogPollState {
  active: boolean;
  follow: boolean;
  paused: boolean;
  failedAttempts: number;
  stopped: boolean;
}

export function shouldPollLog(state: LogPollState): boolean {
  return state.active && state.follow && !state.paused && !state.stopped;
}

/** Delay before the next poll, or null when polling must stop. */
export function nextLogPollDelay(
  state: LogPollState,
  baseInterval = LOG_POLL_INTERVAL_MS,
): number | null {
  if (!shouldPollLog(state)) return null;
  if (state.failedAttempts <= 0) return baseInterval;
  if (state.failedAttempts > MAX_LOG_RETRIES) return null;
  const index = Math.min(state.failedAttempts - 1, LOG_ERROR_BACKOFF_MS.length - 1);
  return Math.max(baseInterval, LOG_ERROR_BACKOFF_MS[index]);
}

export function logErrorBackoff(attempt: number): number {
  const index = Math.min(Math.max(0, attempt - 1), LOG_ERROR_BACKOFF_MS.length - 1);
  return LOG_ERROR_BACKOFF_MS[index];
}
