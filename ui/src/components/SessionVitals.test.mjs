import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SessionVitals, SessionVitalsBody } = await jiti.import("./SessionVitals.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const render = (element) => renderToStaticMarkup(React.createElement(I18nProvider, null, element));

const contextUsage = { percent: 62.4, contextWindow: 1_000_000, tokens: 624_000 };
const tokens = { input: 4_000_000, output: 200_000, cacheRead: 6_000_000, cacheWrite: 0, total: 10_200_000 };

test("the composer's gauges show context and cache at a glance", () => {
  const html = render(React.createElement(SessionVitals, { contextUsage, tokens }));

  assert.match(html, /class="session-vital-label">Context</);
  assert.match(html, />62%</);
  assert.match(html, /class="session-vital-label">Cache</);
  assert.match(html, />60%</);
  assert.match(html, /title="Current session context 62% · 624k \/ 1.0M"/);
  assert.match(html, /title="Cache hit rate 60%"/);
  // Closed by default: the richer panels open on click.
  assert.doesNotMatch(html, /role="dialog"/);
});

test("nothing renders before the session has a turn behind it", () => {
  assert.equal(render(React.createElement(SessionVitals, {})), "");
  assert.equal(render(React.createElement(SessionVitals, { contextUsage: null, tokens: null })), "");
});

test("the context panel maps the window, what is left and auto-compaction", () => {
  const html = render(React.createElement(SessionVitalsBody, {
    panel: "context",
    contextUsage: { percent: 95, contextWindow: 1_000_000, tokens: 950_000 },
    autoCompactionEnabled: false,
    onOpenDetails() {},
  }));

  assert.match(html, /950k \/ 1\.0M/);
  assert.match(html, /50k left/);
  assert.match(html, /Auto-compaction/);
  assert.match(html, />off</);
  assert.match(html, /Compacting is suggested past 90%/);
  assert.match(html, /var\(--danger\)/, "past 90% the gauge turns red");
  assert.match(html, /Full usage/);
});

test("the context panel says so when no window is known", () => {
  const html = render(React.createElement(SessionVitalsBody, {
    panel: "context",
    contextUsage: { percent: null, contextWindow: 0, tokens: null },
  }));

  assert.match(html, /No data yet/);
  assert.doesNotMatch(html, /Auto-compaction/);
});

test("the cache panel splits reads, writes and uncached input", () => {
  const html = render(React.createElement(SessionVitalsBody, { panel: "cache", tokens }));

  assert.match(html, /Cache Read/);
  assert.match(html, /6\.0M/);
  assert.match(html, /Cache Write/);
  assert.match(html, /Input/);
  assert.match(html, /4\.0M/);
  assert.match(html, /60%/);
  assert.match(html, /Cache read ÷ \(input \+ cache read \+ cache write\)/);
  assert.match(html, /New or edited prompts invalidate part of the prefix cache/);
});

test("the cache panel waits for the first request", () => {
  const html = render(React.createElement(SessionVitalsBody, {
    panel: "cache",
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }));

  assert.match(html, /No data yet/);
  assert.doesNotMatch(html, /Cache Read/);
});

test("the cache panel aggregates the family and breaks it down", () => {
  const token = (input, cacheRead) => ({ input, output: 0, cacheRead, cacheWrite: 0, total: input + cacheRead });
  const familyUsage = {
    root: { tokens: token(100, 900), cost: 0.1, toolCalls: 1, activeMs: 1000, activeSpans: [[0, 1000]] },
    subagents: { tokens: token(100, 1900), cost: 0.2, toolCalls: 2, activeMs: 2000, activeSpans: [[0, 2000]] },
    total: { tokens: token(200, 2800), cost: 0.3, toolCalls: 3, activeMs: 2000, activeSpans: [[0, 2000]] },
    subagentCount: 1,
  };
  const html = render(React.createElement(SessionVitalsBody, {
    panel: "cache",
    tokens: token(100, 900),
    familyUsage,
  }));

  assert.match(html, /Avg cache hit rate · Total/);
  assert.match(html, />93%</);
  assert.match(html, /This session/);
  assert.match(html, /Sub-agents/);
  assert.match(html, /Total/);
  assert.match(html, />3k</);
});
