import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { readMarkdownHeadings } = await jiti.import("./MarkdownContentsButton.tsx");
const { SidebarMenuSurface } = await jiti.import("./SidebarMenu.tsx");
const h = React.createElement;

function heading(tagName, anchor, text, mathNodes = []) {
  const removed = [];
  return {
    tagName,
    dataset: { headingAnchor: anchor },
    cloneNode: () => ({
      querySelectorAll: () => mathNodes.map((node) => ({ remove: () => removed.push(node) })),
      textContent: text,
    }),
    removed,
  };
}

test("reads rendered headings in order, relative to the top level, skipping empty ones", () => {
  const headings = [
    heading("H2", "setup", "Setup"),
    heading("H3", "details", "  Details\n  here "),
    heading("H1", "logo", "   "),
    heading("H2", "math", "Energy E = mc²", ["mathml"]),
  ];
  const root = { querySelectorAll: () => headings };
  assert.deepEqual(readMarkdownHeadings(root), [
    { anchor: "setup", label: "Setup", level: 0 },
    { anchor: "details", label: "Details here", level: 1 },
    { anchor: "math", label: "Energy E = mc²", level: 0 },
  ]);
  assert.equal(headings.at(-1).removed.length, 1);
});

test("a leveled menu item drops its icon slot and carries its depth as a CSS variable", async () => {
  const html = renderToStaticMarkup(h(SidebarMenuSurface, {
    sheet: false,
    ariaLabel: "Table of contents",
    items: [
      { type: "item", id: "setup", label: "Setup", title: "Setup", level: 0, onSelect: () => {} },
      { type: "item", id: "details", label: "Details", title: "Details", level: 1, onSelect: () => {} },
    ],
    cancelLabel: "Cancel",
    onActivate: () => {},
    onClose: () => {},
  }));
  assert.match(html, /class="sidebar-menu-item is-leveled" style="--menu-item-level:1"/);
  assert.doesNotMatch(html, /sidebar-menu-icon/);
  const css = await readFile(new URL("../app/sidebar-menu.css", import.meta.url), "utf8");
  assert.match(css, /\.sidebar-menu-item\.is-leveled\s*\{\s*padding-inline-start:\s*calc\(8px \+ var\(--menu-item-level\) \* 12px\)/);
  assert.match(css, /\.sidebar-sheet \.sidebar-menu-item\.is-leveled\s*\{\s*padding-inline-start:\s*calc\(16px \+ var\(--menu-item-level\) \* 14px\)/);
});
