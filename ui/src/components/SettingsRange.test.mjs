import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SettingsRange, rangeProgressPercent } = await jiti.import("./SettingsRange.tsx");

test("range progress is clamped to the track", () => {
  assert.equal(rangeProgressPercent(400, 100, 600), 60);
  assert.equal(rangeProgressPercent(0, 100, 600), 0);
  assert.equal(rangeProgressPercent(900, 100, 600), 100);
  assert.equal(rangeProgressPercent(1, 5, 5), 0);
});

test("SettingsRange exposes its filled portion as a CSS variable", () => {
  const html = renderToStaticMarkup(React.createElement(SettingsRange, { min: 100, max: 600, value: 400, "aria-label": "Weight", onChange() {} }));
  assert.match(html, /type="range"/);
  assert.match(html, /style="--settings-range-progress:60%"/);
});

test("all General range controls use SettingsRange and the themed track CSS", () => {
  const sources = [
    "./FontSettings.tsx",
    "./SettingsPanel.tsx",
    "./TerminalAppearanceSettings.tsx",
  ].map((name) => readFileSync(new URL(name, import.meta.url), "utf8"));
  for (const source of sources) {
    assert.match(source, /SettingsRange/);
    assert.doesNotMatch(source, /type="range"/);
  }
  const css = readFileSync(new URL("../app/settings.css", import.meta.url), "utf8");
  assert.match(css, /input\[type="range"\]::-webkit-slider-runnable-track/);
  assert.match(css, /input\[type="range"\]::-webkit-slider-thumb/);
  assert.match(css, /input\[type="range"\]::-moz-range-thumb/);
  assert.match(css, /--settings-range-progress/);
});
