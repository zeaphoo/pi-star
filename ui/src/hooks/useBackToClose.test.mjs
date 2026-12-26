import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook, useState } = await import(pathToFileURL(shimPath).href);
const { useBackToClose } = await jiti.import("./useBackToClose.ts");

// A browser whose Back goes to the newest live CloseWatcher.
function fakeBrowser({ coarse = true, supported = true } = {}) {
  const live = [];
  class CloseWatcher extends EventTarget {
    constructor() { super(); live.push(this); }
    destroy() { const at = live.indexOf(this); if (at >= 0) live.splice(at, 1); }
  }
  globalThis.window = {
    matchMedia: (query) => ({ matches: query === "(pointer: coarse)" && coarse }),
    ...(supported ? { CloseWatcher } : {}),
  };
  /** False when the page has nothing to close: the browser navigates. */
  const back = () => {
    const watcher = live.at(-1);
    if (!watcher) return false;
    watcher.destroy();
    watcher.dispatchEvent(new Event("close"));
    return true;
  };
  return { live, back };
}

function mountPanel() {
  let open = false;
  let setOpen = () => {};
  const panel = renderHook(() => {
    const [value, set] = useState(false);
    open = value;
    setOpen = set;
    useBackToClose(value, () => set(false));
  });
  return {
    panel,
    get open() { return open; },
    setOpen: (next) => { setOpen(next); panel.flush(); },
  };
}

test("Back closes what is open once, then is the browser's again", () => {
  const browser = fakeBrowser();
  const mounted = mountPanel();
  assert.equal(browser.back(), false, "nothing open");

  for (let round = 0; round < 2; round += 1) {
    mounted.setOpen(true);
    assert.equal(browser.live.length, 1);
    assert.equal(browser.back(), true);
    mounted.panel.flush();
    assert.equal(mounted.open, false);
    assert.equal(browser.back(), false);
  }
  mounted.panel.unmount();
});

test("closing another way, or unmounting, gives Back up", () => {
  const browser = fakeBrowser();
  const mounted = mountPanel();
  mounted.setOpen(true);
  mounted.setOpen(false);
  assert.equal(browser.back(), false);

  mounted.setOpen(true);
  mounted.panel.unmount();
  assert.equal(browser.back(), false);
});

test("what opened last closes first, whatever rendered in between", () => {
  const browser = fakeBrowser();
  const closed = [];
  let state = { drawer: false, sheet: false, renders: 0 };
  let update = () => {};
  const panel = renderHook(() => {
    const [now, set] = useState({ drawer: false, sheet: false, renders: 0 });
    state = now;
    update = (change) => { set((current) => ({ ...current, ...change })); panel.flush(); };
    // New functions on every render, as inline handlers are.
    useBackToClose(now.drawer, () => { closed.push(`drawer ${now.renders}`); update({ drawer: false }); });
    useBackToClose(now.sheet, () => { closed.push(`sheet ${now.renders}`); update({ sheet: false }); });
  });
  update({ drawer: true });
  update({ sheet: true });
  update({ renders: 1 });
  browser.back();
  panel.flush();
  assert.deepEqual(closed, ["sheet 1"]);
  browser.back();
  panel.flush();
  assert.deepEqual(closed, ["sheet 1", "drawer 1"]);
  assert.equal(browser.back(), false);
  panel.unmount();
});

test("what a Back leaves open takes the next one too", () => {
  const browser = fakeBrowser();
  const answers = ["keep", "keep", "discard"];
  let open;
  const panel = renderHook(() => {
    const [shown, setShown] = useState(true);
    open = shown;
    useBackToClose(shown, () => { if (answers.shift() === "discard") setShown(false); });
  });
  for (const stays of [true, true, false]) {
    assert.equal(browser.back(), true);
    panel.flush();
    assert.equal(open, stays);
  }
  assert.equal(browser.back(), false);
  panel.unmount();
});

test("a mouse-driven window and a browser without CloseWatcher are left alone", () => {
  for (const options of [{ coarse: false }, { supported: false }]) {
    const browser = fakeBrowser(options);
    const mounted = mountPanel();
    mounted.setOpen(true);
    assert.equal(browser.back(), false);
    assert.equal(mounted.open, true);
    mounted.panel.unmount();
  }
});
