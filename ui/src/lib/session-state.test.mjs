import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  INITIAL_SESSION_STATE,
  buildEarlyToolResult,
  createInitialSessionState,
  sessionStateReducer,
} = await jiti.import("./session-state.ts");

const reduce = (state, action) => sessionStateReducer(state, action);
const user = (content, timestamp = 1) => ({ role: "user", content, timestamp });
const assistant = (text, timestamp = 2) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  timestamp,
});
const toolCall = (id) => ({ type: "toolCall", toolCallId: id, toolName: "bash", input: {} });
const toolResult = (id, text = "done") => ({
  role: "toolResult",
  toolCallId: id,
  toolName: "bash",
  content: [{ type: "text", text }],
});
const initial = () => createInitialSessionState();

test("a canonical tool result replaces the early copy and is never duplicated", () => {
  let state = reduce(initial(), {
    type: "toolExecution/start",
    id: "call-1",
    name: "bash",
  });
  state = reduce(state, {
    type: "toolExecution/update",
    id: "call-1",
    name: "bash",
    result: { content: [{ type: "text", text: "partial" }] },
    progress: "1/2",
  });
  assert.equal(state.activeToolResults.has("call-1"), true);
  assert.equal(state.activeToolResults.get("call-1").content[0].text, "partial");
  assert.deepEqual(state.agentPhase.tools[0], { id: "call-1", name: "bash", progress: "1/2" });

  state = reduce(state, {
    type: "toolExecution/end",
    id: "call-1",
    name: "bash",
    result: { content: [{ type: "text", text: "final" }] },
    durationMs: 12,
  });
  assert.equal(state.activeToolResults.get("call-1").content[0].text, "final");
  assert.equal(state.activeToolResults.get("call-1").durationMs, 12);
  assert.deepEqual(state.agentPhase, { kind: "waiting_model" });

  // The transcript's own toolResult is canonical: the early copy goes away.
  state = reduce(state, { type: "messages/append", message: toolResult("call-1") });
  assert.equal(state.messages.length, 1);
  assert.equal(state.activeToolResults.size, 0);

  // A replayed event updates the same slot instead of adding a second card.
  state = reduce(state, {
    type: "messages/append",
    message: toolResult("call-1", "replayed"),
  });
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].content[0].text, "replayed");
});

test("tool results without an id are kept as separate messages", () => {
  const blank = (text) => ({ role: "toolResult", toolCallId: "", content: [{ type: "text", text }] });
  let state = reduce(initial(), { type: "messages/append", message: blank("one") });
  state = reduce(state, { type: "messages/append", message: blank("two") });
  assert.equal(state.messages.length, 2);
  assert.deepEqual(state.messages.map((message) => message.content[0].text), ["one", "two"]);
});

test("a late early-tool update cannot resurrect a result the transcript already has", () => {
  let state = reduce(initial(), {
    type: "messages/append",
    message: toolResult("call-1"),
  });
  state = reduce(state, {
    type: "tools/updateOne",
    result: toolResult("call-1", "stale partial"),
  });
  assert.equal(state.activeToolResults.size, 0);

  state = reduce(state, {
    type: "tools/update",
    update: (previous) => {
      const next = new Map(previous);
      next.set("call-1", toolResult("call-1", "late"));
      return next;
    },
  });
  assert.equal(state.activeToolResults.size, 0);
});

test("a snapshot replacement or older page is one atomic message + entryIds transition", () => {
  let state = reduce(initial(), { type: "messages/replace", messages: [user("hi")], entryIds: ["e1"] });
  state = reduce(state, { type: "messages/append", message: assistant("hello") });
  state = reduce(state, {
    type: "toolExecution/start",
    id: "call-2",
    name: "bash",
  });
  state = reduce(state, {
    type: "tools/updateOne",
    result: toolResult("call-2", "early"),
  });

  // The snapshot now contains that tool result, so the early copy is stale.
  state = reduce(state, {
    type: "messages/replace",
    messages: [toolResult("call-2", "snapshot")],
    entryIds: ["e2"],
  });
  assert.deepEqual(state.entryIds, ["e2"]);
  assert.equal(state.activeToolResults.size, 0);

  // Paging older history prepends both arrays and leaves the current window.
  state = reduce(state, {
    type: "messages/context",
    mode: "prepend",
    messages: [user("older")],
    entryIds: ["e0"],
  });
  assert.deepEqual(state.entryIds, ["e0", "e2"]);
  assert.deepEqual(state.messages.map((message) => message.role), ["user", "toolResult"]);

  // Replacing the context follows the same invariant.
  state = reduce(state, {
    type: "messages/context",
    mode: "replace",
    messages: [user("branch"), toolResult("call-2")],
    entryIds: ["e3", "e4"],
  });
  assert.deepEqual(state.entryIds, ["e3", "e4"]);
  assert.equal(state.messages.length, 2);
});

test("delivering a prompt consumes only its adjacent optimistic bubble", () => {
  const optimisticKey = JSON.stringify({ text: "first", images: [] });
  let state = reduce(initial(), { type: "messages/append", message: user("first") });
  state = reduce(state, {
    type: "messages/deliverUser",
    optimisticKey,
    delivered: user("first"),
  });
  assert.equal(state.messages.length, 1);

  // An expanded prompt replaces the optimistic text once.
  state = reduce(initial(), { type: "messages/append", message: user("first") });
  state = reduce(state, {
    type: "messages/deliverUser",
    optimisticKey,
    delivered: user("first expanded"),
  });
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].content, "first expanded");

  // A later delivery with the same text is a queue delivery and must render.
  const deliveredKey = JSON.stringify({ text: "first expanded", images: [] });
  state = reduce(state, {
    type: "messages/deliverUser",
    optimisticKey: null,
    delivered: user("first expanded"),
  });
  assert.equal(state.messages.length, 2);
  assert.deepEqual(state.messages.map((message) => message.content), ["first expanded", "first expanded"]);
  assert.notEqual(deliveredKey, optimisticKey);
});

test("compaction start, finish, error and abort keep one banner state", () => {
  let state = reduce(initial(), { type: "compaction/start" });
  assert.equal(state.isCompacting, true);
  assert.equal(state.compactError, null);
  assert.equal(state.compactResult, null);

  state = reduce(state, {
    type: "compaction/finish",
    result: { reason: "auto", tokensBefore: 100, estimatedTokensAfter: 20 },
  });
  assert.deepEqual(state, {
    ...initial(),
    compactResult: { reason: "auto", tokensBefore: 100, estimatedTokensAfter: 20 },
  });

  state = reduce(state, { type: "compaction/start" });
  state = reduce(state, { type: "compaction/finish", error: "Nothing to compact" });
  assert.equal(state.isCompacting, false);
  assert.equal(state.compactError, "Nothing to compact");
  assert.equal(state.compactResult, null);

  state = reduce(state, { type: "compaction/dismissError" });
  state = reduce(state, { type: "compaction/start" });
  state = reduce(state, { type: "compaction/finish", aborted: true });
  assert.equal(state.isCompacting, false);
  assert.equal(state.compactError, null);
});

test("settling a run clears its phase and early tool copies together", () => {
  let state = reduce(initial(), { type: "run/started", phase: { kind: "waiting_model" } });
  state = reduce(state, { type: "toolExecution/start", id: "call-3", name: "bash" });
  state = reduce(state, {
    type: "tools/updateOne",
    result: toolResult("call-3", "early"),
  });
  state = reduce(state, { type: "bash/pending", pending: { command: "ls", excludeFromContext: false } });
  assert.equal(state.agentRunning, true);
  assert.equal(state.pendingBash.command, "ls");

  state = reduce(state, { type: "run/settled" });
  assert.equal(state.agentRunning, false);
  assert.equal(state.agentPhase, null);
  assert.equal(state.activeToolResults.size, 0);
  assert.deepEqual(state.pendingBash, { command: "ls", excludeFromContext: false });
});

test("execution result helpers accept only content-bearing results", () => {
  assert.equal(buildEarlyToolResult({ toolCallId: "x", toolName: "bash" }), null);
  assert.equal(buildEarlyToolResult({ toolCallId: "x", toolName: "bash", result: { details: {} } }), null);
  const result = buildEarlyToolResult({
    toolCallId: "x",
    toolName: "bash",
    result: { content: [{ type: "text", text: "ok" }], isError: true },
    durationMs: 5,
  });
  assert.deepEqual(result, {
    role: "toolResult",
    toolCallId: "x",
    toolName: "bash",
    content: [{ type: "text", text: "ok" }],
    isError: true,
    details: undefined,
    usage: undefined,
    durationMs: 5,
  });
});

test("initial constants are not shared mutable state", () => {
  const state = initial();
  assert.deepEqual(state, INITIAL_SESSION_STATE);
  assert.notEqual(state, INITIAL_SESSION_STATE);
  assert.notEqual(state.activeToolResults, INITIAL_SESSION_STATE.activeToolResults);
});
