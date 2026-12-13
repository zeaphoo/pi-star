import assert from "node:assert/strict";
import test from "node:test";

import { recallProcessFold, rememberProcessFold } from "./process-fold.ts";

test("a fold the reader chose comes back after the chat is mounted again", () => {
  rememberProcessFold("turn-1\0answered", false);
  assert.equal(recallProcessFold("turn-1\0answered"), false, "closed stays closed");
});

test("the phase is part of the key, so a turn that gains its answer takes the default", () => {
  // Open while the answer is still being written, closed once it lands: the two
  // phases are separate keys, and a key nobody chose has no memo at all.
  rememberProcessFold("turn-2\0processing", true);
  assert.equal(recallProcessFold("turn-2\0processing"), true);
  assert.equal(recallProcessFold("turn-2\0answered"), undefined);
});

test("an unknown turn has no opinion, so the caller's default applies", () => {
  assert.equal(recallProcessFold("never-seen"), undefined);
});

test("only the most recent turns are remembered", () => {
  for (let index = 0; index < 40; index += 1) rememberProcessFold(`many-${index}`, index % 2 === 0);
  assert.equal(recallProcessFold("many-0"), undefined, "the oldest was dropped");
  assert.equal(recallProcessFold("many-39"), false);
});
