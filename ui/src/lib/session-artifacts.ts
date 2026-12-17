import { encodeFilePathForApi, getRelativeFilePath } from "./file-paths";
import { extractWrittenFileEvents } from "./turn-written-files";
import type { AgentMessage, ToolResultMessage } from "./types";

/**
 * A file this session created or modified. The server's unified list merges
 * explicit `write` / `edit` / `apply_patch` calls with every turn checkpoint's
 * changed files (which also covers bash and script edits); the live transcript
 * only contributes the explicit tool calls already loaded in the chat.
 */
export interface SessionArtifact {
  /** Absolute path, as the tool call resolved it. */
  filePath: string;
  /** The path shown in the pane: relative to the session's cwd when inside it. */
  relativePath: string;
  /** When the last successful write's result arrived, ms. Absent in old sessions. */
  lastWriteAt?: number;
  /** How many successful writes touched this path in the scanned transcript. */
  writes: number;
  /** Latest change status from checkpoint metadata (added/modified/renamed). */
  status?: string;
  /** A rename's previous path, when the latest checkpoint event was a rename. */
  originalPath?: string;
  /** Which sources recorded this file: `tool` and/or `checkpoint`. */
  sources?: string[];
  /** The server saw the file missing on disk at scan time. */
  missing?: boolean;
}

/**
 * Fold write events into one row per file: first-seen order for equal times,
 * then newest write first. `writes` counts writes which the caller may have
 * received from more than one source, so merging lists takes the max, not a sum.
 */
export function summarizeArtifactEvents(
  events: readonly { filePath: string; timestamp?: number }[],
  cwd?: string,
): SessionArtifact[] {
  const byPath = new Map<string, SessionArtifact>();
  for (const event of events) {
    const existing = byPath.get(event.filePath);
    if (!existing) {
      byPath.set(event.filePath, {
        filePath: event.filePath,
        relativePath: getRelativeFilePath(event.filePath, cwd),
        lastWriteAt: event.timestamp,
        writes: 1,
      });
      continue;
    }
    existing.writes += 1;
    if (event.timestamp !== undefined) {
      existing.lastWriteAt = Math.max(existing.lastWriteAt ?? 0, event.timestamp);
    }
  }
  return [...byPath.values()].sort((a, b) => (
    (b.lastWriteAt ?? 0) - (a.lastWriteAt ?? 0)
    || a.relativePath.localeCompare(b.relativePath)
  ));
}

/** The artifacts of the transcript in hand (loaded messages or a full scan). */
export function collectSessionArtifacts(
  messages: readonly AgentMessage[],
  toolResults: ReadonlyMap<string, ToolResultMessage> | undefined,
  cwd?: string,
): SessionArtifact[] {
  const events: { filePath: string; timestamp?: number }[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const event of extractWrittenFileEvents(message.content, toolResults as Map<string, ToolResultMessage> | undefined, cwd)) {
      events.push({ filePath: event.filePath, timestamp: event.timestamp ?? message.timestamp });
    }
  }
  return summarizeArtifactEvents(events, cwd);
}

/**
 * Union two views of the same session (a full history scan and the live
 * transcript, which usually overlap). Per file the newest write wins; the
 * write count is the larger one, so an overlapping file is not counted twice.
 */
export function mergeSessionArtifacts(
  ...lists: readonly (readonly SessionArtifact[])[]
): SessionArtifact[] {
  const byPath = new Map<string, SessionArtifact>();
  for (const list of lists) {
    for (const artifact of list) {
      const existing = byPath.get(artifact.filePath);
      if (!existing) {
        byPath.set(artifact.filePath, { ...artifact });
        continue;
      }
      existing.writes = Math.max(existing.writes, artifact.writes);
      if (artifact.sources?.length) {
        const sources = new Set([...(existing.sources ?? []), ...artifact.sources]);
        existing.sources = [...sources].sort();
      }
      if (artifact.lastWriteAt !== undefined) {
        const newer = artifact.lastWriteAt > (existing.lastWriteAt ?? -Infinity);
        existing.lastWriteAt = Math.max(existing.lastWriteAt ?? 0, artifact.lastWriteAt);
        if (newer && artifact.status !== undefined) {
          existing.status = artifact.status;
          existing.originalPath = artifact.originalPath;
        }
      } else if (existing.status === undefined && artifact.status !== undefined) {
        existing.status = artifact.status;
        existing.originalPath = artifact.originalPath;
      }
    }
  }
  return [...byPath.values()].sort((a, b) => (
    (b.lastWriteAt ?? 0) - (a.lastWriteAt ?? 0)
    || a.relativePath.localeCompare(b.relativePath)
  ));
}

/**
 * Which artifacts no longer exist on disk. Writes are history, not a directory
 * listing: a file written and later deleted or renamed stays in the session.
 * Metadata is checked in the browser with a small worker pool; a file the server
 * cannot reach (a transient error, a forbidden root) is left as openable and
 * the viewer reports the actual error.
 */
export async function findMissingArtifacts(
  artifacts: readonly SessionArtifact[],
  {
    sessionId,
    signal,
    concurrency = 6,
    fetchImpl = fetch,
  }: {
    sessionId?: string | null;
    signal?: AbortSignal;
    concurrency?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Set<string>> {
  const paths = [...new Set(artifacts.map((artifact) => artifact.filePath))];
  const missing = new Set<string>();
  let next = 0;

  const worker = async () => {
    while (next < paths.length) {
      const filePath = paths[next++];
      try {
        const params = new URLSearchParams({ type: "meta" });
        if (sessionId) params.set("sessionId", sessionId);
        const response = await fetchImpl(
          `/api/files/${encodeFilePathForApi(filePath)}?${params.toString()}`,
          { signal },
        );
        if (response.status === 404) missing.add(filePath);
      } catch (error) {
        if (signal?.aborted) throw error;
        // A transient failure must not pretend the artifact was deleted.
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker));
  return missing;
}

/**
 * Ask the server for the session's artifacts: explicit write/edit/apply_patch
 * calls plus every turn checkpoint's changed files (which covers bash and
 * script edits). The merge and disk check happen server-side in one pass.
 */
export async function loadSessionArtifacts({
  sessionId,
  leafId,
  signal,
}: {
  sessionId: string;
  leafId?: string | null;
  signal?: AbortSignal;
}): Promise<SessionArtifact[]> {
  const params = new URLSearchParams();
  if (leafId) params.set("leafId", leafId);
  const query = params.toString();
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/artifacts${query ? `?${query}` : ""}`,
    { signal },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json() as { artifacts?: SessionArtifact[] };
  return Array.isArray(data.artifacts) ? data.artifacts : [];
}
