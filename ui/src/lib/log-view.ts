/**
 * Pure display logic for the log tab: case-insensitive search highlighting,
 * level filtering and URL / `path:line` link segmentation.
 */

import { canonicalPreviewUrl } from "./preview-urls";
import { detectLogLevel, type LogLevel } from "./log-level";

export interface LogDisplayLine {
  id: number;
  text: string;
  truncated?: boolean;
}

export interface MatchRange {
  start: number;
  end: number;
}

export interface LogViewRow {
  id: number;
  text: string;
  truncated?: boolean;
  level: LogLevel;
  matches: MatchRange[];
}

export function findMatchRanges(text: string, query: string): MatchRange[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const haystack = text.toLowerCase();
  const ranges: MatchRange[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    ranges.push({ start: index, end: index + needle.length });
    from = index + Math.max(1, needle.length);
  }
  return ranges;
}

export function filterLogRows(
  lines: readonly LogDisplayLine[],
  query: string,
  level: "all" | LogLevel,
): LogViewRow[] {
  const trimmed = query.trim();
  const out: LogViewRow[] = [];
  for (const line of lines) {
    const detected = detectLogLevel(line.text);
    if (level !== "all" && detected !== level) continue;
    const matches = trimmed ? findMatchRanges(line.text, trimmed) : [];
    if (trimmed && matches.length === 0) continue;
    out.push({
      id: line.id,
      text: line.text,
      truncated: line.truncated,
      level: detected,
      matches,
    });
  }
  return out;
}

export type LogLinkSegment =
  | { kind: "text"; text: string }
  | { kind: "url"; text: string; url: string }
  | { kind: "file"; text: string; path: string; line: number; column?: number };

const URL_RE = /https?:\/\/[^\s"'`<>]+/gi;
const FILE_LINE_RE =
  /(?<![A-Za-z0-9_./:\\-])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9_-]+):(\d+)(?::(\d+))?(?![A-Za-z0-9_])/g;

function trimUrl(raw: string): string {
  let end = raw.length;
  while (end > 0 && /[.,;:!?'"`)\]}]+$/.test(raw.slice(0, end).slice(-1))) {
    end -= 1;
  }
  // Keep balanced trailing parentheses if the URL itself contains one.
  while (end > 0 && raw[end - 1] === ")" && (raw.slice(0, end).match(/\(/g)?.length ?? 0) >= (raw.slice(0, end).match(/\)/g)?.length ?? 0)) {
    end -= 1;
  }
  return raw.slice(0, end);
}

/**
 * Split one log line into plain text, preview URLs and `path:line[:col]`
 * links. URLs are recognised first so `http://host/a.ts:1` never becomes a
 * file link; malformed or missing paths simply remain text.
 */
export function parseLogSegments(text: string): LogLinkSegment[] {
  const urls: Array<{ start: number; end: number; raw: string; url: string }> = [];
  for (const match of text.matchAll(URL_RE)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const cleaned = trimUrl(raw);
    const url = canonicalPreviewUrl(cleaned);
    if (!url || !cleaned) continue;
    urls.push({ start, end: start + cleaned.length, raw: cleaned, url });
  }

  // Mask URL spans with same-length filler so path:line detection cannot fire
  // inside them and offsets still point into the original line.
  let masked = text;
  const ordered = [...urls].sort((a, b) => b.start - a.start);
  for (const entry of ordered) {
    masked = masked.slice(0, entry.start)
      + "\u0000".repeat(entry.end - entry.start)
      + masked.slice(entry.end);
  }

  interface Candidate {
    start: number;
    end: number;
    segment: LogLinkSegment;
  }
  const candidates: Candidate[] = urls.map((entry) => ({
    start: entry.start,
    end: entry.end,
    segment: { kind: "url", text: entry.raw, url: entry.url },
  }));
  for (const match of masked.matchAll(FILE_LINE_RE)) {
    const start = match.index ?? 0;
    const raw = match[0];
    // Recover the original text at the same offsets (URLs were masked, so no
    // URL can overlap this match).
    const original = text.slice(start, start + raw.length);
    const line = Number(match[2]);
    const column = match[3] ? Number(match[3]) : undefined;
    if (!Number.isSafeInteger(line) || line < 1) continue;
    if (column !== undefined && (!Number.isSafeInteger(column) || column < 1)) continue;
    const path = match[1];
    candidates.push({
      start,
      end: start + raw.length,
      segment: {
        kind: "file",
        text: original,
        path,
        line,
        ...(column !== undefined ? { column } : {}),
      },
    });
  }
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const segments: LogLinkSegment[] = [];
  let cursor = 0;
  for (const candidate of candidates) {
    if (candidate.start < cursor) continue;
    if (candidate.start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, candidate.start) });
    }
    segments.push(candidate.segment);
    cursor = candidate.end;
  }
  if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });
  if (segments.length === 0) segments.push({ kind: "text", text });
  return segments;
}
