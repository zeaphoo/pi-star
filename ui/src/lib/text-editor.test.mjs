import assert from "node:assert/strict";
import test from "node:test";
import { detectIndentUnit } from "./text-editor.ts";

test("the indentation follows the file's own lines", () => {
  assert.equal(detectIndentUnit("a\n\tb\n"), "\t");
  assert.equal(detectIndentUnit("a\n  b\n    c\n"), "  ");
  assert.equal(detectIndentUnit("a\n    b\n"), "    ");
  assert.equal(detectIndentUnit("a\nb\n"), "  ");
  assert.equal(detectIndentUnit(""), "  ");
});
