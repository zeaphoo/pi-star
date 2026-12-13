import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { DARK_THEMES, LIGHT_THEMES } from "../lib/theme.ts";

// Status text (--danger / --warning / --success) must read in every theme: WCAG
// AA (4.5:1) on the surfaces it sits on. The tokens exist so a red says the same
// thing everywhere; these checks keep both halves of that promise.
const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The top-level rules (not those inside @media or @supports), in source order. */
function topLevelRules(source) {
  const rules = [];
  let depth = 0;
  let start = 0;
  let selector = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      if (depth === 0) {
        selector = source.slice(start, index).trim();
        start = index + 1;
      }
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        if (!selector.startsWith("@")) rules.push({ selectors: selector.split(",").map((part) => part.trim()), body: source.slice(start, index) });
        start = index + 1;
      }
    }
  }
  return rules;
}

const RULES = topLevelRules(css);

// The selectors that set a palette's custom properties, with their specificity.
function matchSpecificity(selector, theme, dark) {
  if (selector === ":root") return 10;
  if (selector === "html.dark") return dark ? 11 : null;
  if (selector === `[data-theme="${theme}"]`) return 10;
  if (selector === `html[data-theme="${theme}"]`) return 11;
  return null;
}

function themeVariables(theme) {
  const dark = DARK_THEMES.includes(theme);
  const matched = [];
  RULES.forEach((rule, order) => {
    const specificity = Math.max(-1, ...rule.selectors.map((selector) => matchSpecificity(selector, theme, dark) ?? -1));
    if (specificity >= 0) matched.push({ specificity, order, body: rule.body });
  });
  matched.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  const variables = {};
  for (const { body } of matched) {
    for (const [, name, value] of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) variables[name] = value.trim();
  }
  return variables;
}

function parseColor(value) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join("") : hex[1];
    return { rgb: digits.match(/../g).map((part) => parseInt(part, 16)) };
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
  if (rgba) return { rgb: rgba.slice(1, 4).map(Number) };
  throw new Error(`Unsupported color: ${value}`);
}

function contrast(a, b) {
  const luminance = (rgb) => {
    const [r, g, bl] = rgb.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const SURFACES = ["bg", "bg-panel", "tool-bg", "assistant-bg"];

for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
  test(`${theme}: status colors meet WCAG AA on every surface`, () => {
    const variables = themeVariables(theme);
    for (const status of ["danger", "warning", "success"]) {
      assert.ok(variables[status], `--${status} is defined`);
      const text = parseColor(variables[status]).rgb;
      for (const surface of SURFACES) {
        const background = parseColor(variables[surface]).rgb;
        const ratio = contrast(text, background);
        assert.ok(ratio >= 4.5, `--${status} on --${surface}: ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

// A changed file's glyph reads the same everywhere, so its colours are tokens
// too: `--file-status-*` alias the status tokens above (the accent for a rename,
// and a literal orange for a conflict, which needs to read apart from a delete
// and a modify). A glyph is a graphic, so WCAG 1.4.11 asks 3:1 rather than the
// 4.5:1 text needs.
const FILE_STATUS_TOKENS = ["added", "modified", "deleted", "renamed", "conflict"];

/** Follow `var(--x)` aliases down to a literal colour. */
function resolveColor(variables, value, seen = new Set()) {
  const alias = /^var\(\s*--([\w-]+)\s*\)$/.exec(value.trim());
  if (!alias) return parseColor(value);
  if (seen.has(alias[1])) throw new Error(`--${alias[1]} aliases itself`);
  seen.add(alias[1]);
  const next = variables[alias[1]];
  if (!next) throw new Error(`--${alias[1]} is not defined`);
  return resolveColor(variables, next, seen);
}

for (const theme of [...LIGHT_THEMES, ...DARK_THEMES]) {
  test(`${theme}: file status colours meet WCAG AA for graphics`, () => {
    const variables = themeVariables(theme);
    for (const status of FILE_STATUS_TOKENS) {
      assert.ok(variables[`file-status-${status}`], `--file-status-${status} is defined`);
      const glyph = resolveColor(variables, variables[`file-status-${status}`]).rgb;
      for (const surface of SURFACES) {
        const background = parseColor(variables[surface]).rgb;
        const ratio = contrast(glyph, background);
        assert.ok(ratio >= 3, `--file-status-${status} on --${surface}: ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

// The tokens only help where they are used: status text, an icon's stroke and a
// border take them, never a literal red, amber or green, which reads on one
// background and not another. Backgrounds keep their own colors (white text sits
// on a red button), and categorical palettes are not status: the terminal's ANSI
// colors, the favicon badge that has to match the sidebar's dots, and the
// reasoning-level scale.
test("status text, strokes and borders take the tokens, not literal colors", () => {
  const STATUS_HEX = /#(?:4ade80|22c55e|16a34a|10b981|34d399|f87171|ef4444|dc2626|b91c1c|f59e0b|fbbf24|d97706|ca8a04|d6a84b|eab308|28a745|d73a49|f0b429|6f42c1|f66a0a)\b/i;
  const USE = /\b(?:color|stroke|fill|borderColor|border|border(?:Top|Bottom|Left|Right))\b\s*[:=]/;
  const CATEGORICAL = /^lib\/(?:terminal-theme|favicon-badge)\.ts$/;
  const offenders = [];
  for (const dir of ["components", "hooks", "lib", "app"]) {
    for (const name of readdirSync(new URL(`../${dir}/`, import.meta.url))) {
      if (!/\.(?:tsx?|css)$/.test(name) || /\.test\./.test(name)) continue;
      if (CATEGORICAL.test(`${dir}/${name}`)) continue;
      const lines = readFileSync(new URL(`../${dir}/${name}`, import.meta.url), "utf8").split("\n");
      lines.forEach((line, index) => {
        if (STATUS_HEX.test(line) && USE.test(line) && !/background/.test(line)) offenders.push(`${dir}/${name}:${index + 1}`);
      });
    }
  }
  assert.deepEqual(offenders, []);
});
