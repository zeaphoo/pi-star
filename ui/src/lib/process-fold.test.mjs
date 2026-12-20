import assert from "node:assert/strict";
import test from "node:test";

import { recallProcessFold, recallProcessFoldOpenForm, rememberProcessFold } from "./process-fold.ts";

test("a fold the reader chose comes back after the chat is mounted again", () => {
  rememberProcessFold("turn-1", "collapsed");
  assert.equal(recallProcessFold("turn-1"), "collapsed", "closed stays closed");
});

test("peek and expanded are remembered as distinct open forms", () => {
  rememberProcessFold("turn-peek", "peek");
  rememberProcessFold("turn-open", "expanded");
  assert.equal(recallProcessFold("turn-peek"), "peek");
  assert.equal(recallProcessFold("turn-open"), "expanded");
});

test("collapsing keeps the open form to return to when the header reopens the turn", () => {
  rememberProcessFold("turn-collapse-peek", "peek");
  rememberProcessFold("turn-collapse-peek", "collapsed");
  assert.equal(recallProcessFold("turn-collapse-peek"), "collapsed");
  assert.equal(recallProcessFoldOpenForm("turn-collapse-peek"), "peek", "reopening returns to peek, not full expansion");

  rememberProcessFold("turn-collapse-open", "expanded");
  rememberProcessFold("turn-collapse-open", "collapsed");
  assert.equal(recallProcessFoldOpenForm("turn-collapse-open"), "expanded");
  assert.equal(recallProcessFoldOpenForm("never-opened"), "expanded");
});

test("a remembered choice belongs to the turn, not to an answer phase", () => {
  // The group stays mounted when the answer lands, so the reader's choice is
  // remembered under one stable key.
  rememberProcessFold("turn-2", "expanded");
  assert.equal(recallProcessFold("turn-2"), "expanded");
  assert.equal(recallProcessFold("turn-2:answered"), undefined);
});

test("an unknown turn has no opinion, so the caller's default applies", () => {
  assert.equal(recallProcessFold("never-seen"), undefined);
});

test("only the most recent turns are remembered", () => {
  for (let index = 0; index < 40; index += 1) {
    rememberProcessFold(`many-${index}`, index % 2 === 0 ? "peek" : "collapsed");
  }
  assert.equal(recallProcessFold("many-0"), undefined, "the oldest was dropped");
  assert.equal(recallProcessFold("many-39"), "collapsed");
});
