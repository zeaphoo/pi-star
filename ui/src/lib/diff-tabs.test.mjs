import assert from "node:assert/strict";
import test from "node:test";

import {
  changesTabKey,
  closeDiffTab,
  historyTabKey,
  neighbourTab,
  openDiffTab,
  tabLabel,
} from "./diff-tabs.ts";

function changes(path) {
  return { key: changesTabKey(path), kind: "changes", path, scope: "all", shas: [], label: path, preview: true };
}

const a = changes("src/a.ts");
const b = changes("src/b.ts");
const c = changes("src/c.ts");

test("a single click leaves one preview tab that the next single click takes over", () => {
  const one = openDiffTab([], a, { pin: false, activeKey: null });
  assert.deepEqual(one.map((tab) => tab.key), [a.key]);
  assert.equal(one[0].preview, true);

  const two = openDiffTab(one, b, { pin: false, activeKey: a.key });
  assert.deepEqual(two.map((tab) => tab.key), [b.key]);
  assert.equal(two[0].preview, true);
});

test("a double click pins a tab, and the next single click opens beside it", () => {
  const pinned = openDiffTab([], a, { pin: true, activeKey: null });
  assert.equal(pinned[0].preview, false);

  const both = openDiffTab(pinned, b, { pin: false, activeKey: a.key });
  assert.deepEqual(both.map((tab) => tab.key), [a.key, b.key]);
  assert.equal(both[1].preview, true);
});

test("a preview tab is replaced in place, keeping the pinned tabs around it", () => {
  const tabs = openDiffTab(openDiffTab([], a, { pin: true, activeKey: null }), b, { pin: false, activeKey: a.key });
  const next = openDiffTab(tabs, c, { pin: false, activeKey: b.key });
  assert.deepEqual(next.map((tab) => tab.key), [a.key, c.key]);
});

test("reopening an open tab activates it without duplicating, and a double click pins it", () => {
  const tabs = openDiffTab([], a, { pin: false, activeKey: null });
  assert.equal(openDiffTab(tabs, a, { pin: false, activeKey: a.key }), tabs);

  const pinned = openDiffTab(tabs, a, { pin: true, activeKey: a.key });
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0].preview, false);
});

test("the same path in another scope keeps its tab and takes the new scope", () => {
  const tabs = openDiffTab([], a, { pin: true, activeKey: null });
  const staged = openDiffTab(tabs, { ...a, scope: "staged" }, { pin: false, activeKey: a.key });
  assert.equal(staged.length, 1);
  assert.equal(staged[0].scope, "staged");
});

test("a preview tab of the other pane is left alone", () => {
  const history = { key: historyTabKey("abc1234", "src/a.ts"), kind: "history", path: "src/a.ts", scope: "all", shas: ["abc1234"], label: "src/a.ts", preview: true };
  const tabs = openDiffTab([], history, { pin: false, activeKey: null });
  const next = openDiffTab(tabs, a, { pin: false, activeKey: history.key });
  assert.deepEqual(next.map((tab) => tab.key), [history.key, a.key]);
});

test("closing hands the pane to the right neighbour, then the left", () => {
  let tabs = openDiffTab([], a, { pin: true, activeKey: null });
  tabs = openDiffTab(tabs, b, { pin: true, activeKey: a.key });
  tabs = openDiffTab(tabs, c, { pin: true, activeKey: b.key });

  assert.equal(neighbourTab(tabs, b.key)?.key, c.key);
  assert.equal(neighbourTab(tabs, c.key)?.key, b.key);
  assert.equal(neighbourTab(tabs, a.key)?.key, b.key);
  assert.equal(neighbourTab([a], a.key), null);
  assert.equal(neighbourTab(tabs, "missing"), null);

  assert.deepEqual(closeDiffTab(tabs, b.key).map((tab) => tab.key), [a.key, c.key]);
});

test("a tab is named by the file's own name", () => {
  assert.equal(tabLabel("src/lib/patch.ts"), "patch.ts");
  assert.equal(tabLabel("C:\\repo\\src\\main.rs"), "main.rs");
  assert.equal(tabLabel("README.md"), "README.md");
  assert.equal(tabLabel("src/lib/"), "lib");
});
