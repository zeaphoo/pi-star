import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  LogClientError,
  fetchLogFile,
  fetchLogSources,
  fetchLogTask,
  logFileUrl,
  logSourcesUrl,
  logTaskUrl,
} = await createJiti(import.meta.url).import("./log-client.ts");

test("builds API URLs with encoded parameters and clamps limits", () => {
  assert.equal(logSourcesUrl("/work/app"), "/api/logs/sources?cwd=%2Fwork%2Fapp");
  const url = new URL(logFileUrl("/work/app", "logs/a b.log", { cursor: "abc", tail: 999999, maxLines: 5000 }), "http://x");
  assert.equal(url.pathname, "/api/logs/file");
  assert.equal(url.searchParams.get("cwd"), "/work/app");
  assert.equal(url.searchParams.get("path"), "logs/a b.log");
  assert.equal(url.searchParams.get("cursor"), "abc");
  assert.equal(url.searchParams.get("tail"), String(256 * 1024));
  assert.equal(url.searchParams.get("maxLines"), "1000");
  const task = new URL(logTaskUrl("/p", "run/a b", { cursor: "c", maxLines: 0 }), "http://x");
  assert.equal(task.pathname, "/api/logs/task/run%2Fa%20b");
  assert.equal(task.searchParams.get("maxLines"), "1");
});

test("fetches normalized sources and maps error categories", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/logs/sources")) {
        return new Response(JSON.stringify({
          files: [{ path: "logs/app.log", size: 12, modifiedAt: 100 }, { bad: true }],
          runs: [{ id: "r1", taskId: "t", label: "dev", command: "vite", running: true, exitCode: null, startedMs: 5 }],
        }), { status: 200 });
      }
      if (url.includes("/api/logs/file")) {
        return new Response(JSON.stringify({ error: "File is binary or not text" }), { status: 422 });
      }
      if (url.includes("/api/logs/task/")) {
        return new Response(JSON.stringify({ error: "Task run expired", expired: true }), { status: 404 });
      }
      return new Response("{}", { status: 500 });
    };
    const sources = await fetchLogSources("/p");
    assert.deepEqual(sources.files, [{ path: "logs/app.log", size: 12, modifiedAt: 100 }]);
    assert.equal(sources.runs[0].label, "dev");
    await assert.rejects(
      () => fetchLogFile("/p", "a.log"),
      (error) => error instanceof LogClientError && error.kind === "nonText" && error.status === 422,
    );
    await assert.rejects(
      () => fetchLogTask("/p", "missing"),
      (error) => error instanceof LogClientError && error.kind === "expired" && error.status === 404,
    );
  } finally {
    globalThis.fetch = original;
  }
});
