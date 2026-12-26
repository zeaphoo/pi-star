import test from "node:test";
import assert from "node:assert/strict";

async function loadSubject() {
  return import("./chat-lazy-load.ts");
}

test("shows only the last visible render items", async () => {
  const { getVisibleRenderWindow } = await loadSubject();
  assert.deepEqual(getVisibleRenderWindow(200, 50), { startIndex: 150, hasMore: true });
});

test("shows all render items when the visible count reaches the total", async () => {
  const { getVisibleRenderWindow } = await loadSubject();
  assert.deepEqual(getVisibleRenderWindow(30, 50), { startIndex: 0, hasMore: false });
  assert.deepEqual(getVisibleRenderWindow(50, 50), { startIndex: 0, hasMore: false });
  assert.deepEqual(getVisibleRenderWindow(0, 50), { startIndex: 0, hasMore: false });
});

test("continues paging when render items outnumber source messages", async () => {
  const { getNextVisibleCount, getVisibleRenderWindow } = await loadSubject();
  let visibleCount = 50;

  visibleCount = getNextVisibleCount(visibleCount);
  assert.deepEqual(getVisibleRenderWindow(120, visibleCount), { startIndex: 20, hasMore: true });

  visibleCount = getNextVisibleCount(visibleCount);
  assert.deepEqual(getVisibleRenderWindow(120, visibleCount), { startIndex: 0, hasMore: false });
});

test("restores the viewport after prepending content", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  const savedDistance = captureScrollDistance(2000, 500);

  assert.equal(savedDistance, 1500);
  assert.equal(restoreScrollTop(2500, savedDistance), 1000);
});

test("restores top and bottom boundary positions", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 0)), 1000);
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 2000)), 3000);
});

test("treats only the real message tail as live-follow attached", async () => {
  const {
    CHAT_SCROLL_REATTACH_TOLERANCE,
    CHAT_SCROLL_TAIL_TOLERANCE,
    getLiveFollowAttached,
    isScrollAtTail,
  } = await loadSubject();

  assert.equal(CHAT_SCROLL_TAIL_TOLERANCE, 8);
  assert.equal(CHAT_SCROLL_REATTACH_TOLERANCE, 96);
  assert.deepEqual(
    [392, 391.99, 400].map((scrollTop) => isScrollAtTail(scrollTop, 600, 1000)),
    [true, false, true],
  );
  assert.equal(isScrollAtTail(0, 600, 400), true);

  // Layout growth alone must not detach a view that was already following.
  assert.equal(getLiveFollowAttached(true, 400, 400, 600, 1040), true);
  // Any upward movement outside the strict tail tolerance detaches, even inside
  // the wider downward-only reattach window.
  assert.equal(getLiveFollowAttached(true, 400, 380, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 380, 370, 600, 1000), false);
  // A detached view stays detached until downward movement enters the reattach window.
  assert.equal(getLiveFollowAttached(false, 280, 303, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 303, 304, 600, 1000), true);
  // Reaching the old tail still reattaches after one to four new rendered lines.
  for (const lines of [1, 2, 3, 4]) {
    assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1000 + lines * 24), true);
  }
  assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1120), false);
  // Streaming growth without downward user movement must not reattach.
  assert.equal(getLiveFollowAttached(false, 400, 400, 600, 1096), false);
  assert.equal(getLiveFollowAttached(false, 391, 392, 600, 1000), true);
});

test("shows the scroll-to-latest affordance only when the tail is out of reach", async () => {
  const { shouldShowScrollToLatest } = await loadSubject();

  // A view already at, or within the tail tolerance of, the live edge has
  // nothing to jump to.
  assert.equal(shouldShowScrollToLatest(400, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(392, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(391.99, 600, 1000), true);

  // No overflow means there is no tail to return to.
  assert.equal(shouldShowScrollToLatest(0, 600, 600), false);
  assert.equal(shouldShowScrollToLatest(0, 600, 400), false);

  // Scrolled up anywhere above the tolerance shows the button.
  assert.equal(shouldShowScrollToLatest(0, 600, 1000), true);
  assert.equal(shouldShowScrollToLatest(300, 600, 4000), true);
});

test("a fold keeps its anchored element at the same viewport offset", async () => {
  const { resolveFoldAnchorScroll } = await loadSubject();
  // Collapsing 200px above the anchor moves it up 200px; scroll up 200px to keep it put.
  assert.equal(resolveFoldAnchorScroll(700, 300, 100), 500);
  // Expanding 50px above the anchor moves it down 50px; scroll down to follow it.
  assert.equal(resolveFoldAnchorScroll(100, 100, 150), 150);
  // Near the top the scroll container cannot go negative.
  assert.equal(resolveFoldAnchorScroll(50, 100, 20), 0);
});

test("any upward scroll detaches live follow even inside the tail tolerance", async () => {
  const { getLiveFollowAttached } = await loadSubject();
  // At the tail, moving up by a few pixels used to stay attached; the next
  // streamed chunk then pulled the reader back down.
  assert.equal(getLiveFollowAttached(true, 400, 396, 600, 1000), false);
  assert.equal(getLiveFollowAttached(true, 400, 400, 600, 1000), true);
});

test("follows content growth only for a reader who is still at the tail and not in a suppressed layout", async () => {
  const { shouldFollowContentResize } = await loadSubject();
  const grew = { previousHeight: 800, nextHeight: 1040, followingTail: true, suppressed: false };
  assert.equal(shouldFollowContentResize(grew), true, "an image or diagram finishing its layout pulls the followed tail down");
  assert.equal(shouldFollowContentResize({ ...grew, followingTail: false }), false, "a reader who scrolled away stays put");
  assert.equal(shouldFollowContentResize({ ...grew, suppressed: true }), false, "fold and history layout changes keep their own anchor");
  assert.equal(shouldFollowContentResize({ ...grew, nextHeight: 800.2 }), false, "sub-pixel measurement noise is ignored");
  assert.equal(shouldFollowContentResize({ ...grew, previousHeight: 1040, nextHeight: 800 }), false, "shrinking content is not a growth");
});

test("re-pins the followed tail when the composer shrinks the transcript viewport", async () => {
  const { shouldFollowViewportShrink } = await loadSubject();
  const shrank = { previousHeight: 600, nextHeight: 460, followingTail: true, suppressed: false };
  assert.equal(shouldFollowViewportShrink(shrank), true, "a taller composer leaves the old scrollTop above the tail");
  assert.equal(shouldFollowViewportShrink({ ...shrank, followingTail: false }), false, "a reader who scrolled away stays put");
  assert.equal(shouldFollowViewportShrink({ ...shrank, suppressed: true }), false, "restore, search and history prepends keep their anchors");
  assert.equal(shouldFollowViewportShrink({ ...shrank, nextHeight: 599.8 }), false, "sub-pixel measurement noise is ignored");
  assert.equal(shouldFollowViewportShrink({ ...shrank, previousHeight: 460, nextHeight: 600 }), false, "a growing viewport leaves the tail in reach");
});

test("waits for a prepend still hidden above the rendered window, not for an append or a nested prepend", async () => {
  const { waitForHistoryPrepend } = await loadSubject();
  // Appended output below leaves the first row and loaded head unchanged.
  assert.equal(waitForHistoryPrepend({ firstRowChanged: false, headChanged: false, headRendered: true }), true);
  // Older entries landed in state but visibleCount has not revealed them yet.
  assert.equal(waitForHistoryPrepend({ firstRowChanged: false, headChanged: true, headRendered: false }), true);
  // A top-level page changed the first row.
  assert.equal(waitForHistoryPrepend({ firstRowChanged: true, headChanged: true, headRendered: true }), false);
  // Prepending inside an existing process group changes the head entry, whose
  // DOM node is already rendered inside the group.
  assert.equal(waitForHistoryPrepend({ firstRowChanged: false, headChanged: true, headRendered: true }), false);
  // Widening the rendered window reveals older top-level rows without a new head.
  assert.equal(waitForHistoryPrepend({ firstRowChanged: true, headChanged: false, headRendered: false }), false);
});

test("history loading anchors the reading row instead of the bottom distance", async () => {
  const { captureHistoryAnchor, resolveHistoryAnchorScroll } = await loadSubject();
  const rows = [
    { entryId: "e1", top: 40, bottom: 100 },
    { entryId: "e2", top: 100, bottom: 160 },
    { entryId: "e3", top: 160, bottom: 220 },
  ];
  const anchor = captureHistoryAnchor(rows, 90, 2000, 300);
  assert.equal(anchor.entryId, "e1");
  assert.equal(anchor.offset, -50);
  assert.equal(anchor.firstRowId, "e1");
  assert.equal(anchor.distance, 1700);

  // Older history inserted above moves the row down by 400px; content appended
  // below does not matter. Restoring the row must only add the 400px.
  const restored = resolveHistoryAnchorScroll(anchor.offset, 350, 300);
  assert.equal(restored, 700);
});
