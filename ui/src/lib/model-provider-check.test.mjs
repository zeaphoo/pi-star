import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { ProviderEntryError, checkProviderEntries, hasModelOverrides, isOverridesOnly } = await createJiti(import.meta.url).import("./model-provider-check.ts");

const CASES = [
  ["Add provider's untouched stub", { "new-provider": { api: "openai-completions" } }, ["new-provider", "empty"]],
  ["an entry with nothing in it", { relay: {} }, ["relay", "empty"]],
  ["an empty models list", { relay: { api: "openai-completions", models: [] } }, ["relay", "empty"]],
  ["an empty modelOverrides", { "openai-codex": { modelOverrides: {} } }, ["openai-codex", "empty"]],
  ["oauth without a Base URL", { relay: { oauth: "radius", models: [] } }, ["relay", "baseUrl"]],
  ["a context-window override Settings writes", { "openai-codex": { modelOverrides: { "gpt-6-astra": { contextWindow: 500000 } } } }, null],
  ["an image model override alone", { openrouter: { imageModelOverrides: { "any/image": { name: "Image" } } } }, null],
  ["a decision model override alone", { typesafe: { classifierModelOverrides: { "any-decision": { name: "Decision" } } } }, null],
  ["empty override maps", { openrouter: { imageModelOverrides: {}, classifierModelOverrides: {} } }, ["openrouter", "empty"]],
  ["declared decision and image models", { relay: { baseUrl: "http://127.0.0.1:1/v1", apiKey: "TEST", models: [
    { id: "d", type: "classifier" },
    { id: "i", type: "image" },
  ] } }, null],
  ["an API key alone", { relay: { apiKey: "TEST_ONLY_KEY" } }, null],
  ["empty headers", { relay: { headers: {} } }, null],
  ["authHeader false", { relay: { authHeader: false } }, null],
  ["a complete custom provider", { relay: { baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "TEST", models: [{ id: "a" }] } }, null],
];

function refusal(providers) {
  try {
    checkProviderEntries({ providers });
    return null;
  } catch (error) {
    assert.ok(error instanceof ProviderEntryError, String(error));
    return [error.provider, error.problem];
  }
}

test("refuses exactly the entries pi fails to load on their own, naming the provider", () => {
  for (const [name, providers, expected] of CASES) {
    assert.deepEqual(refusal(providers), expected, name);
  }
});

test("models the store drops for a blank id do not count", () => {
  assert.deepEqual(refusal({ "new-provider": { api: "openai-completions", models: [{ id: " " }] } }), ["new-provider", "empty"]);
});

test("all override maps count and an overrides-only entry belongs to its managed provider", () => {
  assert.equal(hasModelOverrides({ imageModelOverrides: { a: {} } }), true);
  assert.equal(hasModelOverrides({ classifierModelOverrides: { a: {} } }), true);
  assert.equal(hasModelOverrides({ imageModelOverrides: {} }), false);
  assert.equal(isOverridesOnly({ imageModelOverrides: { a: {} } }), true);
  assert.equal(isOverridesOnly({ classifierModelOverrides: { a: {} } }), true);
  assert.equal(isOverridesOnly({ baseUrl: "http://x", imageModelOverrides: { a: {} } }), false);
});
