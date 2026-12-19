import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("a subagent viewer offers its execution trace beside the transcript", async () => {
  const viewer = await readFile(new URL("./SubagentViewer.tsx", import.meta.url), "utf8");
  const trace = await readFile(new URL("./SubagentTrace.tsx", import.meta.url), "utf8");
  assert.match(viewer, /SubagentTrace/);
  assert.match(viewer, /subagent\.tab\.trace/);
  // The trace is read-only: it must not subscribe to the agent event stream.
  assert.doesNotMatch(trace, /agent:/);
  assert.match(trace, /\/entries\?/);
  assert.match(trace, /buildTraceEvents/);
});

test("a running subagent keeps refreshing from its live flag or persisted active status", async () => {
  const viewer = await readFile(new URL("./SubagentViewer.tsx", import.meta.url), "utf8");
  assert.match(viewer, /isActiveSubagentStatus/);
  assert.match(viewer, /const infoRunning = info\?\.relation\?\.kind === "subagent"/);
  assert.match(viewer, /const live = running \|\| infoRunning/);
  // Both the transcript poll and the trace follow the combined live state.
  assert.match(viewer, /\}, \[sessionId, live, refreshKey\]\);/);
  assert.match(viewer, /<SubagentTrace sessionId=\{sessionId\} running=\{live\}/);
  // While the persisted status is the only signal, session info is refreshed too.
  assert.match(viewer, /void loadInfo\(controller\.signal\)/);
});
