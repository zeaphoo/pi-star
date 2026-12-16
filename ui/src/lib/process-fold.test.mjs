import assert from "node:assert/strict";
import test from "node:test";

import { recallProcessFold, rememberProcessFold } from "./process-fold.ts";

test("a fold the reader chose comes back after the chat is mounted again", () => {
  rememberProcessFold("turn-1", false);
  assert.equal(recallProcessFold("turn-1"), false, "closed stays closed");
});

test("a remembered choice belongs to the turn, not to an answer phase", () => {
  // The group stays mounted when the answer lands, so the reader's choice is
  // remembered under one stable key.
  rememberProcessFold("turn-2", true);
  assert.equal(recallProcessFold("turn-2"), true);
  assert.equal(recallProcessFold("turn-2:answered"), undefined);
});

test("an unknown turn has no opinion, so the caller's default applies", () => {
  assert.equal(recallProcessFold("never-seen"), undefined);
});

test("only the most recent turns are remembered", () => {
  for (let index = 0; index < 40; index += 1) rememberProcessFold(`many-${index}`, index % 2 === 0);
  assert.equal(recallProcessFold("many-0"), undefined, "the oldest was dropped");
  assert.equal(recallProcessFold("many-39"), false);
});
