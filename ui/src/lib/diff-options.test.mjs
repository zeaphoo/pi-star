import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  DIFF_OPTIONS_DEFAULT,
  DIFF_OPTIONS_STORAGE_KEY,
  getDiffOptions,
  parseDiffOptions,
  setDiffOptions,
} = await jiti.import("./diff-options.ts");

test("only a known display and a boolean whitespace choice parse", () => {
  assert.deepEqual(parseDiffOptions('{"display":"split","hideWhitespace":true}'), {
    display: "split",
    hideWhitespace: true,
  });
  assert.deepEqual(parseDiffOptions('{"display":"unified","hideWhitespace":false}'), DIFF_OPTIONS_DEFAULT);
  for (const raw of ["", "null", "[]", '{"display":"wide","hideWhitespace":false}', '{"display":"split"}', "not json"]) {
    assert.equal(parseDiffOptions(raw), undefined, raw);
  }
});

test("the choice is stored under the shared key and removed at the default", () => {
  const stored = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key),
    },
    addEventListener() {},
    removeEventListener() {},
  };
  assert.deepEqual(getDiffOptions(), DIFF_OPTIONS_DEFAULT);
  setDiffOptions({ display: "split", hideWhitespace: true });
  assert.deepEqual(getDiffOptions(), { display: "split", hideWhitespace: true });
  assert.equal(
    stored.get(DIFF_OPTIONS_STORAGE_KEY),
    '{"display":"split","hideWhitespace":true}',
  );
  setDiffOptions(DIFF_OPTIONS_DEFAULT);
  assert.equal(stored.has(DIFF_OPTIONS_STORAGE_KEY), false);
  assert.deepEqual(getDiffOptions(), DIFF_OPTIONS_DEFAULT);
});
