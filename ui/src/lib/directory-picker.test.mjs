import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { directoryFilterText, directorySuggestionDirectory, sameDirectory, filterDirectoryEntries, formatDirectoryModified, sortDirectoryEntries } = await createJiti(import.meta.url).import("./directory-picker.ts");

const entries = [
  { name: "zeta", modifiedMs: 30 },
  { name: "Alpha", modifiedMs: 20 },
  { name: "beta", modifiedMs: 10 },
];

test("sorts folders by name or newest modification", () => {
  assert.deepEqual(sortDirectoryEntries(entries, "name", "en").map((entry) => entry.name), ["Alpha", "beta", "zeta"]);
  assert.deepEqual(sortDirectoryEntries(entries, "modified", "en").map((entry) => entry.name), ["zeta", "Alpha", "beta"]);
  assert.deepEqual(sortDirectoryEntries([{ name: "b", modifiedMs: 5 }, { name: "a", modifiedMs: 5 }], "modified", "en").map((entry) => entry.name), ["a", "b"]);
});

test("formats today as a clock time and earlier years as a date", () => {
  const now = new Date(2026, 0, 2, 15, 0);
  assert.equal(formatDirectoryModified(new Date(2026, 0, 2, 9, 5).getTime(), "en-US", now), "09:05 AM");
  assert.equal(formatDirectoryModified(new Date(2025, 10, 20, 9, 5).getTime(), "en-US", now), "11/20/2025");
  assert.equal(formatDirectoryModified(null, "en-US", now), "");
});

test("the path input filters the folder shown by the name being typed", () => {
  // A full path inside the shown folder filters by its last part.
  assert.equal(directoryFilterText("/home/me/pro", "/home/me"), "pro");
  // A bare name is an entry of the shown folder.
  assert.equal(directoryFilterText("pro", "/home/me"), "pro");
  // A deeper path filters by its first segment until that folder is opened.
  assert.equal(directoryFilterText("/home/me/src/co", "/home/me"), "src");
  assert.equal(directoryFilterText("co", "/home/me/src"), "co");
  // The shown folder itself, or a path ending in a separator, filters nothing.
  assert.equal(directoryFilterText("/home/me", "/home/me"), "");
  assert.equal(directoryFilterText("/home/me/", "/home/me"), "");
  assert.equal(directoryFilterText("", "/home/me"), "");
  // A path elsewhere, a home path and dot names do not filter the listing.
  assert.equal(directoryFilterText("/srv/other", "/home/me"), "");
  assert.equal(directoryFilterText("~/pro", "/home/me"), "");
  assert.equal(directoryFilterText("..", "/home/me"), "");
  // Roots and Windows separators.
  assert.equal(directoryFilterText("/hom", "/"), "hom");
  assert.equal(directoryFilterText("hom", "/"), "hom");
  assert.equal(directoryFilterText("C:\\repo\\pr", "C:\\repo"), "pr");
  assert.equal(directoryFilterText("C:\\repo", "C:\\repo"), "");
  assert.equal(directoryFilterText("C:\\other", "C:\\repo"), "");
});

test("suggestion lookup lists the parent of the path being typed", () => {
  // Editing the last segment of an absolute path must narrow that parent's
  // listing, even while the picker still shows the previously opened folder.
  assert.equal(directorySuggestionDirectory("/home/ubuntu/workspace/bbb"), "/home/ubuntu/workspace");
  // A trailing separator lists that directory itself.
  assert.equal(directorySuggestionDirectory("/home/ubuntu/workspace/"), "/home/ubuntu/workspace");
  assert.equal(directorySuggestionDirectory("/"), "/");
  assert.equal(directorySuggestionDirectory("C:\\repo\\pr"), "C:\\repo");
  assert.equal(directorySuggestionDirectory("C:\\repo\\"), "C:\\repo");
  assert.equal(directorySuggestionDirectory("C:\\repo"), "C:\\");
  assert.equal(directorySuggestionDirectory("C:/"), "C:/");
  // Relative names filter the folder already shown; home paths are left alone.
  assert.equal(directorySuggestionDirectory("bbb"), null);
  assert.equal(directorySuggestionDirectory("~/pro"), null);
  assert.equal(directorySuggestionDirectory(""), null);
});

test("sameDirectory ignores separator and trailing slash spelling", () => {
  assert.equal(sameDirectory("/home/me/", "/home/me"), true);
  assert.equal(sameDirectory("C:\\repo", "C:/repo/"), true);
  assert.equal(sameDirectory("/home/me", "/home/other"), false);
  assert.equal(sameDirectory("", "/home/me"), false);
});

test("filtering folders is case-insensitive and keeps the chosen order", () => {
  assert.deepEqual(filterDirectoryEntries(entries, "AL").map((entry) => entry.name), ["Alpha"]);
  assert.deepEqual(filterDirectoryEntries(entries, "et").map((entry) => entry.name), ["zeta", "beta"]);
  assert.deepEqual(filterDirectoryEntries(entries, "B").map((entry) => entry.name), ["beta"]);
  assert.deepEqual(filterDirectoryEntries(entries, "").map((entry) => entry.name), ["zeta", "Alpha", "beta"]);
  assert.deepEqual(filterDirectoryEntries(entries, "nope"), []);
  const copy = filterDirectoryEntries(entries, "");
  assert.notEqual(copy, entries, "an empty query returns a copy, not the caller's array");
});
