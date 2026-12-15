import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  CONCRETE_THINKING_LEVEL_IDS,
  DEFAULT_THINKING_LEVEL,
  THINKING_LEVEL_IDS,
  clampThinkingLevel,
  isConcreteThinkingLevel,
  offeredThinkingLevels,
} = await jiti.import("./thinking-levels.ts");

test("concrete levels are every id except auto", () => {
  assert.deepEqual(
    [...CONCRETE_THINKING_LEVEL_IDS],
    THINKING_LEVEL_IDS.filter((id) => id !== "auto"),
  );
  assert.equal(DEFAULT_THINKING_LEVEL, "medium");
});

test("isConcreteThinkingLevel rejects auto and unknown values", () => {
  for (const level of CONCRETE_THINKING_LEVEL_IDS) assert.equal(isConcreteThinkingLevel(level), true);
  assert.equal(isConcreteThinkingLevel("auto"), false);
  assert.equal(isConcreteThinkingLevel(undefined), false);
  assert.equal(isConcreteThinkingLevel(""), false);
});

test("auto is offered only before a session pins a level", () => {
  const concrete = THINKING_LEVEL_IDS.filter((id) => id !== "auto");
  assert.deepEqual(offeredThinkingLevels(null, false), concrete);
  assert.deepEqual(offeredThinkingLevels(null, true), [...THINKING_LEVEL_IDS]);
  // The model's supported levels narrow the concrete rows; auto stays.
  assert.deepEqual(offeredThinkingLevels(["low", "high"], true), ["auto", "low", "high"]);
  assert.deepEqual(offeredThinkingLevels(["low", "high"], false), ["low", "high"]);
});

test("a starting level clamps to what the model offers", () => {
  assert.equal(clampThinkingLevel("medium", ["low", "medium", "high"]), "medium");
  assert.equal(clampThinkingLevel("minimal", ["low", "high"]), "low", "nearest above");
  assert.equal(clampThinkingLevel("max", ["low", "high"]), "high", "nearest below");
  assert.equal(clampThinkingLevel("medium", []), "off", "nothing offered");
});
