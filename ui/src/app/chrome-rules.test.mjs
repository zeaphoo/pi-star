import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// The window's chrome follows two rules, and they are checked here rather than
// only written down, because both were broken one component at a time:
//
//   1. One bar height. Every bar is `--top-bar-height`, and that height includes
//      the bar's own 1px separator. A bar never adds its line to the height, and
//      no component keeps a numeric bar height of its own.
//   2. A line divides blocks, not neighbours. A vertical line is only drawn at a
//      panel's edge; buttons side by side in one bar are separated by spacing,
//      hover and the selected state, never by a border-left or border-right.

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the bar height tokens keep their documented values and include the separator", async () => {
  const css = await read("app/globals.css");
  const root = css.match(/\n:root \{([^}]*)\}/g)?.join("\n") ?? "";
  assert.match(root, /--top-bar-height: 36px;/);
  assert.match(root, /--file-row-height: 24px;/);
  // A touch screen gets a finger's height, and everything that reads the token
  // follows it without a second number.
  assert.match(css, /@media \(max-width: 640px\), \(pointer: coarse\) \{[\s\S]*?--top-bar-height: 44px;/);
  // Border-box everywhere is what makes the height include the separator.
  assert.match(css, /\*\s*\{\s*box-sizing: border-box;\s*\}/);
});

test("no component keeps a numeric bar height of its own", async () => {
  const files = [
    "components/AppShell.tsx",
    "components/CodeWorkspace.tsx",
    "components/GitWorkspace.tsx",
    "components/RightDock.tsx",
    "components/TerminalWorkspace.tsx",
  ];
  for (const file of files) {
    const source = await read(file);
    assert.doesNotMatch(source, /\b(?:const|let)\s+\w*HEIGHT\w*\s*=\s*\d+/, `${file} keeps a numeric bar height`);
    // A bar that holds a TabBar must own its height: the TabBar fills the token,
    // so the wrapper cannot also add a border below it.
    if (source.includes("<TabBar")) {
      assert.match(source, /height: "var\(--top-bar-height\)"/, `${file} wraps a TabBar without a bar height`);
    }
  }
});

test("the right panel's header draws no line between its buttons", async () => {
  const dock = await read("components/RightDock.tsx");
  assert.doesNotMatch(dock, /border(?:Left|Right)/, "RightDock.tsx draws a vertical border");
  assert.doesNotMatch(dock, /dock-header-divider/, "RightDock.tsx still has the header divider");
});

test("the sidebar header is one block, with no line between its buttons", async () => {
  const css = await read("app/sidebar.css");
  const header = css.match(/\n\.sidebar-header \{([^}]*)\}/)?.[1];
  assert.ok(header, ".sidebar-header rule not found");
  assert.doesNotMatch(header, /border-(?:left|right)/);
  const buttons = css.match(/\n\.sidebar-new-button,\n\.sidebar-search-toggle \{([^}]*)\}/)?.[1];
  assert.ok(buttons, "the header's button rule not found");
  assert.doesNotMatch(buttons, /border-(?:left|right)/);
  // The layout switch is a button in that row, not a cell of its own.
  assert.doesNotMatch(css, /\n\.sidebar-mode-toggle \{/, "the layout switch still owns a cell divider");
});

test("the only vertical line in the top bar is the sidebar's own edge", async () => {
  const source = await read("components/AppShell.tsx");
  const lines = source.match(/border(?:Left|Right): [^,\n]*var\(--border\)[^,\n]*,/g) ?? [];
  assert.equal(lines.length, 1, `AppShell.tsx draws ${lines.length} top-bar dividers, expected the sidebar edge only`);
  assert.match(source, /id="session-sidebar"[\s\S]{0,900}borderRight: "1px solid var\(--border\)"/, "the one line is not the sidebar's edge");
});
