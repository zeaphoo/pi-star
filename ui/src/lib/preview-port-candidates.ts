/**
 * Process-port candidates discovered by the server's `/api/previews/ports`.
 *
 * The text URL rule stays in `preview-urls.ts`; this module normalizes the
 * server response and merges it with text candidates and recent history for
 * the preview picker. Loopback spellings of the same port (`localhost`,
 * `127.0.0.1`, `[::1]`) are one service so a printed `localhost:5173/app` is
 * never duplicated by a discovered `127.0.0.1:5173`.
 */

import { canonicalPreviewUrl, type PreviewCandidate } from "./preview-urls";

export interface PortCandidate {
  url: string;
  host: string;
  port: number;
  processName?: string;
  status?: number;
  title?: string;
}

export type PreviewSuggestionSource = "text" | "process" | "history";

export interface PreviewSuggestion {
  url: string;
  source: PreviewSuggestionSource;
  processName?: string;
  status?: number;
  title?: string;
}

export type PreviewPortScanState = "idle" | "scanning" | "ready" | "error";

export const MAX_PORT_CANDIDATES = 64;
export const MAX_PREVIEW_SUGGESTIONS = 12;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function cleanLabel(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

/** Validate and canonicalize the API response; malformed entries are dropped. */
export function normalizePortCandidates(value: unknown): PortCandidate[] {
  if (!Array.isArray(value)) return [];
  const out: PortCandidate[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isObject(item)) continue;
    if (typeof item.url !== "string") continue;
    const url = canonicalPreviewUrl(item.url);
    if (!url) continue;
    const parsed = new URL(url);
    const defaultPort = parsed.protocol === "https:" ? 443 : 80;
    const port = typeof item.port === "number" && Number.isInteger(item.port)
      ? item.port
      : parsed.port ? Number(parsed.port) : defaultPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const key = candidateServiceKey(url);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const host = typeof item.host === "string" && item.host.trim()
      ? item.host.trim().slice(0, 128)
      : parsed.hostname;
    const status = typeof item.status === "number" && Number.isFinite(item.status)
      ? Math.trunc(item.status)
      : undefined;
    out.push({
      url,
      host,
      port,
      processName: cleanLabel(item.processName, 64),
      status,
      title: cleanLabel(item.title, 200),
    });
    if (out.length >= MAX_PORT_CANDIDATES) break;
  }
  return out;
}

/**
 * The identity used to dedupe candidates: loopback aliases share one key per
 * port, while other hosts keep host:port (matching the preview registry's
 * origin rules closely enough for a picker).
 */
export function candidateServiceKey(raw: string): string | null {
  const canonical = canonicalPreviewUrl(raw);
  if (!canonical) return null;
  let url: URL;
  try {
    url = new URL(canonical);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  if (
    host === "localhost"
    || host === "::1"
    || host === "[::1]"
    || host === "127.0.0.1"
    || /^127\./.test(host)
  ) {
    return `loopback:${port}`;
  }
  return `${host}:${port}`;
}

export interface MergeSuggestionsInput {
  /** Text-rule candidates in first-seen order (newest last). */
  text: readonly PreviewCandidate[];
  /** Process-discovery candidates from the server. */
  port: readonly PortCandidate[];
  /** Recent project URLs, newest last. */
  history: readonly string[];
  limit?: number;
}

/**
 * Order: printed URL candidates (newest first), then process candidates, then
 * recent history. Text/history win over a process candidate of the same
 * service; a process candidate never overwrites a printed path.
 */
export function mergePreviewSuggestions({
  text,
  port,
  history,
  limit = MAX_PREVIEW_SUGGESTIONS,
}: MergeSuggestionsInput): PreviewSuggestion[] {
  const out: PreviewSuggestion[] = [];
  const seenKeys = new Set<string>();
  const push = (
    raw: string,
    source: PreviewSuggestionSource,
    meta?: Pick<PreviewSuggestion, "processName" | "status" | "title">,
  ) => {
    if (out.length >= limit) return;
    const url = canonicalPreviewUrl(raw);
    if (!url) return;
    const key = candidateServiceKey(url);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push({ url, source, ...meta });
  };
  for (const candidate of [...text].reverse()) {
    push(candidate.url, "text");
  }
  for (const candidate of port) {
    push(candidate.url, "process", {
      processName: candidate.processName,
      status: candidate.status,
      title: candidate.title,
    });
  }
  for (const entry of [...history].reverse()) {
    push(entry, "history");
  }
  return out;
}
