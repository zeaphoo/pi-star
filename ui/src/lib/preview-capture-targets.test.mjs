import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  captureActivePreviewTarget,
  hasActivePreviewCaptureTarget,
  refreshPreviewCaptureTargets,
  registerPreviewCaptureTarget,
  resetPreviewCaptureTargetsForTests,
  subscribePreviewCaptureTargets,
  touchPreviewCaptureTarget,
} = await jiti.import("./preview-capture-targets.ts");

function target(id, host, state, calls) {
  return {
    id,
    host,
    available: () => state.available,
    capture: () => calls.push(id),
  };
}

beforeEach(() => {
  resetPreviewCaptureTargetsForTests();
});

test("defaults to the main preview when main and dock are both available", () => {
  const calls = [];
  const state = { available: true };
  registerPreviewCaptureTarget(target("main-preview", "main", state, calls));
  registerPreviewCaptureTarget(target("dock-preview", "dock", state, calls));
  assert.equal(hasActivePreviewCaptureTarget(), true);
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["main-preview"]);
});

test("prefers the last interacted target while it remains available", () => {
  const calls = [];
  const mainState = { available: true };
  const dockState = { available: true };
  registerPreviewCaptureTarget(target("main-preview", "main", mainState, calls));
  registerPreviewCaptureTarget(target("dock-preview", "dock", dockState, calls));
  touchPreviewCaptureTarget("dock-preview");
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["dock-preview"]);

  touchPreviewCaptureTarget("main-preview");
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["dock-preview", "main-preview"]);
});

test("ignores unavailable targets and falls back to main, then most recently registered", () => {
  const calls = [];
  const mainState = { available: false };
  const dockState = { available: false };
  registerPreviewCaptureTarget(target("main-preview", "main", mainState, calls));
  registerPreviewCaptureTarget(target("dock-preview", "dock", dockState, calls));
  assert.equal(hasActivePreviewCaptureTarget(), false);
  assert.equal(captureActivePreviewTarget(), false);
  assert.deepEqual(calls, []);

  dockState.available = true;
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["dock-preview"]);

  mainState.available = true;
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["dock-preview", "main-preview"]);

  // main becomes unavailable: fall back to the most recently registered dock.
  mainState.available = false;
  touchPreviewCaptureTarget("main-preview");
  const newerDockState = { available: true };
  registerPreviewCaptureTarget(target("dock-preview-2", "dock", newerDockState, calls));
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["dock-preview", "main-preview", "dock-preview-2"]);
});

test("unregistering clears the last target id and falls back to main", () => {
  const calls = [];
  const state = { available: true };
  const offMain = registerPreviewCaptureTarget(target("main-preview", "main", state, calls));
  const offDock = registerPreviewCaptureTarget(target("dock-preview", "dock", state, calls));
  touchPreviewCaptureTarget("dock-preview");
  offDock();
  offDock(); // idempotent
  assert.equal(hasActivePreviewCaptureTarget(), true);
  // A new dock registration must not inherit the cleared last-interaction id.
  registerPreviewCaptureTarget(target("dock-preview-2", "dock", state, calls));
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["main-preview"]);
  offMain();
  assert.equal(hasActivePreviewCaptureTarget(), true);
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["main-preview", "dock-preview-2"]);
});

test("notifies subscribers on register, unregister and availability changes but not touch", () => {
  const calls = [];
  let notifications = 0;
  const unsubscribe = subscribePreviewCaptureTargets(() => {
    notifications += 1;
  });
  const state = { available: false };
  const off = registerPreviewCaptureTarget(target("main-preview", "main", state, calls));
  assert.equal(notifications, 1);
  touchPreviewCaptureTarget("main-preview");
  assert.equal(notifications, 1);
  state.available = true;
  refreshPreviewCaptureTargets();
  assert.equal(notifications, 2);
  // A repeated check without a transition does not notify again.
  assert.equal(hasActivePreviewCaptureTarget(), true);
  assert.equal(notifications, 2);
  off();
  assert.equal(notifications, 3);
  unsubscribe();
  registerPreviewCaptureTarget(target("dock-preview", "dock", state, calls));
  assert.equal(notifications, 3);
});

test("reset clears targets, last interaction and subscribers", () => {
  const calls = [];
  const state = { available: true };
  let notifications = 0;
  subscribePreviewCaptureTargets(() => {
    notifications += 1;
  });
  registerPreviewCaptureTarget(target("dock-preview", "dock", state, calls));
  touchPreviewCaptureTarget("dock-preview");
  resetPreviewCaptureTargetsForTests();
  assert.equal(hasActivePreviewCaptureTarget(), false);
  assert.equal(captureActivePreviewTarget(), false);
  assert.equal(notifications, 1);
  registerPreviewCaptureTarget(target("main-preview", "main", state, calls));
  assert.equal(notifications, 1);
  assert.equal(captureActivePreviewTarget(), true);
  assert.deepEqual(calls, ["main-preview"]);
});
