import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.window ??= new EventTarget();

const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useFamilyUsage } = await jiti.import("./useFamilyUsage.ts");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function summary(input, activeMs = 0) {
  return {
    tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0, total: input },
    cost: 0,
    toolCalls: 0,
    totalActiveMs: activeMs,
    activeMs,
    activeSpans: [[0, activeMs]],
  };
}

function setup(initial) {
  const replies = new Map();
  const calls = [];
  const fetchMock = mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.ids);
    const stats = Object.fromEntries(body.ids.map((id) => [id, replies.get(id) ?? summary(1, 1000)]));
    return Response.json({ stats });
  });
  const rendered = renderHook((props) => useFamilyUsage(
    props.rootId,
    props.subagents,
    new Set(props.running),
    props.fallback,
    props.refreshKey,
  ), initial);
  return { rendered, calls, replies, fetchMock };
}

test("family stats are never polled on a timer", async () => {
  const source = await readFile(new URL("./useFamilyUsage.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /setInterval|FAMILY_STATS_POLL_MS/);
});

test("a single session uses its live summary without repeat stats reads", async () => {
  const fallback = summary(10, 1000);
  const { rendered, calls, fetchMock } = setup({
    rootId: "root",
    subagents: [],
    running: ["root"],
    fallback,
    refreshKey: "1|0|0",
  });
  await flush();
  rendered.flush();
  assert.equal(calls.length, 1);
  assert.equal(rendered.result.family?.total?.tokens.total, 10);

  // A streaming run advances the live summary and stats key; no second fetch.
  const live = summary(25, 5000);
  rendered.rerender({
    rootId: "root",
    subagents: [],
    running: ["root"],
    fallback: live,
    refreshKey: "2|0|0",
  });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(rendered.result.family?.total?.tokens.total, 25);
  assert.equal(rendered.result.family?.total?.activeMs, 5000);
  rendered.unmount();
  fetchMock.mock.restore();
});

test("a sub-agent family refreshes on root transcript progress and run changes, not a timer", async () => {
  const fallback = summary(10, 1000);
  const { rendered, calls, replies, fetchMock } = setup({
    rootId: "root",
    subagents: ["child"],
    running: ["root", "child"],
    fallback,
    refreshKey: "1|0|0",
  });
  await flush();
  rendered.flush();
  assert.equal(calls.length, 1);

  replies.set("root", summary(10, 1000));
  replies.set("child", summary(40, 2000));
  rendered.rerender({
    rootId: "root",
    subagents: ["child"],
    running: ["root", "child"],
    fallback: summary(10, 1000),
    refreshKey: "2|1|0",
  });
  await flush();
  rendered.flush();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(rendered.result.family?.total?.tokens.total, 50);

  rendered.rerender({
    rootId: "root",
    subagents: ["child"],
    running: ["root"],
    fallback: summary(10, 1000),
    refreshKey: "2|1|0",
  });
  await flush();
  rendered.flush();
  await flush();
  assert.equal(calls.length, 3);
  rendered.unmount();
  fetchMock.mock.restore();
});

test("reordering subagents neither refetches nor blanks their usage", async () => {
  const fallback = summary(10, 1000);
  const { rendered, calls, fetchMock } = setup({
    rootId: "root",
    subagents: ["a", "b"],
    running: ["root", "a", "b"],
    fallback,
    refreshKey: "1|0|0",
  });
  await flush();
  rendered.flush();
  assert.equal(calls.length, 1);
  assert.equal(rendered.result.family?.total?.tokens.total, 3);

  // The catalog re-sorts by mtime while children stream.
  rendered.rerender({
    rootId: "root",
    subagents: ["b", "a"],
    running: ["root", "a", "b"],
    fallback,
    refreshKey: "1|0|0",
  });
  await flush();
  rendered.flush();
  assert.equal(calls.length, 1);
  assert.equal(rendered.result.family?.total?.tokens.total, 3);
  assert.equal(rendered.result.bySession.a?.tokens.total, 1);
  rendered.unmount();
  fetchMock.mock.restore();
});

test("a new subagent keeps the listed rows' usage until the read answers", async () => {
  const fallback = summary(10, 1000);
  const { rendered, fetchMock } = setup({
    rootId: "root",
    subagents: ["a"],
    running: ["root", "a"],
    fallback,
    refreshKey: "1|0|0",
  });
  await flush();
  rendered.flush();
  assert.equal(rendered.result.family?.total?.tokens.total, 2);

  rendered.rerender({
    rootId: "root",
    subagents: ["a", "b"],
    running: ["root", "a", "b"],
    fallback,
    refreshKey: "1|0|0",
  });
  // Before the new read resolves, the existing child keeps its numbers.
  assert.equal(rendered.result.bySession.a?.tokens.total, 1);
  assert.ok(rendered.result.family?.total?.tokens.total >= 2);
  rendered.unmount();
  fetchMock.mock.restore();
});
