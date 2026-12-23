import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  MAX_PREVIEW_HISTORY,
  MAX_PREVIEW_TABS,
  activePreviewTab,
  closePreviewTab,
  emptyPreviewWorkspace,
  makePreviewWorkspaceKey,
  newDatasetPreviewTab,
  newSqlitePreviewTab,
  newWebPreviewTab,
  openWebPreviewTab,
  previewDevice,
  sanitizePreviewWorkspace,
  setActivePreviewTab,
  setPreviewDevice,
  setPreviewMode,
  updatePreviewTab,
  webOrigin,
  webOriginsInUse,
  webPreviewTitle,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-workspace.ts");

test("one workspace key per project and checkout", () => {
  assert.equal(makePreviewWorkspaceKey("proj", "/p"), "proj::/p");
  assert.equal(makePreviewWorkspaceKey(null, "/p"), "/p::/p");
});

test("opening a URL adds a tab, and opening it again focuses that tab", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = openWebPreviewTab(state, "localhost:5173");
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].kind, "web");
  assert.equal(state.tabs[0].url, "http://localhost:5173/");
  assert.equal(state.activeTabId, state.tabs[0].id);
  assert.equal(state.tabs[0].mode, "auto");
  assert.equal(state.tabs[0].device, "fit");

  state = openWebPreviewTab(state, "localhost:3000");
  assert.equal(state.tabs.length, 2);
  const first = state.tabs[0].id;
  state = openWebPreviewTab(state, "http://localhost:5173/");
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeTabId, first);
  // The newest target moves to the end of the recent list.
  assert.deepEqual(state.history, ["http://localhost:3000/", "http://localhost:5173/"]);
});

test("the plus makes another tab even for a URL that is already open", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = openWebPreviewTab(state, "localhost:5173");
  state = newWebPreviewTab(state, "localhost:5173");
  assert.equal(state.tabs.length, 2);
  assert.notEqual(state.tabs[0].id, state.tabs[1].id);
  // An empty tab is a composer: no URL, no title, focused by its view.
  state = newWebPreviewTab(state);
  assert.equal(state.tabs.at(-1).url, "");
  assert.equal(activePreviewTab(state).id, state.tabs.at(-1).id);
});

test("a SQLite tab opens on its picker and keeps its page and statement", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = newSqlitePreviewTab(state);
  const tab = activePreviewTab(state);
  assert.equal(tab.kind, "sqlite");
  assert.equal(tab.source, "");
  assert.equal(tab.view, "data");
  assert.equal(tab.title, "");

  state = updatePreviewTab(state, tab.id, (current) => ({
    ...current,
    source: "/p/data/dev.db",
    title: "dev.db",
    table: "users",
    view: "schema",
    query: "SELECT * FROM users",
  }));
  const restored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    activeTabId: tab.id,
    tabs: [activePreviewTab(state)],
  });
  assert.equal(restored.tabs[0].source, "/p/data/dev.db");
  assert.equal(restored.tabs[0].table, "users");
  assert.equal(restored.tabs[0].view, "schema");
  assert.equal(restored.tabs[0].query, "SELECT * FROM users");
  // A picker tab (no source yet) survives a reload as a picker tab.
  const picker = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [{ id: "sqlite:new", kind: "sqlite", title: "", source: "", view: "data" }],
  });
  assert.equal(picker.tabs.length, 1);
  assert.equal(picker.tabs[0].source, "");
});

test("closing a tab activates its neighbour, never nothing while tabs remain", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  for (const port of [3000, 3001, 3002]) state = openWebPreviewTab(state, `localhost:${port}`);
  const [a, b, c] = state.tabs.map((tab) => tab.id);
  state = setActivePreviewTab(state, b);
  const closed = closePreviewTab(state, b);
  assert.deepEqual(closed.tabs.map((tab) => tab.id), [a, c]);
  assert.equal(closed.activeTabId, c, "the tab on the right takes over");
  const last = closePreviewTab(closed, c);
  assert.equal(last.activeTabId, a, "the last one falls back to its left");
  const empty = closePreviewTab(last, a);
  assert.equal(empty.activeTabId, null);
  assert.equal(empty.tabs.length, 0);
});

test("a tab carries its own device and mode", () => {
  let state = openWebPreviewTab(emptyPreviewWorkspace("p", "/p"), "localhost:5173");
  const id = state.activeTabId;
  state = setPreviewDevice(state, id, "phone");
  state = setPreviewMode(state, id, "proxy");
  assert.equal(activePreviewTab(state).device, "phone");
  assert.equal(activePreviewTab(state).mode, "proxy");
  const other = openWebPreviewTab(state, "localhost:3000");
  assert.equal(activePreviewTab(other).device, "fit");
  assert.equal(activePreviewTab(other).mode, "auto");
});

test("the strip's title is the host and its path", () => {
  assert.equal(webPreviewTitle("http://localhost:5173/"), "localhost:5173");
  assert.equal(webPreviewTitle("http://127.0.0.1:8000/app?x=1"), "127.0.0.1:8000/app");
  // A value that is not a web URL keeps its own text as the label.
  assert.equal(webPreviewTitle("file:///etc/passwd"), "file:///etc/passwd");
});

test("origins in use are counted across tabs", () => {
  let state = openWebPreviewTab(emptyPreviewWorkspace("p", "/p"), "localhost:5173/a");
  state = openWebPreviewTab(state, "localhost:5173/b");
  state = openWebPreviewTab(state, "localhost:3000");
  const origins = webOriginsInUse(state.tabs);
  assert.deepEqual([...origins].sort(), ["http://localhost:3000", "http://localhost:5173"]);
  assert.equal(webOrigin("http://localhost:5173/a"), "http://localhost:5173");
  // Excluding the only tab of an origin leaves that origin unused.
  const without = webOriginsInUse(state.tabs.filter((tab) => tab.url !== "http://localhost:3000/"));
  assert.deepEqual([...without].sort(), ["http://localhost:5173"]);
});

test("a stored workspace keeps its tabs, bounds them, and drops broken ones", () => {
  const stored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    activeTabId: "web:http://localhost:5173/",
    history: ["http://localhost:5173/"],
    tabs: [
      { id: "web:http://localhost:5173/", kind: "web", title: "", url: "http://localhost:5173/", device: "phone", mode: "proxy" },
      { id: "http:api", kind: "http", title: "List orders", file: "api.http", request: "list" },
      { id: "web:broken", kind: "web", url: "file:///etc/passwd" },
      { id: "sqlite:db", kind: "sqlite", source: "dev.db", view: "schema" },
      { id: "report:junit", kind: "report", path: "test-results/junit.xml" },
      { id: "mystery", kind: "hologram" },
    ],
  });
  assert.deepEqual(stored.tabs.map((tab) => tab.kind), ["web", "http", "sqlite", "report"]);
  assert.equal(stored.activeTabId, "web:http://localhost:5173/");
  assert.equal(stored.tabs[0].title, "localhost:5173");
  assert.equal(stored.tabs[0].device, "phone");
  assert.equal(stored.tabs[0].mode, "proxy");
  assert.equal(stored.tabs[2].view, "schema");
});

test("a tab stored as kind \"data\" reads back as a SQLite tab", () => {
  const stored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [{
      id: "data:db",
      kind: "data",
      title: "dev.db",
      source: "/p/dev.db",
      view: "data",
      table: "users",
    }],
  });
  assert.equal(stored.tabs.length, 1);
  assert.equal(stored.tabs[0].kind, "sqlite");
  assert.equal(stored.tabs[0].source, "/p/dev.db");
  assert.equal(stored.tabs[0].table, "users");
});

test("a workspace stored before tabs existed becomes one web tab", () => {
  const stored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    url: "http://localhost:5173/app",
    device: "tablet",
    mode: "direct",
    history: ["http://localhost:5173/app"],
  });
  assert.equal(stored.tabs.length, 1);
  assert.equal(stored.tabs[0].url, "http://localhost:5173/app");
  assert.equal(stored.tabs[0].device, "tablet");
  assert.equal(stored.tabs[0].mode, "direct");
  assert.equal(stored.activeTabId, stored.tabs[0].id);
});

test("the tab count is bounded", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  for (let port = 3000; port < 3000 + MAX_PREVIEW_TABS + 4; port += 1) {
    state = openWebPreviewTab(state, `localhost:${port}`);
  }
  assert.equal(state.tabs.length, MAX_PREVIEW_TABS);
  assert.equal(state.history.length, MAX_PREVIEW_HISTORY);
});

test("updating a tab keeps the others untouched", () => {
  let state = openWebPreviewTab(emptyPreviewWorkspace("p", "/p"), "localhost:5173");
  const id = state.activeTabId;
  const before = state.tabs;
  state = updatePreviewTab(state, id, (tab) => ({ ...tab, title: "Shop" }));
  assert.equal(state.tabs[0].title, "Shop");
  assert.equal(before[0].title, "localhost:5173");
  // A tab that no longer exists is a no-op.
  assert.equal(updatePreviewTab(state, "gone", (tab) => tab), state);
});

test("device presets are the four the bar offers", () => {
  assert.equal(previewDevice("fit").width, null);
  assert.equal(previewDevice("phone").width, 390);
});

test("a dataset tab keeps its file, header and view state", () => {
  let state = emptyPreviewWorkspace("p", "/p");
  state = newDatasetPreviewTab(state);
  const tab = activePreviewTab(state);
  assert.equal(tab.kind, "dataset");
  assert.equal(tab.source, "");
  assert.equal(tab.header, true);
  assert.equal(tab.view, "table");

  const restoredBeforePick = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [activePreviewTab(state)],
  });
  assert.equal(restoredBeforePick.tabs[0].kind, "dataset");
  assert.equal(restoredBeforePick.tabs[0].source, "");

  state = updatePreviewTab(state, tab.id, (current) => ({
    ...current,
    source: "data/orders.csv",
    title: "orders.csv",
    header: false,
    view: "column",
  }));
  const restored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [activePreviewTab(state)],
  });
  assert.equal(restored.tabs[0].kind, "dataset");
  assert.equal(restored.tabs[0].source, "data/orders.csv");
  assert.equal(restored.tabs[0].header, false);
  assert.equal(restored.tabs[0].view, "column");
  const sourceRestored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [{ ...activePreviewTab(restored), view: "source" }],
  });
  assert.equal(sourceRestored.tabs[0].view, "source");
});

test("dataset tabs coexist with old data-to-sqlite migration and unknown kinds", () => {
  const stored = sanitizePreviewWorkspace({
    projectKey: "p",
    root: "/p",
    tabs: [
      { id: "dataset:new", kind: "dataset", source: "config/app.json5", header: true, view: "tree" },
      { id: "data:db", kind: "data", source: "/p/dev.db", view: "data" },
      { id: "mystery", kind: "hologram" },
    ],
  });
  assert.deepEqual(stored.tabs.map((tab) => tab.kind), ["dataset", "sqlite"]);
  assert.equal(stored.tabs[0].source, "config/app.json5");
  assert.equal(stored.tabs[1].source, "/p/dev.db");
});
