import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  checkSamplingParams,
  parseSamplingParamsText,
  SAMPLING_PARAMS_APIS,
  samplingParamsApply,
  SamplingParamsError,
  samplingParamsText,
  syncSamplingParamsText,
  validSamplingParams,
} = await jiti.import("./model-sampling-params.ts");

test("a JSON object is stored, blank removes the key, anything else stays the typed text", () => {
  assert.deepEqual(parseSamplingParamsText('{ "temperature": 0.7, "top_p": 0.8 }'), { temperature: 0.7, top_p: 0.8 });
  assert.deepEqual(parseSamplingParamsText("{}"), {});
  assert.equal(parseSamplingParamsText("  \n"), undefined);
  for (const text of ['{ "temperature": ', "[1, 2]", "0.7", "null", '"x"']) {
    assert.equal(parseSamplingParamsText(text), text);
  }
});

test("the field shows a stored object indented and a draft string as typed", () => {
  assert.equal(samplingParamsText(undefined), "");
  assert.equal(samplingParamsText({ top_k: 20 }), '{\n  "top_k": 20\n}');
  assert.equal(samplingParamsText("{ bad"), "{ bad");
});

test("typing keeps its own text; a change from outside replaces it", () => {
  const typed = '{"temperature":0.7}';
  assert.equal(syncSamplingParamsText(typed, parseSamplingParamsText(typed)), typed);
  assert.equal(syncSamplingParamsText("{ bad", "{ bad"), "{ bad");
  assert.equal(syncSamplingParamsText(typed, undefined), "", "Clear empties the field");
  assert.equal(syncSamplingParamsText(typed, { top_p: 0.9 }), '{\n  "top_p": 0.9\n}', "an undo shows the restored value");
});

test("pi's schema: an object, and for the per-level field an object per thinking level", () => {
  assert.equal(validSamplingParams("samplingParams", undefined), true);
  assert.equal(validSamplingParams("samplingParams", { temperature: 1, extra_body: { min_p: 0.05 } }), true);
  assert.equal(validSamplingParams("samplingParams", "{ bad"), false);
  assert.equal(validSamplingParams("samplingParamsByThinkingLevel", { off: { temperature: 0.7 }, high: { top_k: 20 } }), true);
  assert.equal(validSamplingParams("samplingParamsByThinkingLevel", { off: 0.7 }), false);
  assert.equal(validSamplingParams("samplingParamsByThinkingLevel", { high: [] }), false);
  assert.equal(validSamplingParams("samplingParamsByThinkingLevel", "[]"), false);
});

test("Save refuses the first model pi would refuse, naming the model and the field", () => {
  assert.throws(
    () => checkSamplingParams({ providers: { gateway: { models: [{ id: "ok", samplingParams: { top_p: 1 } }, { id: "qwen", samplingParams: "{ bad" }] } } }),
    (error) => error instanceof SamplingParamsError && error.model === "gateway/qwen" && error.field === "samplingParams",
  );
  assert.throws(
    () => checkSamplingParams({ providers: { gateway: { models: [{ id: "qwen", samplingParamsByThinkingLevel: { off: 1 } }] } } }),
    (error) => error instanceof SamplingParamsError && error.field === "samplingParamsByThinkingLevel",
  );
});

test("Save passes valid params, models without them and blank-id models the store drops", () => {
  assert.doesNotThrow(() => checkSamplingParams({
    providers: {
      gateway: {
        models: [
          { id: "a", samplingParams: { temperature: 0.6 }, samplingParamsByThinkingLevel: { off: { temperature: 0.7 } } },
          { id: "b" },
          { id: " ", samplingParams: "{ half-typed" },
        ],
      },
      "openai-codex": { modelOverrides: { "gpt-6-astra": { samplingParams: { top_p: 1 } } } },
    },
  }));
  assert.doesNotThrow(() => checkSamplingParams({}));
});

test("the APIs pi sends sampling params on", () => {
  assert.deepEqual([...SAMPLING_PARAMS_APIS].sort(), ["azure-openai-responses", "openai-completions", "openai-responses"]);
  assert.equal(samplingParamsApply("openai-responses"), true);
  assert.equal(samplingParamsApply("anthropic-messages"), false);
  assert.equal(samplingParamsApply("google-generative-ai"), false);
});
