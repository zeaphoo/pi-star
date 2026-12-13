import assert from "node:assert/strict";
import test from "node:test";

import { scheduleTurnListRefresh, TURN_LIST_REFRESH_MS } from "./checkpoint-refresh.ts";

test("re-reads the checkpoint list a few times after a turn settles", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  scheduleTurnListRefresh(() => { reads += 1; });
  assert.equal(reads, 0, "nothing is read before the first delay elapses");
  for (const delay of TURN_LIST_REFRESH_MS) t.mock.timers.tick(delay);
  assert.equal(reads, TURN_LIST_REFRESH_MS.length, "one read per delay");
});

test("the reads outlive the run that scheduled them", (t) => {
  // A queued follow-up starts the moment the turn ends, so nothing here is tied
  // to the session going idle again: the timers are only ever cancelled by the
  // caller, never by a new run.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  scheduleTurnListRefresh(() => { reads += 1; }, [100, 200]);
  t.mock.timers.tick(99);
  assert.equal(reads, 0);
  t.mock.timers.tick(1);
  assert.equal(reads, 1);
  t.mock.timers.tick(100);
  assert.equal(reads, 2);
});

test("cancelling drops the reads that have not happened yet", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const cancel = scheduleTurnListRefresh(() => { reads += 1; }, [100, 200, 300]);
  t.mock.timers.tick(100);
  assert.equal(reads, 1);
  cancel();
  t.mock.timers.tick(1000);
  assert.equal(reads, 1, "a cancelled schedule stops reading");
});

test("the first read is immediate, so a fast commit is not waited for", () => {
  assert.equal(TURN_LIST_REFRESH_MS[0], 0);
  // The commit runs after the run settles; a large tree can take a few seconds.
  assert.ok(TURN_LIST_REFRESH_MS.at(-1) >= 6000);
});
