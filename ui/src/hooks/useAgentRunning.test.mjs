import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { hasRunningAgent, useAgentRunning } = await jiti.import("./useAgentRunning.ts");

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("hasRunningAgent counts sessions and active subagents", () => {
  assert.equal(hasRunningAgent({}), false);
  assert.equal(hasRunningAgent({ runningSessionIds: [] }), false);
  assert.equal(hasRunningAgent({ runningSessionIds: ["a"] }), true);
  assert.equal(hasRunningAgent({ subagentsActiveSessionIds: ["a"] }), true);
  assert.equal(hasRunningAgent({ runningSessionIds: "a" }), false);
});

test("the hook polls only while enabled", async () => {
  const answers = [
    { runningSessionIds: ["a"] },
    { runningSessionIds: [] },
  ];
  const fetchMock = mock.method(globalThis, "fetch", async () => ({
    ok: true,
    json: async () => answers.shift() ?? { runningSessionIds: [] },
  }));

  try {
    const idle = renderHook(() => useAgentRunning(false));
    assert.equal(idle.result, false);
    assert.equal(fetchMock.mock.callCount(), 0);
    idle.unmount();

    const active = renderHook(() => useAgentRunning(true));
    await flush();
    active.flush();
    assert.equal(active.result, true);
    assert.equal(fetchMock.mock.callCount(), 1);
    active.unmount();
  } finally {
    fetchMock.mock.restore();
  }
});
