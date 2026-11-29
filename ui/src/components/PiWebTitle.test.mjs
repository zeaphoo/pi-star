import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { BRAND_TEXT, PiWebTitle } = await jiti.import("./PiWebTitle.tsx");
const { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } = await jiti.import("@/lib/panel-layout.ts");

const css = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");

/** A rule's declarations (its first rule for the selector). */
function rule(selector) {
  const start = css.indexOf(`\n${selector} {`);
  assert.notEqual(start, -1, `${selector} not found`);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
}

test("the brand is the logo and its name, with nothing to click", () => {
  const html = renderToStaticMarkup(React.createElement(PiWebTitle));
  assert.match(
    html,
    /^<span class="sidebar-brand"><svg class="sidebar-brand-logo" viewBox="0 0 512 512" aria-hidden="true">.*<\/svg><span class="sidebar-brand-text">Pi Star<\/span><\/span>$/,
  );
  assert.equal(BRAND_TEXT, "Pi Star");
  assert.doesNotMatch(html, /<button|is-version/, "the versions are in Settings › General, not behind a click");
  assert.doesNotMatch(html, /<link|preload/, "the inline mark needs no image preload");
  assert.doesNotMatch(html, /style=/, "no inline styles: its look is app/sidebar.css's");
});

test("the brand's text sits in the chevron column and yields in steps", () => {
  const brand = rule(".sidebar-brand");
  // Its text in the chevron column: the tree's 6px inset and a toggle's 5px.
  const [marginLeft] = brand.match(/margin: 0 0 0 (\d+)px;/).slice(1).map(Number);
  const [paddingLeft] = brand.match(/padding: \d+px (\d+)px;/).slice(1).map(Number);
  assert.equal(marginLeft + paddingLeft, 6 + 5);

  assert.match(brand, /(?:^|\s)font-family: var\(--font-mono\);/);
  assert.match(brand, /(?:^|\s)font-size: 15px;/);
  // Three 36px cells sit beside it (New's +, the layout switch, search), and
  // the text yields before New's label: the meta type, then the logo alone.
  assert.match(css, /\.sidebar-header\[data-fit="1"\] \.sidebar-brand,/);
  assert.match(css, /\[data-fit="3"\] \.sidebar-brand \{\s*font-size: 11px;\s*\}/);
  assert.match(css, /\.sidebar-header\[data-fit="2"\] \.sidebar-brand-text,/);
  assert.match(css, /\.sidebar-header\[data-fit="3"\] \.sidebar-new-label \{/);
  assert.doesNotMatch(css, /\.sidebar-brand\.is-version/, "the version state is gone");
  assert.match(css, /\.sidebar-brand-logo \{[^}]*width: 16px;[^}]*height: 16px;/);

  const logo = 16 + 6;
  const box = (text, fontSize) => marginLeft + 2 * paddingLeft + logo + text.length * 0.6 * fontSize;
  const newCell = 24 + 12 + 6 + 2 * 12; // padding, icon, gap, 新建
  const caret = 22;
  const borders = 2;
  const cells = 3 * 36;
  // At the default width the meta-type brand holds beside New's label.
  assert.ok(box(BRAND_TEXT, 11) + newCell + caret + borders + cells <= SIDEBAR_DEFAULT_WIDTH);
  // At the old 260px width it does not: the brand's text goes first, and the
  // logo beside New's label still fits there.
  assert.ok(box(BRAND_TEXT, 11) + newCell + caret + borders + cells > 260);
  assert.ok(box("", 11) + newCell + caret + borders + cells <= 260, "the logo beside New's label");
});
