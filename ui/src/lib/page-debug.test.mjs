import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

// What the debug panel reads about the page itself. Visibility history and
// the poll record are page-wide, so each test loads its own copy.
const jiti = createJiti(import.meta.url, { moduleCache: false });
const load = () => jiti.import("./page-debug.ts");

test("visibility: nothing without a document, one passive listener with one", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5_000 });
  const visibility = await load();
  const before = globalThis.document;
  t.after(() => {
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  });

  delete globalThis.document;
  visibility.startPageVisibilityTracking();
  assert.deepEqual(visibility.readPageVisibility(), {
    state: "visible",
    trackingSince: null,
    lastHiddenAt: null,
    lastVisibleAt: null,
    hiddenCount: 0,
  });

  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.document = page;
  const setVisibility = (state) => {
    page.visibilityState = state;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  setVisibility("hidden");
  assert.equal(visibility.readPageVisibility().hiddenCount, 0, "nothing listens before tracking starts");
  setVisibility("visible");

  visibility.startPageVisibilityTracking();
  visibility.startPageVisibilityTracking();
  assert.equal(visibility.readPageVisibility().trackingSince, 5_000);

  t.mock.timers.tick(100);
  setVisibility("hidden");
  let read = visibility.readPageVisibility();
  assert.equal(read.state, "hidden");
  assert.equal(read.hiddenCount, 1, "started twice, listened once");
  assert.equal(read.lastHiddenAt, 5_100);

  t.mock.timers.tick(100);
  setVisibility("visible");
  t.mock.timers.tick(100);
  setVisibility("hidden");
  read = visibility.readPageVisibility();
  assert.equal(read.lastVisibleAt, 5_200);
  assert.equal(read.lastHiddenAt, 5_300);
  assert.equal(read.hiddenCount, 2);
  assert.equal(read.trackingSince, 5_000, "a later start keeps the first");
});

test("noteRunningPoll() records each finished poll; only errors count as failures", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { noteRunningPoll, readRunningPoll } = await load();
  assert.deepEqual(readRunningPoll(), { count: 0, failures: 0, last: null });

  t.mock.timers.tick(40);
  noteRunningPoll(10_000, "ok", 200);
  assert.deepEqual(readRunningPoll(), {
    count: 1,
    failures: 0,
    last: { at: 10_040, durationMs: 40, outcome: "ok", httpStatus: 200 },
  });

  noteRunningPoll(10_000, "error", 503);
  noteRunningPoll(10_000, "error", null);
  noteRunningPoll(10_000, "aborted", null);
  const read = readRunningPoll();
  assert.equal(read.count, 4);
  assert.equal(read.failures, 2, "a poll the page hid or replaced is no failure");
  assert.deepEqual(read.last, { at: 10_040, durationMs: 40, outcome: "aborted", httpStatus: null });

  read.last.outcome = "edited";
  read.count = 0;
  assert.equal(readRunningPoll().last.outcome, "aborted", "the caller's copy is its own");
  assert.equal(readRunningPoll().count, 4);

  noteRunningPoll(20_000, "ok", 200);
  assert.equal(readRunningPoll().last.durationMs, 0, "a start on another clock never reads negative");

  // Answered at 10_060, then a session-list reload until 10_400: the round trip is the request's.
  t.mock.timers.tick(360);
  noteRunningPoll(10_040, "ok", 200, 10_060);
  assert.deepEqual(readRunningPoll().last, { at: 10_400, durationMs: 20, outcome: "ok", httpStatus: 200 });
  noteRunningPoll(10_040, "error", 500, null);
  assert.equal(readRunningPoll().last.durationMs, 360, "no answer read: up to the finally");
  noteRunningPoll(10_040, "ok", 200, 9_000);
  assert.equal(readRunningPoll().last.durationMs, 0);
});

test("readHttpProtocol() reads the navigation entry, then the page's scheme", async (t) => {
  const { readHttpProtocol } = await load();
  const before = globalThis.location;
  t.after(() => {
    if (before === undefined) delete globalThis.location;
    else globalThis.location = before;
  });
  let entries = [];
  const getEntries = t.mock.method(performance, "getEntriesByType", () => entries);

  delete globalThis.location;
  assert.equal(readHttpProtocol(), null, "unknown");
  entries = [{ nextHopProtocol: "h2" }];
  assert.equal(readHttpProtocol(), "h2");
  entries = [{ nextHopProtocol: "" }];
  globalThis.location = { protocol: "http:" };
  assert.equal(readHttpProtocol(), "http/1.1", "plain HTTP is never h2");
  globalThis.location = { protocol: "https:" };
  assert.equal(readHttpProtocol(), null);
  assert.ok(getEntries.mock.calls.every((call) => call.arguments[0] === "navigation"), "only the navigation entry is read");
});
