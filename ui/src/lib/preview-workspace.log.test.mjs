import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  MAX_PREVIEW_TABS,
  activePreviewTab,
  emptyPreviewWorkspace,
  newLogPreviewTab,
  newWebPreviewTab,
  openLogFilePreviewTab,
  openLogTaskPreviewTab,
  sanitizePreviewWorkspace,
  setLogPreviewSource,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-workspace.ts");

test("new log tab is a blank picker with only its source reference persisted", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = newLogPreviewTab(state);
  const tab = activePreviewTab(state);
  assert.equal(tab.kind, "log");
  assert.equal(tab.source, "");
  assert.equal(tab.title, "");

  state = setLogPreviewSource(state, tab.id, { source: "file", path: "logs/app.log" });
  const selected = activePreviewTab(state);
  assert.equal(selected.id, "log:file:logs/app.log");
  assert.equal(selected.source, "file");
  assert.equal(selected.path, "logs/app.log");
  assert.equal(selected.title, "app.log");

  const restored = sanitizePreviewWorkspace(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.tabs.length, 1);
  assert.deepEqual(restored.tabs[0], selected);
  const serialized = JSON.stringify(restored);
  assert.doesNotMatch(serialized, /cursor|search|lines|filter/i);
});

test("opening an already-open log source focuses the existing tab", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = newLogPreviewTab(state);
  const blankId = state.activeTabId;
  state = setLogPreviewSource(state, blankId, { source: "file", path: "logs/app.log" });
  const fileId = state.activeTabId;
  state = newLogPreviewTab(state);
  state = setLogPreviewSource(state, state.activeTabId, { source: "file", path: "logs/app.log" });
  assert.equal(state.tabs.length, 1, "blank picker folds into the existing tab");
  assert.equal(state.activeTabId, fileId);

  state = openLogTaskPreviewTab(state, "run-1", "dev server");
  assert.equal(state.tabs.length, 2);
  const taskId = state.activeTabId;
  state = openLogTaskPreviewTab(state, "run-1", "dev server");
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, taskId);
  state = openLogFilePreviewTab(state, "logs/other.log");
  assert.equal(state.tabs.length, 3);
  assert.equal(activePreviewTab(state).source, "file");
});

test("invalid stored log tabs are dropped while old and valid tabs survive", () => {
  const stored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    activeTabId: "log:task:r1",
    tabs: [
      { id: "web:old", kind: "web", title: "", url: "http://localhost:5173/" },
      { id: "log:new", kind: "log", title: "", source: "" },
      { id: "log:file:ok", kind: "log", title: "", source: "file", path: "logs/ok.log" },
      { id: "log:task:r1", kind: "log", title: "dev", source: "task", runId: "r1" },
      { id: "log:missing-path", kind: "log", title: "", source: "file" },
      { id: "log:missing-run", kind: "log", title: "", source: "task" },
      { id: "log:bad-source", kind: "log", title: "", source: "socket" },
    ],
  });
  assert.deepEqual(stored.tabs.map((tab) => tab.id), [
    "web:old",
    "log:new",
    "log:file:ok",
    "log:task:r1",
  ]);
  assert.equal(stored.activeTabId, "log:task:r1");
});

test("log tabs count against MAX_PREVIEW_TABS", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  for (let index = 0; index < MAX_PREVIEW_TABS + 3; index += 1) {
    state = index === 0 ? newWebPreviewTab(state) : newLogPreviewTab(state);
  }
  assert.equal(state.tabs.length, MAX_PREVIEW_TABS);
});
