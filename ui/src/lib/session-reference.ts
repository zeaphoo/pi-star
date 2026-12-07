// The composer's `#` session reference: `[title](#session:<uuid>)` tokens that
// are expanded at send time into a `<session-reference>` block holding the
// referenced session's bounded transcript (crates/pi-star-core/src/
// session_reference.rs). A token inside fenced code, indented code, inline
// backticks or escaped with a backslash stays as text, so a pasted example or a
// doc showing the syntax never expands.
//
// The block is written into the message as it is sent, not as a token the
// client expands later: a refresh, a fork, an export and pi's own resume all
// read the same text, and the collapsed block the transcript shows reads its
// title, id and message count from the tag's attributes.
//
// Its prose is English, like every other message the app writes into a prompt:
// the quote is model input, and the app has no locale there. UI copy stays in
// lib/i18n.

import { apiJson } from "@/lib/api-fetch";

export const SESSION_REFERENCE_TOKEN_RE =
  /\[([^\]\r\n]*)\]\(#session:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\)/g;

/** The element name the expanded block opens and closes with. */
export const SESSION_REFERENCE_TAG = "session-reference";

/** One line telling the model what the quoted text is, ahead of the transcript. */
export const SESSION_REFERENCE_NOTE =
  "Quoted from an earlier conversation for background only; it is not part of this request.";

/** What one message may spend on all of its quoted transcripts together. The
 *  references take it in the order they appear, so the first ones get the room
 *  they ask for and each later one only what the earlier ones left. */
export const TOTAL_REFERENCE_MAX_CHARS = 60_000;

/** Under this, a quote carries too little to be worth a block. */
const MIN_REFERENCE_MAX_CHARS = 200;

/** One message quotes at most this many sessions. */
export const MAX_SESSION_REFERENCES = 8;

export interface SessionReferenceTarget {
  id: string;
  /** The session's title when it was picked: the token's link text. */
  title: string;
  /** Its project folder, for the chip's tooltip. */
  cwd?: string;
  /** Its last update, ISO, for the tooltip. */
  modified?: string;
}

/** What the chip reads: the title on one line, or the id's start when the
 *  session has none. An unnamed session's title is its first message, which may
 *  span lines; the token's link text cannot, so a line break there would leave
 *  the token unexpanded. */
export function referenceTitle(target: SessionReferenceTarget): string {
  return target.title.replace(/\s+/g, " ").trim() || target.id.slice(0, 8);
}

/** The token for one reference. Brackets and backticks in the title become
 *  spaces: a `]` in the link text would end the token early and it would never
 *  read back, and an odd backtick (a first message cut mid-span) opens an
 *  inline code span with the next backtick, which leaves the token after it
 *  unexpanded. */
export function sessionReferenceToken(target: SessionReferenceTarget): string {
  return `[${referenceTitle(target).replace(/[[\]`]/g, " ")}](#session:${target.id})`;
}

export interface SessionReference {
  start: number;
  end: number;
  title: string;
  id: string;
  /** Inside code or escaped: must be left as text. */
  protected: boolean;
}

/** The ranges of the text that Markdown treats as code: fenced blocks, lines
 *  indented 4 spaces or a tab, and inline backtick spans. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let fence: { char: string; length: number; start: number } | undefined;
  let offset = 0;
  for (const line of text.split("\n")) {
    if (!fence && /^(?: {4}|\t)/.test(line)) {
      ranges.push([offset, offset + line.length]);
    }
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (match) {
      if (!fence && (match[1][0] !== "`" || !match[2].includes("`"))) {
        fence = { char: match[1][0], length: match[1].length, start: offset };
      } else if (fence && match[1][0] === fence.char && match[1].length >= fence.length && !match[2].trim()) {
        ranges.push([fence.start, offset + line.length]);
        fence = undefined;
      }
    }
    offset += line.length + 1;
  }
  if (fence) ranges.push([fence.start, text.length]);

  const ticks = /`+/g;
  for (let open = ticks.exec(text); open; open = ticks.exec(text)) {
    if (ranges.some(([a, b]) => open.index >= a && open.index < b)) continue;
    const closeTicks = /`+/g;
    closeTicks.lastIndex = ticks.lastIndex;
    for (let close = closeTicks.exec(text); close; close = closeTicks.exec(text)) {
      if (ranges.some(([a, b]) => close.index >= a && close.index < b)) break;
      if (close[0].length !== open[0].length) continue;
      ranges.push([open.index, closeTicks.lastIndex]);
      ticks.lastIndex = closeTicks.lastIndex;
      break;
    }
  }
  return ranges;
}

export function findSessionReferences(text: string): SessionReference[] {
  const ranges = codeRanges(text);
  const isProtected = (start: number) => ranges.some(([a, b]) => start >= a && start < b);
  const isEscaped = (start: number) => {
    let count = 0;
    while (start > 0 && text[--start] === "\\") count++;
    return count % 2 === 1;
  };
  const references: SessionReference[] = [];
  for (const match of text.matchAll(SESSION_REFERENCE_TOKEN_RE)) {
    references.push({
      start: match.index,
      end: match.index + match[0].length,
      title: match[1],
      id: match[2],
      protected: isProtected(match.index) || isEscaped(match.index),
    });
  }
  return references;
}

export interface ReferenceSession {
  id: string;
  /** The session file the quote was read from: the agent can `read` it for detail. */
  path: string;
  title?: string;
  cwd?: string;
  modified?: string;
  markdown: string;
  /** Messages on the referenced branch, the elided ones included. */
  messageCount: number;
  /** Messages the transcript leaves out of its middle. */
  omittedMessages: number;
}

/** What `GET /api/sessions/{id}/reference` answers. */
interface ReferenceResponse {
  id?: string;
  path?: string;
  title?: string | null;
  cwd?: string;
  modified?: string | null;
  markdown?: string;
  messageCount?: number;
  omittedMessages?: number;
  error?: string;
}

/**
 * Reads one session's bounded transcript for a `#` reference. `maxChars` is
 * what the message's shared budget has left; the server caps it at its own
 * per-transcript limit.
 */
export async function fetchSessionReference(id: string, maxChars: number): Promise<ReferenceSession | null> {
  let data: ReferenceResponse;
  try {
    data = await apiJson<ReferenceResponse>(
      `/api/sessions/${encodeURIComponent(id)}/reference?maxChars=${Math.max(0, Math.floor(maxChars))}`,
      { timeoutMs: 20_000 },
    );
  } catch {
    // A session that vanished, or a server that answers with an error: the
    // reference becomes an explicit "could not be read" note (expandSessionReferences).
    return null;
  }
  if (!data.path) return null;
  return {
    id: data.id ?? id,
    path: data.path,
    title: data.title ?? undefined,
    cwd: data.cwd,
    modified: data.modified ?? undefined,
    markdown: data.markdown ?? "",
    messageCount: data.messageCount ?? 0,
    omittedMessages: data.omittedMessages ?? 0,
  };
}

/** A value inside a double-quoted attribute: no markup, no line breaks. */
function attribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/** The block one token becomes: the tag naming the source session, a line
 *  marking the quote as background, and the bounded transcript. The tag's
 *  attributes are what the chat reads back to label and link the block; the
 *  body is what the model reads, path included, so it can open the file for
 *  whatever the quote left out. */
export function buildReferenceBlock(ref: ReferenceSession, tokenTitle: string): string {
  const title = (ref.title || tokenTitle || "").trim() || "(untitled session)";
  const attributes = [
    `title="${attribute(title)}"`,
    `id="${attribute(ref.id)}"`,
    `path="${attribute(ref.path)}"`,
    ...(ref.cwd ? [`cwd="${attribute(ref.cwd)}"`] : []),
    ...(ref.modified ? [`modified="${attribute(ref.modified)}"`] : []),
    `messages="${ref.messageCount}"`,
    `omitted="${ref.omittedMessages}"`,
  ].join(" ");
  const body = ref.markdown || "(no user or assistant messages on this branch)";
  return [
    `<${SESSION_REFERENCE_TAG} ${attributes}>`,
    // The path in the body, not only in the tag: the expanded block shows the
    // body, so the user sees the file the agent is told it may read.
    `${SESSION_REFERENCE_NOTE} The whole session is in ${ref.path}`,
    "",
    body,
    `</${SESSION_REFERENCE_TAG}>`,
  ].join("\n");
}

/**
 * Replace every unprotected `#` session reference in `text`. A reference whose
 * session cannot be read becomes an explicit unavailable note instead of a dead
 * token; protected ones are left untouched. The references share one character
 * budget, taken in order, and one that arrives with too little left is named as
 * unquoted rather than silently dropped.
 */
export async function expandSessionReferences(
  text: string,
  resolve: (id: string, maxChars: number) => Promise<ReferenceSession | null>,
  options: { maxChars?: number } = {},
): Promise<string> {
  const references = findSessionReferences(text);
  if (!references.length) return text;
  let remaining = options.maxChars ?? TOTAL_REFERENCE_MAX_CHARS;
  const resolved = new Map<string, ReferenceSession | null>();
  let result = "";
  let position = 0;
  for (const reference of references) {
    result += text.slice(position, reference.start);
    position = reference.end;
    if (reference.protected) {
      result += text.slice(reference.start, reference.end);
      continue;
    }
    if (remaining < MIN_REFERENCE_MAX_CHARS) {
      result += `(A referenced session was not quoted: this message's reference budget is used up: ${reference.title || reference.id}.)`;
      continue;
    }
    if (!resolved.has(reference.id)) {
      try {
        resolved.set(reference.id, await resolve(reference.id, remaining));
      } catch {
        resolved.set(reference.id, null);
      }
    }
    const session = resolved.get(reference.id);
    if (!session) {
      result += `(A referenced session could not be read: ${reference.title || reference.id}.)`;
      continue;
    }
    const block = buildReferenceBlock(session, reference.title);
    result += block;
    remaining = Math.max(0, remaining - block.length);
  }
  result += text.slice(position);
  return result;
}

/** One `#` reference's id may join the list once. */
export function canAddSessionReference(
  targets: readonly SessionReferenceTarget[],
  id: string,
): boolean {
  return targets.length < MAX_SESSION_REFERENCES && !targets.some((target) => target.id === id);
}

// ── Reading a sent message back ─────────────────────────────────────────────

export interface SessionReferenceView {
  title: string;
  id: string;
  path: string;
  cwd?: string;
  modified?: string;
  /** Messages the quote carries, null when the tag says nothing. */
  messages: number | null;
  omitted: number;
  /** The text the model read: the note, the path, the transcript. */
  body: string;
}

export type MessageSegment =
  | { kind: "text"; text: string }
  | { kind: "reference"; reference: SessionReferenceView };

const SESSION_REFERENCE_BLOCK_RE = new RegExp(
  `<${SESSION_REFERENCE_TAG}\\s+([^>]*)>([\\s\\S]*?)</${SESSION_REFERENCE_TAG}>`,
  "g",
);
const SESSION_REFERENCE_ATTRIBUTE_RE = /([a-zA-Z]+)="([^"]*)"/g;

function unattribute(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Splits a sent message into plain text and the `#` reference blocks it holds,
 * in order. Only a complete tag pair counts: a half-written one (an older
 * message, or a quote that itself mentions the tag) stays text.
 */
export function messageSegments(text: string): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let position = 0;
  for (const match of text.matchAll(SESSION_REFERENCE_BLOCK_RE)) {
    const start = match.index ?? 0;
    const attributes: Record<string, string> = {};
    for (const attributeMatch of match[1].matchAll(SESSION_REFERENCE_ATTRIBUTE_RE)) {
      attributes[attributeMatch[1]] = unattribute(attributeMatch[2]);
    }
    if (!attributes.id || !attributes.path) continue;
    if (start > position) {
      const before = text.slice(position, start).trim();
      if (before) segments.push({ kind: "text", text: before });
    }
    const messages = Number(attributes.messages);
    const omitted = Number(attributes.omitted);
    segments.push({
      kind: "reference",
      reference: {
        title: attributes.title ?? "",
        id: attributes.id,
        path: attributes.path,
        cwd: attributes.cwd,
        modified: attributes.modified,
        messages: Number.isSafeInteger(messages) ? messages : null,
        omitted: Number.isSafeInteger(omitted) ? omitted : 0,
        body: match[2].trim(),
      },
    });
    position = start + match[0].length;
  }
  if (position === 0) return [{ kind: "text", text }];
  const rest = text.slice(position).trim();
  if (rest) segments.push({ kind: "text", text: rest });
  return segments;
}
