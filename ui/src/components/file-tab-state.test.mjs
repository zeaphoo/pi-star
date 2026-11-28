import assert from "node:assert/strict";
import test from "node:test";

import { agentTabSessionId, openFileTab, rewriteFileTabPaths, saveFileViewerState } from "./file-tab-state.ts";

const tabA = {
  id: "file:/repo/a.ts",
  label: "a.ts",
  filePath: "/repo/a.ts",
  viewerRevision: 0,
  viewerState: {
    displayMode: "source",
    wrapLines: true,
    scrollTop: 240,
    scrollLeft: 16,
  },
};

const tabB = {
  id: "file:/repo/b.ts",
  label: "b.ts",
  filePath: "/repo/b.ts",
  viewerRevision: 0,
};

const openA = {
  fileName: "a.ts",
  filePath: "/repo/a.ts",
  tabId: "file:/repo/a.ts",
};

test("saving viewer state updates only the matching revision", () => {
  const tabs = [tabA, tabB];
  const nextState = { ...tabA.viewerState, scrollTop: 480 };
  const saved = saveFileViewerState(tabs, tabA.id, 0, nextState);

  assert.notStrictEqual(saved, tabs);
  assert.deepEqual(saved[0].viewerState, nextState);
  assert.strictEqual(saved[1], tabB);

  const stale = saveFileViewerState(saved, tabA.id, 9, tabA.viewerState);
  assert.strictEqual(stale, saved);
});

test("opening an existing tab normally preserves its state and revision", () => {
  const tabs = [tabA, tabB];
  assert.strictEqual(openFileTab(tabs, openA), tabs);
});

test("changing the source session remounts the viewer without losing its state", () => {
  const [next] = openFileTab([tabA], { ...openA, sourceSessionId: "session-2" });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("opening from the same source session preserves the viewer revision", () => {
  const tab = { ...tabA, sourceSessionId: "session-1" };
  const tabs = [tab];
  assert.strictEqual(
    openFileTab(tabs, { ...openA, sourceSessionId: "session-1" }),
    tabs,
  );
});

test("changing source while forcing diff increments the revision once", () => {
  const [next] = openFileTab([tabA], {
    ...openA,
    sourceSessionId: "session-2",
    modeHint: "diff",
  });
  assert.equal(next.sourceSessionId, "session-2");
  assert.equal(next.viewerRevision, 1);
  assert.equal(next.viewerState.displayMode, "diff");
});

test("every explicit diff activation resets the mode and increments the revision", () => {
  const first = openFileTab([tabA, tabB], { ...openA, modeHint: "diff" });
  assert.equal(first[0].viewerRevision, 1);
  assert.deepEqual(first[0].viewerState, {
    displayMode: "diff",
    wrapLines: true,
    scrollTop: 0,
    scrollLeft: 0,
  });

  const returnedToSource = saveFileViewerState(first, tabA.id, 1, tabA.viewerState);
  const second = openFileTab(returnedToSource, { ...openA, modeHint: "diff" });
  assert.equal(second[0].viewerRevision, 2);
  assert.equal(second[0].viewerState.displayMode, "diff");
});

test("a remounted viewer ignores the previous revision's late cleanup", () => {
  const reopened = openFileTab([tabA], { ...openA, modeHint: "diff" });
  const stale = saveFileViewerState(reopened, tabA.id, 0, tabA.viewerState);
  assert.strictEqual(stale, reopened);
  assert.equal(stale[0].viewerState.displayMode, "diff");
});

test("a PDF page link remounts the viewer so the document jumps", () => {
  const [next] = openFileTab([tabA], { ...openA, page: 12 });
  assert.equal(next.page, 12);
  assert.equal(next.viewerRevision, 1);
  assert.strictEqual(next.viewerState, tabA.viewerState);
});

test("reopening the same PDF page keeps the viewer mounted", () => {
  const tabs = [{ ...tabA, page: 12 }];
  assert.strictEqual(openFileTab(tabs, { ...openA, page: 12 }), tabs);
});

test("opening another page of the same PDF increments the revision", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], { ...openA, page: 13 });
  assert.equal(next.page, 13);
  assert.equal(next.viewerRevision, 1);
});

test("opening a PDF without a page fragment clears a previous jump", () => {
  const [next] = openFileTab([{ ...tabA, page: 12 }], openA);
  assert.equal(next.page, undefined);
  assert.equal(next.viewerRevision, 1);
});

test("a legacy sub-agent tab id still names its child session, so stored panes can drop it", () => {
  assert.equal(agentTabSessionId("agent:child-1"), "child-1");
  assert.equal(agentTabSessionId("file:/repo/a.ts"), null);
});

test("a line link shows the source at its lines and is forgotten once reported", () => {
  const lines = { start: 10, end: 20 };
  const [tab] = openFileTab([], { ...openA, lines });
  assert.deepEqual(tab.lines, lines);
  // A link to lines shows them in the source, whatever mode the tab was in.
  assert.equal(tab.viewerState.displayMode, "source");
  assert.equal(tab.viewerState.scrollTop, 0);

  // Every click on a line link goes to its lines again, even the same ones.
  const again = openFileTab([tab], { ...openA, lines: { start: 10, end: 20 } });
  assert.equal(again[0].viewerRevision, tab.viewerRevision + 1);
  // A click without lines leaves the tab as it is.
  const tabs = [tab];
  assert.equal(openFileTab(tabs, openA), tabs);

  // The viewer reports its own scroll: the tab forgets the link's lines, so a
  // later remount restores that scroll instead of jumping back.
  const reported = saveFileViewerState(
    [tab],
    tab.id,
    tab.viewerRevision,
    { displayMode: "source", wrapLines: true, scrollTop: 640, scrollLeft: 0 },
  );
  assert.equal(reported[0].lines, undefined);
  assert.equal(reported[0].viewerState.scrollTop, 640);
});

test("a moved or renamed entry takes the open tabs with it", () => {
  const tabs = [
    { id: "file:/repo/src/a.ts", label: "a.ts", filePath: "/repo/src/a.ts", viewerRevision: 0 },
    { id: "file:/repo/src/nested/b.ts", label: "b.ts", filePath: "/repo/src/nested/b.ts", viewerRevision: 0 },
    { id: "file:/repo/other.ts", label: "other.ts", filePath: "/repo/other.ts", viewerRevision: 0 },
  ];

  // A folder moves: every tab inside it follows, and only those.
  const moved = rewriteFileTabPaths(tabs, "/repo/src", "/repo/lib");
  assert.deepEqual(moved.map((tab) => tab.filePath), [
    "/repo/lib/a.ts",
    "/repo/lib/nested/b.ts",
    "/repo/other.ts",
  ]);
  assert.deepEqual(moved.map((tab) => tab.id), [
    "file:/repo/lib/a.ts",
    "file:/repo/lib/nested/b.ts",
    "file:/repo/other.ts",
  ]);
  assert.equal(moved[2], tabs[2], "an untouched tab is the same object");

  // A rename moves one file, and a name that only shares the prefix is left alone.
  const renamed = rewriteFileTabPaths(tabs, "/repo/src/a.ts", "/repo/src/renamed.ts");
  assert.equal(renamed[0].filePath, "/repo/src/renamed.ts");
  assert.equal(renamed[0].label, "renamed.ts");
  assert.equal(renamed[1].filePath, "/repo/src/nested/b.ts");
  assert.deepEqual(
    rewriteFileTabPaths(tabs, "/repo/s", "/repo/x").map((tab) => tab.filePath),
    tabs.map((tab) => tab.filePath),
  );
});
