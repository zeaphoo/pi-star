export const VISIBLE_PAGE_SIZE = 50;
/** Complete turns per history page (initial load, scroll-up and outline). */
export const HISTORY_TURN_PAGE_SIZE = 5;
export const CHAT_SCROLL_TAIL_TOLERANCE = 8;
export const CHAT_SCROLL_REATTACH_TOLERANCE = 96;

export function getVisibleRenderWindow(totalCount: number, visibleCount: number): {
  startIndex: number;
  hasMore: boolean;
} {
  const clampedVisibleCount = Math.min(Math.max(visibleCount, 0), Math.max(totalCount, 0));
  const startIndex = Math.max(0, totalCount - clampedVisibleCount);
  return { startIndex, hasMore: startIndex > 0 };
}

export function getNextVisibleCount(currentVisibleCount: number, pageSize = VISIBLE_PAGE_SIZE): number {
  return currentVisibleCount + pageSize;
}

export function captureScrollDistance(scrollHeight: number, scrollTop: number): number {
  return scrollHeight - scrollTop;
}

export function restoreScrollTop(scrollHeight: number, savedDistance: number): number {
  return Math.max(0, scrollHeight - savedDistance);
}

export function isScrollAtTail(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  return scrollTop + clientHeight >= scrollHeight - tolerance;
}

export function getLiveFollowAttached(
  wasAttached: boolean,
  previousScrollTop: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  reattachTolerance = CHAT_SCROLL_REATTACH_TOLERANCE,
): boolean {
  // Any upward movement is the reader leaving the tail, even when it is still
  // inside the tail tolerance: otherwise the first small wheel/trackpad steps
  // stay "attached" and the next streamed chunk pulls the view back down.
  if (scrollTop < previousScrollTop) return false;
  if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return true;
  if (
    !wasAttached
    && scrollTop > previousScrollTop
    && isScrollAtTail(scrollTop, clientHeight, scrollHeight, reattachTolerance)
  ) return true;
  return wasAttached;
}

export interface HistoryScrollAnchor {
  entryId: string;
  /** The anchored row's top relative to the scroll container's top. */
  offset: number;
  firstRowId: string | null;
  /** Fallback when the anchored row is gone by the time the page lands. */
  distance: number;
}

/**
 * Pin history loading to the row the reader is actually looking at. A
 * distance-from-bottom anchor moves when new output is appended below it; the
 * reading row does not.
 */
export function captureHistoryAnchor(
  rows: readonly { entryId: string; top: number; bottom: number }[],
  viewportTop: number,
  scrollHeight: number,
  scrollTop: number,
): HistoryScrollAnchor | null {
  if (rows.length === 0) return null;
  let anchor = rows[0];
  for (const row of rows) {
    if (row.top > viewportTop) break;
    anchor = row;
  }
  return {
    entryId: anchor.entryId,
    offset: anchor.top - viewportTop,
    firstRowId: rows[0].entryId,
    distance: captureScrollDistance(scrollHeight, scrollTop),
  };
}

/** Restore the anchored row to its saved viewport offset. */
export function resolveHistoryAnchorScroll(
  savedOffset: number,
  currentOffset: number,
  scrollTop: number,
): number {
  return Math.max(0, scrollTop + currentOffset - savedOffset);
}

/**
 * Whether a pending history anchor should wait for the next render instead of
 * restoring yet. Appended bottom output leaves both the first row and the head
 * entry alone; a prepended page whose head entry is not rendered yet is waiting
 * for `visibleCount` to grow. A prepend inside an existing group (for example a
 * long leading turn) changes the loaded head without changing the top-level
 * first row, and its new entry is already in the DOM.
 */
export function waitForHistoryPrepend(options: {
  firstRowChanged: boolean;
  headChanged: boolean;
  headRendered: boolean;
}): boolean {
  if (!options.firstRowChanged && !options.headChanged) return true;
  return options.headChanged && !options.firstRowChanged && !options.headRendered;
}

/**
 * Keep an anchored element at its viewport offset when a disclosure toggles.
 * Collapsing content above it moves it up, so the scroll container scrolls up
 * by the same distance (and clamps at the top); expanding content moves it
 * down, so the container scrolls down to follow it.
 */
export function resolveFoldAnchorScroll(
  scrollTop: number,
  anchorTopBefore: number,
  anchorTopAfter: number,
): number {
  return Math.max(0, scrollTop + anchorTopAfter - anchorTopBefore);
}

export function shouldShowScrollToLatest(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  if (scrollHeight <= clientHeight) return false;
  return !isScrollAtTail(scrollTop, clientHeight, scrollHeight, tolerance);
}

/**
 * Whether an asynchronous content growth should pull a reader who is
 * following the tail back to the bottom. Only growth counts: shrinking content
 * keeps its own anchor, and a reader who scrolled away is never moved.
 */
export function shouldFollowContentResize(options: {
  previousHeight: number;
  nextHeight: number;
  followingTail: boolean;
  suppressed: boolean;
}): boolean {
  if (options.suppressed || !options.followingTail) return false;
  return options.nextHeight > options.previousHeight + 0.5;
}

/**
 * Whether a shrink of the transcript's scroll viewport - the composer growing
 * taller, or the window getting shorter - should re-pin a reader who is
 * following the tail. A growing viewport leaves the tail in reach, and a
 * reader who scrolled away is never moved.
 */
export function shouldFollowViewportShrink(options: {
  previousHeight: number;
  nextHeight: number;
  followingTail: boolean;
  suppressed: boolean;
}): boolean {
  if (options.suppressed || !options.followingTail) return false;
  return options.nextHeight < options.previousHeight - 0.5;
}
