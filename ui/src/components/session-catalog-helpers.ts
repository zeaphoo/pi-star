import type { SessionInfo } from "@/lib/types";

/** The backend's firstMessage placeholder for a transcript with no user text yet. */
export const NO_MESSAGES_PLACEHOLDER = "(no messages)";

function hasRealFirstMessage(text: string | undefined): boolean {
  return Boolean(text) && text !== NO_MESSAGES_PLACEHOLDER;
}

/**
 * A scan that ran while a brand-new session's file held no user message yet
 * (pi's prompt ack can arrive before it appends the entry): the row looks
 * complete (`detailsPending` absent) but carries an empty transcript. Merging
 * it over the composer's client-built row would replace the typed title with
 * "(no messages)" until the next listing.
 */
function isEmptySnapshot(row: SessionInfo): boolean {
  return row.detailsPending === true
    || (row.messageCount === 0 && !hasRealFirstMessage(row.firstMessage));
}

/**
 * Overlay a catalogue row onto the session already on screen.
 *
 * Catalogue rows omit optional keys instead of setting them to undefined, so a
 * plain spread can never clear one that stopped being true: a hydrated row drops
 * `detailsPending`, a session that left a worktree drops `branch`/`isWorktree`,
 * and a fork whose parent went away drops `relation`. Reset those from the
 * refreshed row explicitly. Locally applied fields such as an auto-generated
 * title still survive until the next listing carries them.
 */
export function mergeCatalogRow(current: SessionInfo, refreshed: SessionInfo): SessionInfo {
  const merged: SessionInfo = {
    ...current,
    ...refreshed,
    detailsPending: refreshed.detailsPending,
    relation: refreshed.detailsPending
      ? (refreshed.relation ?? current.relation)
      : refreshed.relation,
    branch: refreshed.branch,
    isWorktree: refreshed.isWorktree,
  };
  if (isEmptySnapshot(refreshed)) {
    // A summary row carries empty placeholders, and a scan that raced the
    // first message carries an empty transcript: neither is a request to clear
    // what a full listing or the composer already loaded. Details will replace
    // these once hydrated.
    merged.name = refreshed.name ?? current.name;
    merged.messageCount = current.messageCount;
    merged.firstMessage = current.firstMessage;
  } else if (!hasRealFirstMessage(refreshed.firstMessage) && hasRealFirstMessage(current.firstMessage)) {
    // The placeholder is not a title: keep a real one the row already showed.
    merged.firstMessage = current.firstMessage;
  }
  return merged;
}
