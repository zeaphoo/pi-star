import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  collectSessionArtifacts,
  findMissingArtifacts,
  loadSessionArtifacts,
  mergeSessionArtifacts,
  summarizeArtifactEvents,
} = await jiti.import("./session-artifacts.ts");

const CWD = "/work/app";

function call(toolCallId, toolName, input) {
  return { type: "toolCall", toolCallId, toolName, input };
}

function assistant(toolCalls, timestamp = 1_000) {
  return { role: "assistant", content: toolCalls, model: "m", provider: "p", timestamp };
}

function result(toolCallId, toolName, { timestamp = 2_000, isError = false, details } = {}) {
  return { role: "toolResult", toolCallId, toolName, content: [], isError, details, timestamp };
}

test("artifacts are the files a session wrote, newest first, deletes and failures left out", () => {
  const messages = [
    assistant([
      call("w1", "write", { file_path: "src/a.ts" }),
      call("e1", "edit", { file_path: "src/b.ts" }),
      call("p1", "apply_patch", { input: "*** Begin Patch\n*** Update File: src/c.ts\n*** End Patch" }),
      call("w2", "write", { file_path: "src/broken.ts" }),
      call("r1", "read", { file_path: "src/read-only.ts" }),
      call("w3", "write", { file_path: "src/a.ts" }),
    ], 900),
  ];
  messages.push(
    result("w1", "write", { timestamp: 1_000 }),
    result("e1", "edit", { timestamp: 3_000 }),
    result("p1", "apply_patch", { timestamp: 2_000, details: { result: { appliedFiles: ["/work/app/src/c.ts"] } } }),
    result("w2", "write", { isError: true, timestamp: 4_000 }),
    result("r1", "read", { timestamp: 5_000 }),
    result("w3", "write", { timestamp: 6_000 }),
  );
  const toolResults = new Map(messages.filter((message) => message.role === "toolResult").map((message) => [message.toolCallId, message]));
  assert.deepEqual(collectSessionArtifacts(messages, toolResults, CWD), [
    { filePath: "/work/app/src/a.ts", relativePath: "src/a.ts", lastWriteAt: 6_000, writes: 2 },
    { filePath: "/work/app/src/b.ts", relativePath: "src/b.ts", lastWriteAt: 3_000, writes: 1 },
    { filePath: "/work/app/src/c.ts", relativePath: "src/c.ts", lastWriteAt: 2_000, writes: 1 },
  ]);
});

test("a plain delete is not an artifact, and a apply_patch that reports no applied file falls back to its document", () => {
  const messages = [
    assistant([
      call("d1", "apply_patch", { input: "*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch" }),
      call("p2", "apply_patch", { input: "*** Begin Patch\n*** Add File: src/new.ts\n+hi\n*** End Patch" }),
    ]),
  ];
  messages.push(
    result("d1", "apply_patch", { timestamp: 1_000, details: { result: { appliedFiles: ["/work/app/src/old.ts"] } } }),
    result("p2", "apply_patch", { timestamp: 2_000 }),
  );
  const toolResults = new Map(messages.filter((message) => message.role === "toolResult").map((message) => [message.toolCallId, message]));
  assert.deepEqual(collectSessionArtifacts(messages, toolResults, CWD).map((artifact) => artifact.relativePath), ["src/new.ts"]);
});

test("merging a live list with a history scan never double-counts an overlap", () => {
  const merged = mergeSessionArtifacts(
    [{ filePath: "/work/app/a.ts", relativePath: "a.ts", lastWriteAt: 1_000, writes: 1 }],
    [
      { filePath: "/work/app/a.ts", relativePath: "a.ts", lastWriteAt: 2_000, writes: 3 },
      { filePath: "/work/app/b.ts", relativePath: "b.ts", lastWriteAt: 500, writes: 1 },
    ],
  );
  assert.deepEqual(merged.map((artifact) => [artifact.relativePath, artifact.lastWriteAt, artifact.writes]), [
    ["a.ts", 2_000, 3],
    ["b.ts", 500, 1],
  ]);
});

test("summary keeps first-seen order for equal times and ignores unknown timestamps", () => {
  const artifacts = summarizeArtifactEvents([
    { filePath: "/work/app/z.ts" },
    { filePath: "/work/app/a.ts" },
    { filePath: "/work/app/z.ts", timestamp: 10 },
  ], CWD);
  assert.deepEqual(artifacts.map((artifact) => [artifact.relativePath, artifact.lastWriteAt, artifact.writes]), [
    ["z.ts", 10, 2],
    ["a.ts", undefined, 1],
  ]);
});

test("the history scan asks the server for the unified artifact list", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => ({
        artifacts: [
          {
            filePath: "/work/app/src/SystemSettings.jsx",
            relativePath: "src/SystemSettings.jsx",
            lastWriteAt: 400,
            writes: 0,
            status: "modified",
            sources: ["checkpoint"],
            missing: false,
          },
        ],
        checkpointAvailable: true,
        incomplete: false,
      }),
    };
  };
  try {
    const artifacts = await loadSessionArtifacts({ sessionId: "session 1", leafId: "leaf-1" });
    assert.deepEqual(artifacts.map((artifact) => artifact.relativePath), ["src/SystemSettings.jsx"]);
    assert.equal(artifacts[0].status, "modified");
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/api\/sessions\/session%201\/artifacts\?leafId=leaf-1$/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("merging preserves checkpoint fields and lets a newer live write update the row", () => {
  const server = [{
    filePath: "/work/app/a.ts",
    relativePath: "a.ts",
    lastWriteAt: 100,
    writes: 0,
    status: "modified",
    sources: ["checkpoint"],
    missing: true,
  }];
  const live = [{
    filePath: "/work/app/a.ts",
    relativePath: "a.ts",
    lastWriteAt: 200,
    writes: 1,
  }];
  const merged = mergeSessionArtifacts(server, live);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].writes, 1);
  assert.equal(merged[0].lastWriteAt, 200);
  assert.deepEqual(merged[0].sources, ["checkpoint"]);
});

test("missing artifacts are detected by metadata; transient failures are not deletions", async () => {
  const calls = [];
  const missing = await findMissingArtifacts([
    { filePath: "/work/app/a.ts", relativePath: "a.ts", writes: 1 },
    { filePath: "/work/app/gone.ts", relativePath: "gone.ts", writes: 1 },
    { filePath: "/work/app/flaky.ts", relativePath: "flaky.ts", writes: 1 },
  ], {
    sessionId: "s1",
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("gone.ts")) return { status: 404 };
      if (url.includes("flaky.ts")) throw new Error("network");
      return { status: 200 };
    },
  });
  assert.deepEqual([...missing], ["/work/app/gone.ts"]);
  assert.equal(calls.length, 3);
  for (const url of calls) {
    assert.match(url, /\?type=meta&sessionId=s1$/);
  }
});
