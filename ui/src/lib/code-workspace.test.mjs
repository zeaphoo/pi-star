import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  closeAllCodeTabs,
  closeOtherCodeTabs,
  closeCodeTabsToRight,
  forgetSessionView,
  loadMainView,
  loadSessionView,
  loadSessionViews,
  saveSessionView,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./code-workspace.ts");

const tab = (id) => ({ id, label: id, filePath: `/p/${id}` });
const state = {
  projectKey: "p",
  root: "/p",
  tabs: [tab("a"), tab("b"), tab("c"), tab("d")],
  activeTabId: "b",
};

test("close all keeps the workspace but drops every tab", () => {
  assert.deepEqual(closeAllCodeTabs(state), { ...state, tabs: [], activeTabId: null });
  const empty = { ...state, tabs: [], activeTabId: null };
  assert.equal(closeAllCodeTabs(empty), empty);
});

test("close others keeps the selected tab active", () => {
  const next = closeOtherCodeTabs(state, "c");
  assert.deepEqual(next.tabs.map((item) => item.id), ["c"]);
  assert.equal(next.activeTabId, "c");
  assert.equal(closeOtherCodeTabs({ ...state, tabs: [tab("a")] }, "a").tabs.length, 1);
  assert.equal(closeOtherCodeTabs(state, "missing"), state);
});

test("close to the right cuts after the active tab", () => {
  const next = closeCodeTabsToRight(state, "b");
  assert.deepEqual(next.tabs.map((item) => item.id), ["a", "b"]);
  assert.equal(next.activeTabId, "b");
  assert.equal(closeCodeTabsToRight(state, "d"), state);
  assert.equal(closeCodeTabsToRight(state, "missing"), state);
});

test("every session keeps its own main view and deleted ones are forgotten", () => {
  const data = new Map();
  const localStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
  const previousWindow = globalThis.window;
  globalThis.window = { localStorage, location: { href: "http://localhost/?session=s1" } };
  try {
    assert.equal(loadMainView(), "chat");
    saveSessionView("s1", "terminal");
    saveSessionView("s2", "code");
    assert.equal(loadSessionView("s1"), "terminal");
    assert.equal(loadSessionView("s2"), "code");
    assert.equal(loadSessionView("missing"), "chat");
    assert.deepEqual(loadSessionViews(), { s1: "terminal", s2: "code" });

    // The old browser-wide key is no longer read or written.
    data.set("pi-star:main-view", "git");
    assert.equal(loadSessionView("s3"), "chat");
    assert.equal(data.has("pi-star:session-views:v1"), true);
    assert.equal(JSON.parse(data.get("pi-star:session-views:v1")).s1, "terminal");

    forgetSessionView("s1");
    assert.equal(loadSessionView("s1"), "chat");
    assert.equal(loadSessionView("s2"), "code");

    // An explicit ?view= deep link overrides the URL's session view once.
    globalThis.window.location.href = "http://localhost/?session=s2&view=git";
    assert.equal(loadMainView(), "git");
    saveSessionView("s2", "git");
    assert.equal(loadSessionView("s2"), "git");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
