import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./FileExplorer.tsx", import.meta.url), "utf8");

test("rename and new-folder inputs leave Enter and Escape to the IME while composing", () => {
  assert.match(source, /function isImeKey\(event: React\.KeyboardEvent<HTMLInputElement>\): boolean/);
  // Rename: a composing Enter must not submit the form, and a composing Escape
  // must not close the dialog; a plain Escape still closes it.
  assert.match(source, /if \(isImeKey\(event\)\) \{\s*if \(event\.key === "Enter" \|\| event\.key === "Escape"\) event\.preventDefault\(\);\s*return;\s*\}/);
  assert.match(source, /if \(event\.key === "Escape"\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);/);
  // New folder: the same implicit-submit guard on its input.
  assert.match(source, /if \(isImeKey\(event\) && \(event\.key === "Enter" \|\| event\.key === "Escape"\)\) event\.preventDefault\(\);/);
});
