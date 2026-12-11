import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// The topic notes in docs/agents/ are only useful if they are reachable and still
// describe this tree. This keeps both halves honest: a note with no link from
// AGENTS.md is one nobody is told to read, and a note naming a file that has been
// deleted or moved misleads the next change.
const root = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const NOTES_DIR = "docs/agents/";
const notes = readdirSync(new URL(NOTES_DIR, root)).filter((name) => name.endsWith(".md")).sort();

test("every topic note is linked from AGENTS.md, and every link names a note", () => {
  const agents = read("AGENTS.md");
  const linked = [...agents.matchAll(/docs\/agents\/([\w-]+\.md)\)/g)].map((match) => match[1]).sort();
  assert.deepEqual(linked, notes, "AGENTS.md's Topic notes must link exactly the notes on disk");
});

test("every file a note names exists", () => {
  const missing = [];
  for (const note of notes) {
    const source = read(NOTES_DIR + note);
    // Only the `Files:` lines are a file list; prose may name a module in passing.
    const lists = source.split("\n").filter((line) => line.startsWith("Files:"));
    assert.ok(lists.length > 0, `${note} has no Files: line`);
    const paths = lists.flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]));
    assert.ok(paths.length > 0, `${note}'s Files: line names nothing`);
    for (const path of paths) {
      if (!existsSync(new URL(path, root))) missing.push(`${note}: ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});
