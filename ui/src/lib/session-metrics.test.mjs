import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { cacheHitRate, contextUsageColor } = await jiti.import("./session-metrics.ts");

test("cache hit rate covers every input-class token", () => {
  assert.equal(cacheHitRate(null), null);
  assert.equal(cacheHitRate(undefined), null);
  assert.equal(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 }), null, "no request yet");
  assert.equal(cacheHitRate({ input: 0, cacheRead: 100, cacheWrite: 0 }), 100);
  assert.equal(cacheHitRate({ input: 100, cacheRead: 0, cacheWrite: 0 }), 0);
  assert.equal(cacheHitRate({ input: 5, cacheRead: 90, cacheWrite: 5 }), 90);
  assert.equal(cacheHitRate({ input: 4_000_000, cacheRead: 6_000_000, cacheWrite: 0 }), 60);
});

test("context colours switch at the top bar's thresholds", () => {
  assert.equal(contextUsageColor(null), "var(--text-muted)");
  assert.equal(contextUsageColor(0), "var(--text-muted)");
  assert.equal(contextUsageColor(70), "var(--text-muted)");
  assert.equal(contextUsageColor(70.1), "rgba(234,179,8,0.95)");
  assert.equal(contextUsageColor(90), "rgba(234,179,8,0.95)");
  assert.equal(contextUsageColor(90.1), "var(--danger)");
});
