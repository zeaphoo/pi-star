import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { buildFamilyUsage, mergeActiveSpans, sumUsageSummaries } = await jiti.import("./session-stats.ts");

const tokens = (input, cacheRead = 0, cacheWrite = 0) => ({
  input,
  output: 0,
  cacheRead,
  cacheWrite,
  total: input + cacheRead + cacheWrite,
});

const summary = ({ input = 0, cacheRead = 0, cost = 0, activeMs, spans, toolCalls = 1 }) => ({
  tokens: tokens(input, cacheRead),
  cost,
  toolCalls,
  totalActiveMs: activeMs,
  activeMs,
  activeSpans: spans,
});

test("merges overlapping and adjacent active spans", () => {
  assert.deepEqual(mergeActiveSpans([[0, 1000], [2000, 3000]]), [[0, 1000], [2000, 3000]]);
  assert.deepEqual(mergeActiveSpans([[0, 1000], [1000, 2000]]), [[0, 2000]]);
  assert.deepEqual(mergeActiveSpans([[1000, 3000], [0, 2000], [4000, 4500]]), [[0, 3000], [4000, 4500]]);
});

test("a parent waiting on a child counts once in the family union", () => {
  // Main is active [0, 12h]; the child runs inside the same window for 12h.
  const main = summary({ input: 100, cost: 0.18, activeMs: 43_200_000, spans: [[0, 43_200_000]] });
  const child = summary({ input: 1000, cost: 4.71, activeMs: 43_200_000, spans: [[0, 43_200_000]] });
  const family = buildFamilyUsage("main", ["child"], { main, child });
  assert.equal(family.total?.activeMs, 43_200_000);
  assert.equal(family.total?.cost, 4.89);
  assert.equal(family.total?.tokens.total, 1100);
  assert.equal(family.root?.activeMs, 43_200_000);
  assert.equal(family.subagents?.activeMs, 43_200_000);
  assert.equal(family.subagentCount, 1);
});

test("concurrent siblings sum their tokens but union their wall-clock time", () => {
  const a = summary({ input: 10, cost: 1, activeMs: 3_600_000, spans: [[0, 3_600_000]] });
  const b = summary({ input: 20, cost: 2, activeMs: 1_800_000, spans: [[1_800_000, 3_600_000]] });
  const total = sumUsageSummaries([a, b]);
  assert.equal(total?.tokens.total, 30);
  assert.equal(total?.cost, 3);
  assert.equal(total?.activeMs, 3_600_000);
  assert.deepEqual(total?.activeSpans, [[0, 3_600_000]]);
});

test("family with no subagents equals the session itself", () => {
  const main = summary({ input: 42, activeMs: 5000, spans: [[0, 5000]] });
  const family = buildFamilyUsage("main", [], { main });
  assert.equal(family.total?.tokens.total, 42);
  assert.equal(family.total?.activeMs, 5000);
  assert.equal(family.subagents, null);
  assert.equal(family.subagentCount, 0);
});

test("legacy summaries without spans still add their active time", () => {
  const legacy = { tokens: tokens(5), cost: 0, toolCalls: 0, totalActiveMs: 1000 };
  const total = sumUsageSummaries([legacy]);
  assert.equal(total?.activeMs, 1000);
});
