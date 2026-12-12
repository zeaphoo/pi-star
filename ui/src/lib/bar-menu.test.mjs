import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { anchoredSpec, barMenuBox, isSameMenu, sheetSpec } from "./bar-menu.ts";

const bar = { left: 300, top: 0, bottom: 36, width: 1000 };
const windowSize = { width: 1400, height: 900 };

test("an anchored menu hangs from the bar, inside the window", () => {
  const spec = anchoredSpec("agents", 420, { getBoundingClientRect: () => ({ left: 120, bottom: 36 }) });
  const box = barMenuBox(spec, bar, windowSize);
  assert.equal(box.mode, "anchored");
  assert.equal(box.left, 120);
  // Both kinds start at the bar's own lower edge: no gap, and no second line.
  assert.equal(box.top, bar.bottom);
  assert.equal(box.width, 420);
  assert.ok(box.maxHeight <= windowSize.height - bar.bottom, "the panel stays off the window's bottom edge");

  // A button near the right edge: the panel slides in rather than hanging out.
  const right = anchoredSpec("branches", 420, { getBoundingClientRect: () => ({ left: 1300, bottom: 36 }) });
  assert.equal(barMenuBox(right, bar, windowSize).left, windowSize.width - 420 - 8);

  // A phone: the panel is the window less a gutter on each side.
  const phone = barMenuBox(anchoredSpec("agents", 720, null), null, { width: 390, height: 800 });
  assert.equal(phone.width, 390 - 16);
  assert.equal(phone.left, 8);
  // With no bar on screen, a menu still sits below its own button.
  const away = barMenuBox(
    anchoredSpec("agents", 420, { getBoundingClientRect: () => ({ left: 40, bottom: 120 }) }),
    null,
    windowSize,
  );
  assert.equal(away.top, 126);
});

test("a sheet covers the bar's width from its lower edge", () => {
  const box = barMenuBox(sheetSpec("stats"), bar, windowSize);
  assert.equal(box.mode, "sheet");
  assert.equal(box.left, bar.left);
  assert.equal(box.width, bar.width);
  assert.equal(box.top, bar.bottom);
  assert.equal(box.maxHeight, windowSize.height - bar.bottom - 8);
});

test("one menu at a time: a press on another button is not the same menu", () => {
  const session = anchoredSpec("session", 720, null);
  assert.equal(isSameMenu(session, "session"), true);
  assert.equal(isSameMenu(session, "stats"), false);
  assert.equal(isSameMenu(null, "session"), false);
});

test("the bar keeps one stack, one shell and one pressed look", async () => {
  const shell = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const menu = await readFile(new URL("../components/BarMenu.tsx", import.meta.url), "utf8");

  // The old per-panel state is gone: the stack decides what is open.
  assert.doesNotMatch(shell, /activeTopPanel|topPanelPos/);
  // Every bar panel is drawn by the one shell, with an id of the stack.
  for (const id of ["agents", "stats", "branches", "debug"]) {
    assert.match(shell, new RegExp(`<BarMenu id="${id}"`), id);
  }
  assert.match(shell, /<BarMenuProvider value=\{barMenu\}>/);
  // The shell owns the frame, the header, the dismissal and the stacking.
  assert.match(menu, /className=\{`bar-menu is-\$\{box\.mode\}`\}/);
  assert.match(menu, /addEventListener\("pointerdown", onPointerDown, true\)/);
  assert.match(menu, /addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(menu, /event\.key !== "Escape"/);
  // The trigger's press is the stack's own business, so it does not clear the
  // menu the press is about to toggle.
  assert.match(menu, /closest\?\.\("\[data-bar-menu-trigger\]"\)/);
  // A layer takes a token, not a number.
  assert.match(css, /--z-bar-menu: \d+;/);
  assert.match(css, /\.bar-menu \{\s*z-index: var\(--z-bar-menu\);/);
  assert.match(css, /\[data-bar-menu-trigger\]\[aria-expanded="true"\] \{\s*background: var\(--bg-selected\);/);
});
