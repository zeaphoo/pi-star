import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  endFileDraft,
  getFileDraft,
  hasDirtyFileDrafts,
  isFileDraftDirty,
  markFileDraftConflict,
  markFileDraftSaved,
  moveFileDraft,
  replaceFileDraft,
  setFileDraftText,
  startFileDraft,
} = await jiti.import("./file-edit-drafts.ts");

const start = (path, text = "one\n") => startFileDraft(path, {
  text,
  base: "base-1",
  returnMode: "source",
  lineEnding: "lf",
  mixedLineEndings: false,
  external: false,
});

test("a draft is dirty only after its text changes, and a save moves the base", () => {
  start("/tmp/a.txt");
  const draft = getFileDraft("/tmp/a.txt");
  assert.equal(isFileDraftDirty(draft), false);
  setFileDraftText("/tmp/a.txt", "two\n");
  assert.equal(isFileDraftDirty(getFileDraft("/tmp/a.txt")), true);
  assert.equal(hasDirtyFileDrafts(), true);
  markFileDraftSaved("/tmp/a.txt", "two\n", "base-2");
  assert.equal(isFileDraftDirty(getFileDraft("/tmp/a.txt")), false);
  assert.equal(getFileDraft("/tmp/a.txt").base, "base-2");
  assert.equal(hasDirtyFileDrafts(), false);
  // Typing while the save was in flight leaves the new text dirty against the
  // saved base, so the next save starts from the bytes just written.
  setFileDraftText("/tmp/a.txt", "three\n");
  markFileDraftSaved("/tmp/a.txt", "two\n", "base-3");
  assert.equal(getFileDraft("/tmp/a.txt").base, "base-3");
  assert.equal(isFileDraftDirty(getFileDraft("/tmp/a.txt")), true);
  endFileDraft("/tmp/a.txt");
});

test("conflicts, reload revisions, moves and drops follow the draft", () => {
  start("/tmp/a.txt");
  markFileDraftConflict("/tmp/a.txt");
  assert.equal(getFileDraft("/tmp/a.txt").conflict, true);

  replaceFileDraft("/tmp/a.txt", {
    text: "from disk\n",
    base: "disk-1",
    returnMode: "diff",
    lineEnding: "crlf",
    mixedLineEndings: true,
    external: true,
  });
  const replaced = getFileDraft("/tmp/a.txt");
  assert.equal(replaced.text, "from disk\n");
  assert.equal(replaced.base, "disk-1");
  assert.equal(replaced.conflict, false);
  assert.equal(replaced.lineEnding, "crlf");
  assert.equal(replaced.mixedLineEndings, true);
  assert.equal(replaced.external, true);

  const revision = replaced.revision;
  replaceFileDraft("/tmp/a.txt", {
    text: "again\n",
    base: "disk-2",
    returnMode: "source",
    lineEnding: "lf",
    mixedLineEndings: false,
    external: false,
  });
  assert.ok(getFileDraft("/tmp/a.txt").revision > revision);

  moveFileDraft("/tmp/a.txt", "/tmp/b.txt");
  assert.equal(getFileDraft("/tmp/a.txt"), undefined);
  assert.equal(getFileDraft("/tmp/b.txt").base, "disk-2");
  endFileDraft("/tmp/b.txt");
  assert.equal(getFileDraft("/tmp/b.txt"), undefined);
});
