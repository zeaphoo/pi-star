import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TOUCH_ROWS_QUERY } from "./useIsMobile.ts";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("the sidebar row sizes switch on the same query in JS and CSS", () => {
  // globals.css turns --row-height / --file-row-height (and their buttons)
  // into the touch sizes on this query; the session list's heights read it
  // through useTouchRows, so the two lists never mix sizes on a tablet.
  assert.equal(TOUCH_ROWS_QUERY, "(max-width: 640px), (pointer: coarse)");
  assert.ok(css.includes(`@media ${TOUCH_ROWS_QUERY}`), "globals.css switches the row tokens on this query");
});
