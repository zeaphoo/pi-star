// Bounded in-memory snapshot of one session's rendered view, so switching back
// to a recently visited session shows history immediately while a background
// freshness check runs.
//
// Constraints (deliberate):
// - Page-memory only. Never localStorage/IndexedDB/Service Worker, never sent
//   anywhere. Cleared by a full page reload by design.
// - LRU: at most MAX_SESSIONS sessions and MAX_TOTAL_BYTES serialized bytes;
//   oversize or error snapshots are simply not cached.
// - Only *settled history* is cached: the confirmed message window, entry ids,
//   active leaf, pagination cursor, summary tree, and display stats. Never
//   streaming state, queued messages, run state, or SSE objects.

import type { AgentMessage } from "./types";

export interface SessionViewSnapshot {
	sessionId: string;
	/** Opaque server revision the snapshot was validated against. */
	revision: string;
	messages: AgentMessage[];
	entryIds: string[];
	leafId: string | null;
	/** Oldest entry id currently loaded — the pagination cursor. */
	oldestEntryId: string | null;
	/** Anchor entry starting the leading turn, even when outside the loaded window. */
	leadingTurnAnchorEntryId?: string | null;
	hasMore: boolean;
	/** Turns before `oldestEntryId` (the server's `turnsBefore`). */
	turnsBefore: number;
	/** Summary-format branch tree (no bodies) when the server sent one. */
	summaryTree?: unknown;
	/** pi's entry labels, by the id of the entry each marks, when the session has any. */
	labels?: Record<string, string>;
	thinkingLevel: string;
	model: { provider: string; modelId: string } | null;
	stats?: unknown;
	totalActiveMs?: number;
	/** Ids of history pages the user already paged in beyond the first window. */
	loadedEntryIds: string[];
	savedAt: number;
}

const MAX_SESSIONS = 8;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const TTL_MS = 10 * 60_000;

declare global {
	var __piSessionViewCache: Map<string, SessionViewSnapshot> | undefined;
}

function cache(): Map<string, SessionViewSnapshot> {
	if (!globalThis.__piSessionViewCache) globalThis.__piSessionViewCache = new Map();
	return globalThis.__piSessionViewCache;
}

// A snapshot's size, measured once when it is stored: its messages are never
// mutated in place. Summing stored sizes replaced a JSON.stringify of every
// cached session (up to 32 MB) on each store, which ran at every run's end,
// compaction and session switch.
const snapshotSizes = new WeakMap<SessionViewSnapshot, number>();

function snapshotBytes(snapshot: SessionViewSnapshot): number {
	const known = snapshotSizes.get(snapshot);
	if (known !== undefined) return known;
	let bytes: number;
	try {
		bytes = JSON.stringify(snapshot).length;
	} catch {
		// Circular or non-serializable payload — treat as oversize.
		bytes = Number.MAX_SAFE_INTEGER;
	}
	snapshotSizes.set(snapshot, bytes);
	return bytes;
}

function evictToFit(): void {
	const store = cache();
	while (store.size > MAX_SESSIONS) {
		const oldestKey = store.keys().next().value;
		if (oldestKey === undefined) break;
		store.delete(oldestKey);
	}
	let total = 0;
	for (const snapshot of store.values()) total += snapshotBytes(snapshot);
	while (total > MAX_TOTAL_BYTES && store.size > 0) {
		const oldestKey = store.keys().next().value;
		if (oldestKey === undefined) break;
		const removed = store.get(oldestKey);
		store.delete(oldestKey);
		if (removed) total -= snapshotBytes(removed);
	}
}

export function getSessionViewSnapshot(sessionId: string): SessionViewSnapshot | null {
	const snapshot = cache().get(sessionId);
	if (!snapshot) return null;
	if (Date.now() - snapshot.savedAt > TTL_MS) {
		cache().delete(sessionId);
		return null;
	}
	// LRU touch.
	cache().delete(sessionId);
	cache().set(sessionId, snapshot);
	return snapshot;
}

/** Store a snapshot; returns false when it was refused (oversize/invalid). */
export function setSessionViewSnapshot(snapshot: Omit<SessionViewSnapshot, "savedAt">): boolean {
	if (!snapshot.sessionId || !snapshot.revision) return false;
	const store = cache();
	store.delete(snapshot.sessionId);
	const entry: SessionViewSnapshot = { ...snapshot, savedAt: Date.now() };
	const bytes = snapshotBytes(entry);
	if (bytes > MAX_TOTAL_BYTES) return false;
	store.set(entry.sessionId, entry);
	evictToFit();
	return cache().has(entry.sessionId);
}

export function deleteSessionViewSnapshot(sessionId: string): void {
	cache().delete(sessionId);
}

/** Newest user/assistant message time in a snapshot's window, the clock the session list uses. */
function lastActivityOf(snapshot: SessionViewSnapshot): number | null {
	let latest: number | null = null;
	for (const message of snapshot.messages) {
		if (message.role !== "user" && message.role !== "assistant") continue;
		const time = (message as { timestamp?: unknown }).timestamp;
		if (typeof time === "number" && Number.isFinite(time) && (latest === null || time > latest)) latest = time;
	}
	return latest;
}

/**
 * Whether the session saw activity after its cached window. The session list's
 * `modified` is the session's last user/assistant message time, so a newer one
 * means the cached snapshot misses messages — typically a run that continued
 * after the user left that session. Showing that old window when switching back
 * looks like the content did not switch/update until the background read lands.
 */
export function snapshotMayBeStale(snapshot: SessionViewSnapshot, lastActivityMs: number | undefined): boolean {
	if (typeof lastActivityMs !== "number" || !Number.isFinite(lastActivityMs)) return false;
	const cached = lastActivityOf(snapshot);
	return cached === null || lastActivityMs > cached;
}

export function clearSessionViewCache(): void {
	cache().clear();
}

/** True when a cached window still covers every entry the UI has loaded. */
export function snapshotCoversLoadedEntries(
	snapshot: SessionViewSnapshot,
	loadedEntryIds: string[],
): boolean {
	if (loadedEntryIds.length === 0) return true;
	const known = new Set([...snapshot.entryIds, ...snapshot.loadedEntryIds]);
	return loadedEntryIds.every((id) => known.has(id));
}

/** Test seam: drop all module state. */
export function resetSessionViewCacheForTests(): void {
	globalThis.__piSessionViewCache = undefined;
}
