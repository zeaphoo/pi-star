import assert from "node:assert/strict";
import test from "node:test";
import { displayPathWithin, shortenPath } from "./display-path.ts";

test("shows a macOS, Linux or Windows home folder as ~", () => {
  assert.equal(shortenPath("/Users/alex/repo/a.md"), "~/repo/a.md");
  assert.equal(shortenPath("/home/alex"), "~");
  assert.equal(shortenPath("C:\\Users\\alex\\repo"), "~\\repo");
  assert.equal(shortenPath("c:/Users/alex"), "~");
  assert.equal(shortenPath("/opt/repo"), "/opt/repo");
  // Only a leading home folder counts.
  assert.equal(shortenPath("/srv/Users/alex"), "/srv/Users/alex");
});

test("shows a path inside the root relative to it", () => {
  assert.equal(displayPathWithin("/Users/alex/repo/.pi/skills/a/SKILL.md", "/Users/alex/repo"), "./.pi/skills/a/SKILL.md");
  assert.equal(displayPathWithin("/Users/alex/repo/x", "/Users/alex/repo/"), "./x");
  assert.equal(displayPathWithin("C:\\repo\\x\\SKILL.md", "C:\\repo"), "./x\\SKILL.md");
});

test("a sibling folder that shares the root's prefix is not inside it", () => {
  assert.equal(displayPathWithin("/Users/alex/repo-other/x", "/Users/alex/repo"), "~/repo-other/x");
  assert.equal(displayPathWithin("/opt/elsewhere/x", "/Users/alex/repo"), "/opt/elsewhere/x");
  assert.equal(displayPathWithin("/Users/alex/x", ""), "~/x");
});

test("a missing path reads as empty rather than throwing", () => {
  assert.equal(shortenPath(null), "");
  assert.equal(shortenPath(undefined), "");
  assert.equal(displayPathWithin(null, "/Users/alex/repo"), "");
  assert.equal(displayPathWithin("/Users/alex/repo/x", null), "~/repo/x");
});

test("drops Windows' extended-length prefix, which is a filesystem detail", () => {
  assert.equal(shortenPath("\\\\?\\C:\\Users\\alex\\repo"), "~\\repo");
  assert.equal(shortenPath("\\\\?\\UNC\\server\\share\\repo"), "\\\\server\\share\\repo");
  // A path that happens to start with a single backslash pair stays as it is.
  assert.equal(shortenPath("\\\\server\\share"), "\\\\server\\share");
});
