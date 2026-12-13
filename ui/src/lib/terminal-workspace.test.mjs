import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  closeTerminalPane,
  markTerminalPaneCommandSent,
  countTerminalPanes,
  maxTerminalPanes,
  newTaskWorkspaceTab,
  newTerminalWorkspaceTab,
  runTaskInPane,
  replaceTerminalPaneId,
  setTerminalActivePane,
  setTerminalPaneCwd,
  setTerminalPaneRestored,
  resizeTerminalSplit,
  splitTerminalPane,
  taskSplitDirection,
} = await jiti.import("./terminal-workspace.ts");

function splitRow(tab) {
  return splitTerminalPane(tab, tab.activePaneId, "row");
}

test("a new terminal tab starts with one pane", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  assert.equal(countTerminalPanes(tab.root), 1);
  assert.equal(tab.activePaneId, tab.root.id);
});

test("splitting replaces the active pane and focuses the new pane", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  const split = splitRow(tab);
  assert.equal(countTerminalPanes(split.root), 2);
  assert.equal(split.root.kind, "split");
  assert.notEqual(split.activePaneId, tab.activePaneId);
  assert.equal(split.root.sizes.length, 2);
});

test("closing one side collapses a two-pane split", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  const split = splitRow(tab);
  const first = split.root.kind === "split" ? split.root.children[0] : null;
  assert.ok(first);
  const closed = closeTerminalPane(split, first.id);
  assert.ok(closed);
  assert.equal(closed.root.kind, "pane");
  assert.equal(countTerminalPanes(closed.root), 1);
});

test("closing the last pane closes the tab", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  assert.equal(closeTerminalPane(tab, tab.activePaneId), null);
});

test("a pane can be given a fresh terminal id for restart", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  const before = tab.root.terminalId;
  const next = replaceTerminalPaneId(tab, tab.root.id);
  assert.notEqual(next.root.terminalId, before);
  assert.equal(next.root.restored, false);
});

test("split sizes are normalized", () => {
  const tab = splitRow(newTerminalWorkspaceTab("/repo"));
  assert.equal(tab.root.kind, "split");
  const resized = resizeTerminalSplit(tab.root, tab.root.id, [3, 1]);
  assert.equal(resized.kind, "split");
  assert.deepEqual(resized.sizes, [0.75, 0.25]);
});

test("activating a missing pane is a no-op", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  assert.equal(setTerminalActivePane(tab, "missing"), tab);
});

test("a started pane is marked so a remount reattaches", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  assert.equal(tab.root.restored, undefined);
  const started = setTerminalPaneRestored(tab, tab.root.id, true);
  assert.equal(started.root.restored, true);
  assert.equal(setTerminalPaneRestored(started, started.root.id, true), started);
});

test("a pane keeps the directory its shell moved to", () => {
  const tab = splitRow(newTerminalWorkspaceTab("/repo"));
  const first = tab.root.kind === "split" ? tab.root.children[0] : null;
  assert.ok(first);
  const inactive = first.id === tab.activePaneId
    ? (tab.root.kind === "split" ? tab.root.children[1] : null)
    : first;
  assert.ok(inactive);

  const moved = setTerminalPaneCwd(tab, inactive.id, "/repo/src");
  const movedPane = moved.root.kind === "split"
    ? moved.root.children.find((child) => child.id === inactive.id)
    : null;
  assert.equal(movedPane?.cwd, "/repo/src");
  assert.equal(moved.cwd, tab.cwd, "an inactive pane does not rename the tab");

  const active = setTerminalPaneCwd(moved, moved.activePaneId, "/repo/test");
  assert.equal(active.cwd, "/repo/test");
  assert.equal(setTerminalPaneCwd(active, active.activePaneId, "/repo/test"), active);
});

test("a task opens as a split beside the pane, in the task's directory", () => {
  const tab = newTerminalWorkspaceTab("/repo");
  const next = runTaskInPane(tab, tab.activePaneId, "column", {
    label: "dev",
    command: "npm run dev",
    cwd: "/repo/apps/web",
  });
  assert.equal(countTerminalPanes(next.root), 2);
  assert.equal(next.root.kind, "split");
  assert.equal(next.root.direction, "column");
  const added = next.root.kind === "split" ? next.root.children[1] : null;
  assert.equal(added?.cwd, "/repo/apps/web");
  assert.equal(added?.task?.command, "npm run dev");
  assert.equal(added?.task?.label, "dev");
  assert.equal(added?.pending, true);
  assert.equal(next.activePaneId, added?.id);
  assert.equal(next.title, undefined, "splitting does not rename the tab");
});

test("a tab for a task is titled after it and starts in the task's directory", () => {
  const tab = newTaskWorkspaceTab({ label: "test", command: "npm test", cwd: "/repo" });
  assert.equal(tab.title, "test");
  assert.equal(tab.root.cwd, "/repo");
  assert.equal(tab.root.task?.command, "npm test");
  assert.equal(tab.root.pending, true);
  assert.equal(tab.activePaneId, tab.root.id);
});

test("a command is written once: marking it sent keeps the task for a restart", () => {
  const tab = newTaskWorkspaceTab({ label: "dev", command: "npm run dev", cwd: "/repo" });
  const sent = markTerminalPaneCommandSent(tab, tab.root.id);
  assert.equal(sent.root.pending, false);
  assert.equal(sent.root.task?.label, "dev");
  assert.equal(markTerminalPaneCommandSent(sent, sent.root.id), sent);

  // A restart of a task pane runs the task again in the fresh shell.
  const restarted = replaceTerminalPaneId(sent, sent.root.id);
  assert.equal(restarted.root.pending, true);
  assert.equal(restarted.root.task?.command, "npm run dev");
});

test("the pane limit stops another task from splitting", () => {
  let tab = newTerminalWorkspaceTab("/repo");
  for (let index = 1; index < maxTerminalPanes(); index += 1) {
    tab = splitTerminalPane(tab, tab.activePaneId, "row");
  }
  assert.equal(countTerminalPanes(tab.root), maxTerminalPanes());
  const unchanged = runTaskInPane(tab, tab.activePaneId, "row", {
    label: "dev",
    command: "npm run dev",
    cwd: "/repo",
  });
  assert.equal(unchanged, tab);
});

test("task panes alternate axes, and stack on a narrow screen", () => {
  assert.equal(taskSplitDirection(1, false), "row");
  assert.equal(taskSplitDirection(2, false), "column");
  assert.equal(taskSplitDirection(3, false), "row");
  assert.equal(taskSplitDirection(1, true), "column");
  assert.equal(taskSplitDirection(3, true), "column");
});

test("a task beside another of the same axis joins it instead of nesting", () => {
  let tab = newTerminalWorkspaceTab("/repo");
  const first = runTaskInPane(tab, tab.activePaneId, "row", { label: "a", command: "a", cwd: "/repo" });
  const second = runTaskInPane(first, first.activePaneId, "row", { label: "b", command: "b", cwd: "/repo" }, { mergeSameDirection: true });
  assert.equal(second.root.kind, "split");
  assert.equal(second.root.direction, "row");
  assert.equal(second.root.children.length, 3);
  // The shell keeps its half; the two tasks share the other one.
  assert.deepEqual(second.root.sizes.map((size) => Math.round(size * 100)), [50, 25, 25]);
  assert.deepEqual(second.root.children.map((child) => child.task?.label ?? null), [null, "a", "b"]);
});
