/**
 * When the chat asks again for the checkpoint list, after a turn settles.
 *
 * The commit that gives a turn its `afterEntryId` runs after the run settles,
 * so the list is re-read a few times rather than once. It has to outlive the run
 * that scheduled it: a queued follow-up starts the moment the previous turn
 * ends, and the commit for that turn lands in the middle of it. A single read
 * gated on "the session is idle" therefore misses every turn but the last — the
 * ended turn kept its written-file fallback until the follow-up finished, and
 * only then did its changed files appear.
 */
export const TURN_LIST_REFRESH_MS: readonly number[] = [0, 500, 1500, 3000, 6000];

/** Schedule the re-reads of a settled turn's checkpoint list. */
export function scheduleTurnListRefresh(
  refresh: () => void,
  delays: readonly number[] = TURN_LIST_REFRESH_MS,
): () => void {
  const timers = delays.map((delay) => setTimeout(refresh, delay));
  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}
