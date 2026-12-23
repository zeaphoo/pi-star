import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  MAX_LOG_LINES,
  applyLogResponse,
  clearLogStreamView,
  emptyLogStream,
  enforceLogLimits,
  nextLogPollDelay,
  shouldPollLog,
} = await createJiti(import.meta.url).import("./log-stream.ts");

const fileResponse = (overrides = {}) => ({
  source: "file",
  path: "logs/app.log",
  lines: [],
  cursor: "c1",
  eof: true,
  hasMore: false,
  truncated: false,
  reset: false,
  file: { size: 10, modifiedAt: 1 },
  ...overrides,
});

test("appends incremental lines, replaces partial and handles reset", () => {
  let state = emptyLogStream();
  state = applyLogResponse(state, fileResponse({
    lines: [{ text: "one" }],
    partial: "par",
    cursor: "c1",
  }));
  assert.deepEqual(state.lines.map((line) => line.text), ["one"]);
  assert.equal(state.partial, "par");
  state = applyLogResponse(state, fileResponse({
    lines: [{ text: "partial" }, { text: "two" }],
    cursor: "c2",
  }));
  assert.deepEqual(state.lines.map((line) => line.text), ["one", "partial", "two"]);
  assert.equal(state.partial, null);

  state = applyLogResponse(state, fileResponse({
    lines: [{ text: "rotated" }],
    cursor: "c3",
    reset: true,
    truncated: true,
  }));
  assert.deepEqual(state.lines.map((line) => line.text), ["rotated"]);
  assert.equal(state.resetNotice, true);
  assert.equal(state.serverTruncated, true);
});

test("drops oldest lines beyond the retention limit and reports truncation", () => {
  let state = emptyLogStream();
  const lines = Array.from({ length: MAX_LOG_LINES + 15 }, (_, index) => ({ text: `line ${index}` }));
  state = applyLogResponse(state, fileResponse({ lines, cursor: "c1" }));
  assert.equal(state.lines.length, MAX_LOG_LINES);
  assert.equal(state.lines[0].text, "line 15");
  assert.equal(state.droppedOldest, true);

  const limited = enforceLogLimits(
    [{ id: 1, text: "a".repeat(100) }, { id: 2, text: "b".repeat(100) }, { id: 3, text: "c".repeat(10) }],
    10,
    120,
  );
  assert.equal(limited.dropped, true);
  assert.deepEqual(limited.lines.map((line) => line.id), [2, 3]);
});

test("clearing the view keeps the cursor for following new output", () => {
  const state = applyLogResponse(emptyLogStream(), fileResponse({
    lines: [{ text: "old" }],
    cursor: "c9",
  }));
  const cleared = clearLogStreamView(state);
  assert.equal(cleared.lines.length, 0);
  assert.equal(cleared.partial, null);
  assert.equal(cleared.cursor, "c9");
});

test("polling pauses when hidden, paused or stopped and backs off on errors", () => {
  assert.equal(shouldPollLog({ active: true, follow: true, paused: false, failedAttempts: 0, stopped: false }), true);
  assert.equal(shouldPollLog({ active: false, follow: true, paused: false, failedAttempts: 0, stopped: false }), false);
  assert.equal(shouldPollLog({ active: true, follow: true, paused: true, failedAttempts: 0, stopped: false }), false);
  assert.equal(shouldPollLog({ active: true, follow: false, paused: false, failedAttempts: 0, stopped: false }), false);
  assert.equal(nextLogPollDelay({ active: true, follow: true, paused: false, failedAttempts: 0, stopped: false }, 800), 800);
  assert.equal(nextLogPollDelay({ active: true, follow: true, paused: false, failedAttempts: 2, stopped: false }, 800), 1600);
  assert.equal(nextLogPollDelay({ active: true, follow: true, paused: false, failedAttempts: 6, stopped: false }, 800), null);
  assert.equal(nextLogPollDelay({ active: true, follow: true, paused: false, failedAttempts: 0, stopped: true }, 800), null);
});
