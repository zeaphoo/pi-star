import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// jiti resolves the module's own imports (`../lib/file-paths`), which plain
// strip-types cannot.
const jiti = createJiti(import.meta.url);
const {
  MAX_KEPT_FILE_TABS,
  agentTabSessionId,
  fileTabId,
  openFileTab,
  rewriteFileTabPaths,
  saveFileViewerState,
  updateKeptFileTabIds,
} = await jiti.import("./file-tab-state.ts");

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

test("one file has one tab id, whatever separator the caller wrote", () => {
  // A changed-files row opens the server's C:\p\a.ts; the tree and chat links
  // write C:/p/a.ts. Two ids would mean two tabs of one file, and neither would
  // follow a move in the tree.
  assert.equal(fileTabId("C:\\project\\a.ts"), "file:C:/project/a.ts");
  assert.equal(fileTabId("C:/project/a.ts"), "file:C:/project/a.ts");
  assert.equal(fileTabId("//host/share/a.ts"), "file://host/share/a.ts");
  // A POSIX path is left alone: its backslash, if any, is a file name.
  assert.equal(fileTabId("/repo/a\\b.ts"), "file:/repo/a\\b.ts");

  const fromServer = openFileTab([], { fileName: "a.ts", filePath: "C:\\project\\a.ts", tabId: fileTabId("C:\\project\\a.ts") });
  assert.equal(fromServer[0].filePath, "C:/project/a.ts");
  const fromTree = openFileTab(fromServer, { fileName: "a.ts", filePath: "C:/project/a.ts", tabId: fileTabId("C:/project/a.ts") });
  assert.equal(fromTree.length, 1, "the second spelling of one file opens no second tab");
});

test("a move written in the tree's spelling carries tabs opened in the server's", () => {
  const tabs = openFileTab([], { fileName: "a.ts", filePath: "C:\\project\\a.ts", tabId: fileTabId("C:\\project\\a.ts") });
  const moved = rewriteFileTabPaths(tabs, "C:/project", "C:/other");
  assert.equal(moved[0].filePath, "C:/other/a.ts");
  assert.equal(moved[0].id, "file:C:/other/a.ts");
});

test("the recent file tabs stay mounted, and the rest do not", () => {
  const names = Array.from({ length: MAX_KEPT_FILE_TABS + 1 }, (_, index) => String.fromCharCode(97 + index));
  const tabs = names.map((name) => ({ id: `file:/repo/${name}.ts`, label: name, filePath: `/repo/${name}.ts` }));
  let kept = [];
  for (const name of names) {
    kept = updateKeptFileTabIds(kept, tabs, `file:/repo/${name}.ts`);
  }
  const newest = names.slice(1).reverse().map((name) => `file:/repo/${name}.ts`);
  assert.deepEqual(kept, newest);
  // Showing the evicted tab again evicts the least recent one instead.
  kept = updateKeptFileTabIds(kept, tabs, `file:/repo/${names[0]}.ts`);
  assert.equal(kept[0], `file:/repo/${names[0]}.ts`);
  assert.equal(kept.length, MAX_KEPT_FILE_TABS);
  assert.ok(!kept.includes(`file:/repo/${names[1]}.ts`));
  // A closed tab leaves the list; the active tab is kept even when it is the
  // only one left; nothing is kept with no tab open.
  assert.deepEqual(updateKeptFileTabIds(["file:/repo/a.ts", "file:/repo/b.ts"], tabs.slice(2), null), []);
  assert.deepEqual(updateKeptFileTabIds([], tabs, "file:/repo/d.ts"), ["file:/repo/d.ts"]);
  assert.deepEqual(updateKeptFileTabIds([], tabs, null), []);
  // The same list is returned by identity when nothing moved, so the caller's
  // effect does not loop.
  const stable = ["file:/repo/d.ts"];
  assert.equal(updateKeptFileTabIds(stable, tabs, "file:/repo/d.ts"), stable);
});

test("a turn-diff tab keeps its oid and only remounts for another turn", () => {
  const source = { sessionId: "s1", oid: "turn-2" };
  const input = {
    fileName: "a.ts",
    filePath: "/repo/a.ts",
    tabId: "turn:turn-2:/repo/a.ts",
    diffSource: source,
    modeHint: "diff",
  };
  const [tab] = openFileTab([], input);
  assert.deepEqual(tab.diffSource, source);
  assert.equal(tab.initialDisplayMode, "diff");
  assert.equal(tab.viewerRevision, 0);

  const next = openFileTab([tab], {
    ...input,
    tabId: "turn:turn-3:/repo/a.ts",
    diffSource: { sessionId: "s1", oid: "turn-3" },
  });
  const changed = next.find((entry) => entry.id === "turn:turn-3:/repo/a.ts");
  assert.equal(changed.diffSource.oid, "turn-3");
});
