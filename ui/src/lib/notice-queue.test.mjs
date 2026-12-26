import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_NOTICES,
  noticeReducer,
} from "./notice-queue.ts";

const notice = (id) => ({ id, message: id, type: "info" });

test("filling the shelf queues the rest and begins the oldest exit", () => {
  let state = { visible: [], pending: [] };
  for (let index = 1; index <= MAX_NOTICES; index += 1) {
    state = noticeReducer(state, { type: "add", notice: notice(`n${index}`) });
  }
  assert.equal(state.visible.length, MAX_NOTICES);
  assert.equal(state.pending.length, 0);

  state = noticeReducer(state, { type: "add", notice: notice("n6") });
  assert.equal(state.visible.length, MAX_NOTICES);
  assert.equal(state.visible[0].exiting, true);
  assert.deepEqual(state.pending.map((item) => item.id), ["n6"]);

  state = noticeReducer(state, { type: "remove", id: "n1" });
  assert.deepEqual(state.visible.map((item) => item.id), ["n2", "n3", "n4", "n5", "n6"]);
  assert.equal(state.pending.length, 0);
});

test("dismiss marks a visible notice exiting where it stands", () => {
  let state = { visible: [notice("n1"), notice("n2")], pending: [] };
  state = noticeReducer(state, { type: "dismiss", id: "n2" });
  assert.deepEqual(state.visible.map((item) => [item.id, Boolean(item.exiting)]), [["n1", false], ["n2", true]]);

  // Dismissing one already exiting or absent leaves the state alone.
  const same = noticeReducer(state, { type: "dismiss", id: "n2" });
  assert.equal(same, state);
  const missing = noticeReducer(state, { type: "dismiss", id: "missing" });
  assert.equal(missing, state);
});

test("several closed in a row all leave, and what waited shows once they are gone", () => {
  let state = { visible: [], pending: [] };
  for (const id of ["a", "b", "c"]) state = noticeReducer(state, { type: "add", notice: notice(id) });
  state = noticeReducer(state, { type: "dismiss", id: "b" });
  state = noticeReducer(state, { type: "dismiss", id: "c" });
  assert.deepEqual(state.visible.map((item) => Boolean(item.exiting)), [false, true, true]);
  assert.equal(noticeReducer(state, { type: "dismiss", id: "b" }), state, "a second click changes nothing");

  state = noticeReducer(state, { type: "add", notice: notice("d") });
  state = noticeReducer(state, { type: "remove", id: "b" });
  state = noticeReducer(state, { type: "remove", id: "c" });
  assert.deepEqual(state.visible.map((item) => item.id), ["a", "d"]);
  assert.ok(state.visible.every((item) => !item.exiting));
  assert.deepEqual(state.pending, []);
});
