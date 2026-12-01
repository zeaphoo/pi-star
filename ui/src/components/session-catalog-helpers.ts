import type { SessionInfo } from "@/lib/types";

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
  if (refreshed.detailsPending) {
    // A summary row carries empty placeholders, not a request to clear what a
    // full listing already loaded. Details will replace these once hydrated.
    merged.name = refreshed.name ?? current.name;
    merged.messageCount = current.messageCount;
    merged.firstMessage = current.firstMessage;
  }
  return merged;
}
