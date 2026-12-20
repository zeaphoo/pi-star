import assert from "node:assert/strict";
import test from "node:test";

const { sidebarSearchQuery } = await import("./sidebar-open.ts");

test("the query says whether this tab's sidebar is closed, and nothing else", () => {
  assert.equal(sidebarSearchQuery("", true), null, "already open: nothing to replace");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", true), "", "the parameter goes");
  assert.equal(sidebarSearchQuery("sidebar=open", true), null, "any value but collapsed reads as open");
  assert.equal(sidebarSearchQuery("", false), "sidebar=collapsed");
  assert.equal(sidebarSearchQuery("sidebar=open", false), "sidebar=collapsed", "an open link toggled closed");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", false), null, "already closed: nothing to replace");
  assert.equal(sidebarSearchQuery("session=abc", false), "session=abc&sidebar=collapsed");
  assert.equal(sidebarSearchQuery("session=abc&sidebar=collapsed", true), "session=abc");
  assert.equal(sidebarSearchQuery("cwd=%2Ftmp%2Fx", false), "cwd=%2Ftmp%2Fx&sidebar=collapsed");
  const closed = sidebarSearchQuery("session=abc", false);
  assert.equal(new URLSearchParams(closed).get("sidebar"), "collapsed");
  assert.equal(new URLSearchParams(sidebarSearchQuery(closed, true)).get("sidebar"), null);
});
