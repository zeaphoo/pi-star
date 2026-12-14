/**
 * Preview candidates: the loopback URLs an app already prints about itself.
 *
 * A dev server announces the one thing a preview needs on stdout — `Local:
 * http://localhost:5173/` — and every framework writes some variant of it. That
 * text is the cheapest possible discovery: no process inspection, no platform
 * code, no new endpoint. The server-side registry described in
 * `openspec/changes/app-preview` can add process/port rules later; this module
 * stays the shared text rule, so the terminal and a task's output ring agree on
 * what counts as a previewable URL.
 *
 * The candidates live in memory only. A URL is a property of a running server,
 * not something to remember after it exits; the chosen target is persisted per
 * project by `preview-workspace.ts`.
 */

export interface PreviewCandidate {
  /** Canonical URL; `0.0.0.0` is already rewritten to `127.0.0.1`. */
  url: string;
  /** First sighting, epoch ms. The list keeps the newest last. */
  firstSeen: number;
}

/**
 * Loopback and private hosts only. A dev server prints docs links too
 * (`https://vitejs.dev`), and those are not what this panel can show. The
 * scheme is optional in the pattern so `localhost:5173` typed by hand matches.
 */
const HOST =
  "(?:localhost|127(?:\\.[0-9]{1,3}){3}|0\\.0\\.0\\.0|\\[::1?\\]|10(?:\\.[0-9]{1,3}){3}|192\\.168(?:\\.[0-9]{1,3}){2}|172\\.(?:1[6-9]|2[0-9]|3[01])(?:\\.[0-9]{1,3}){2})";
const URL_IN_TEXT = new RegExp(`https?:\\/\\/${HOST}(?::[0-9]{1,5})?(?:[/?#][^\\s"'\`<>]*)?`, "gi");

/** What trimming keeps off a match: a URL inside punctuation or a box frame. */
const TRAILING = /[\s.,;:!?'"`)\]}>│┃║|]+$/;

const ANSI =
  /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

/** The text a terminal or a log file really says: escape sequences removed. */
export function printableText(text: string): string {
  return text.replace(ANSI, "").replace(/\r/g, "");
}

/** Schemes a preview can never open; they are not hosts with a port. */
const OTHER_SCHEME = /^(?:file|javascript|data|ftp|ftps|ws|wss|blob|about|chrome|mailto|tel|vbscript):/i;

/**
 * Canonical form of one URL, or null when it is not a URL a preview can open.
 * A bare `localhost:5173` is what a person types; the browser needs the scheme.
 */
export function canonicalPreviewUrl(raw: string): string | null {
  const value = raw.trim().replace(TRAILING, "");
  if (!value) return null;
  if (OTHER_SCHEME.test(value)) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  // `0.0.0.0` is a bind address, not a destination: the same server answers on
  // loopback, and that is the only spelling a browser can be pointed at.
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]" || url.hostname === "::") url.hostname = "[::1]";
  // A fragment is page state, not part of the target.
  url.hash = "";
  return url.href;
}

/** Raw match plus its end offset: the terminal tap needs to know whether a
 *  match ran into the end of the buffer. */
function matchUrls(text: string): Array<{ raw: string; url: string; end: number }> {
  const printable = printableText(text);
  const out: Array<{ raw: string; url: string; end: number }> = [];
  for (const match of printable.matchAll(URL_IN_TEXT)) {
    const url = canonicalPreviewUrl(match[0]);
    if (!url) continue;
    out.push({ raw: match[0], url, end: (match.index ?? 0) + match[0].length });
  }
  return out;
}

/** Every distinct previewable URL in a piece of text, first occurrence first. */
export function extractPreviewUrls(
  text: string,
  options: { excludeOrigins?: readonly string[] } = {},
): string[] {
  const excluded = new Set(
    (options.excludeOrigins ?? []).map((origin) => canonicalPreviewUrl(origin) ?? origin),
  );
  const seen = new Set<string>();
  const found: string[] = [];
  for (const { url } of matchUrls(text)) {
    if (seen.has(url) || excluded.has(url)) continue;
    seen.add(url);
    found.push(url);
  }
  return found;
}

/**
 * The same page on the proxy's origin: scheme, host and port replaced, path,
 * query and fragment kept. A target's root-relative URLs rely on the proxy
 * living at an origin root, so nothing is prefixed to the path.
 */
export function proxyPreviewUrl(proxyOrigin: string, targetUrl: string): string | null {
  const base = parseHttpUrl(proxyOrigin);
  // The fragment is page state and never reaches a server; keeping it means a
  // proxied link still lands on the section the target's own URL named.
  const wanted = parseHttpUrl(targetUrl);
  if (!base || !wanted) return null;
  return `${base.origin}${wanted.pathname}${wanted.search}${wanted.hash}`;
}

/** A URL that is already understood as http(s), or null. */
function parseHttpUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

// ── The terminal's tap ──────────────────────────────────────────────────────
// A PTY frame is not a line, so a URL can arrive in two pieces. Keep a small
// tail per terminal: enough to finish a split line, far too small to grow.

const TAIL_BYTES = 2048;
const tails = new Map<string, string>();
const candidates = new Map<string, PreviewCandidate>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Record the URLs a terminal frame printed. Called from the PTY data path. */
export function reportTerminalOutput(id: string, data: string): void {
  if (!data) return;
  const tail = `${tails.get(id) ?? ""}${data}`;
  tails.set(id, tail.length > TAIL_BYTES ? tail.slice(-TAIL_BYTES) : tail);
  const printable = printableText(tail);
  // A shell echoes a typed command one character at a time, so a frame can end
  // in the middle of `localhost:5173`. A match is final only when the buffer
  // says the URL ended (whitespace, a quote or a bracket after it); anything
  // else — including the end of the buffer — may still grow, and the next frame
  // re-reads the whole tail to complete it.
  const stable = matchUrls(tail).filter(({ end }) => /[\s"'`<>]/.test(printable.slice(end)));
  const fresh = stable
    .map(({ url }) => url)
    .filter((url, index, urls) => urls.indexOf(url) === index && !candidates.has(url));
  if (fresh.length === 0) return;
  const now = Date.now();
  for (const url of fresh) candidates.set(url, { url, firstSeen: now });
  notify();
}

/** Add URLs found elsewhere (a task run's output, a pasted list). */
export function rememberPreviewUrls(urls: readonly string[]): void {
  const now = Date.now();
  let changed = false;
  for (const raw of urls) {
    const url = canonicalPreviewUrl(raw);
    if (!url || candidates.has(url)) continue;
    candidates.set(url, { url, firstSeen: now });
    changed = true;
  }
  if (changed) notify();
}

/** Newest last: the server a user just started is the one they want. */
export function previewCandidates(): PreviewCandidate[] {
  return [...candidates.values()].sort((a, b) => a.firstSeen - b.firstSeen);
}

export function forgetPreviewCandidate(url: string): void {
  if (candidates.delete(url)) notify();
}

/** Drop every remembered candidate; a terminal that closed owns nothing here. */
export function forgetTerminalOutput(id: string): void {
  tails.delete(id);
}

export function subscribePreviewCandidates(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only: the process-wide maps are otherwise shared between cases. */
export function resetPreviewCandidates(): void {
  tails.clear();
  candidates.clear();
  notify();
}
