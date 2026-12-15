import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("./SessionMenu.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const { shortError } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("../lib/short-error.ts");

test("the session fills a constant slot, and a tight bar shows its tag", () => {
  // The slot's width is a number, not the text's: renaming must not reflow the
  // bar, or the label-collapse thresholds move under the reader (toolbar-layout).
  assert.match(source, /const TITLE_SLOT_WIDTH = \d+;/);
  assert.match(source, /width: TITLE_SLOT_WIDTH/);
  assert.match(source, /textOverflow: "ellipsis"/);

  // The bar shows the title alone (a value with a caret) and swaps it for a tag
  // when the labels are gone: no pencil, which read as "edit".
  assert.match(source, /className="session-menu-tag"/);
  assert.match(css, /\[data-toolbar-tight="true"\] \.session-menu-tag \{\s*display: inline-flex;/);
  assert.doesNotMatch(source, /<PencilSparkleIcon size=\{mobile \? 16 : 13\} \/>\n        \{!mobile && \(/);
  // The `data-main-toolbar-label` span carries no inline `display`:
  // globals.css hides it with `[data-toolbar-tight="true"] … > [data-main-toolbar-label]`,
  // and an inline style would win over that rule and leave the slot on screen.
  assert.match(source, /<span data-main-toolbar-label>\s*\n\s*<span\s*\n\s*data-title-slot="true"/);
  const labelSpan = source.slice(source.indexOf("<span data-main-toolbar-label>"));
  const labelTag = labelSpan.slice(0, labelSpan.indexOf(">"));
  assert.doesNotMatch(labelTag, /style=/);
});

test("a generated title waits as a suggestion, and undo puts the last one back", () => {
  // The model is asked for a title and writes nothing: `dry=1` on the same route
  // the old button called, so the reader accepts or discards it.
  assert.match(source, /\/auto-name\?dry=1/);
  assert.match(source, /method: "POST"/);
  assert.match(source, /setSuggestion\(body\.title\.trim\(\)\)/);
  // Applying is the only write, through the session's own rename route.
  assert.match(source, /method: "PATCH"/);
  assert.match(source, /body: JSON\.stringify\(\{ name \}\)/);
  assert.match(source, /onClick=\{\(\) => void applySuggestion\(\)\}/);
  assert.match(source, /onClick=\{\(\) => setSuggestion\(null\)\}/);
  // pi refuses an empty name, so the undo restores the stored one, or the title
  // the app derived from the first message when the session had no name.
  assert.match(source, /setUndoName\(storedName \|\| title\)/);
  assert.match(source, /if \(undoName === null\) return;/);
});

test("opening the panel writes nothing, and the bar's stack owns its dismissal", () => {
  const toggle = source.slice(source.indexOf("const toggleMenu = useCallback"), source.indexOf("useEffect(() => {\n    if (!open) return;"));
  assert.equal(toggle.includes("fetch("), false, "the first press must not call the server");
  // The panel is a bar menu: the shell (components/BarMenu.tsx) draws the frame,
  // the header, the close button and the Esc/outside-press rule, and the stack
  // guarantees it is the only one open.
  assert.match(source, /<BarMenu id="session" title=\{t\("title\.menu"\)\}>/);
  assert.match(source, /useBarMenu\(\)/);
  assert.match(source, /menu\.toggle\(anchoredSpec\("session", MENU_WIDTH, trigger\)\)/);
  assert.doesNotMatch(source, /createPortal\(/, "the shell portals, not the panel");
  // The whole title stays reachable: the tooltip and the panel's field.
  assert.match(source, /title=\{disabledReason \?\? title\}/);
  assert.match(source, /aria-label=\{`\$\{t\("title\.menu"\)\}: \$\{title\}`\}/);
  assert.match(source, /data-bar-menu-trigger="session"/);
});

test("a provider's failure reads as one line, not as its HTML page", async () => {
  assert.equal(shortError("  provider   HTTP 401 Unauthorized  "), "provider HTTP 401 Unauthorized");
  assert.equal(
    shortError("<html><body><h1>401</h1><p>Unauthorized</p></body></html>"),
    "401 Unauthorized",
  );
  const long = "x".repeat(400);
  const short = shortError(long);
  assert.equal(short.length, 161, "clipped to the cap plus the ellipsis");
  assert.ok(short.endsWith("…"));
});
