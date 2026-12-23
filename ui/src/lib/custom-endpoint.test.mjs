import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  CUSTOM_API_OPTIONS,
  buildCustomConnectRequest,
  createManualModelDraft,
  findReusableCustomProvider,
  mergeConnectModels,
  sanitizeEndpointErrorMessage,
  validateCustomEndpoint,
} = await jiti.import("./custom-endpoint.ts");

const existing = [
  {
    id: "my-api",
    name: "My API",
    baseUrl: "https://api.example.com/v1/",
    api: "openai-completions",
  },
];

function input(overrides = {}) {
  return {
    name: "",
    api: "openai-completions",
    baseUrl: "https://api.example.com/v1",
    apiKey: "",
    headers: {},
    deepseekCompat: false,
    sendSessionAffinityHeaders: false,
    contextWindowOverride: "",
    samplingParamsText: "",
    manualModels: [],
    ...overrides,
  };
}

test("custom API formats match the four formats of the advanced editor", () => {
  assert.deepEqual([...CUSTOM_API_OPTIONS], [
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
  ]);
});

test("base field validation reports URL, API format and name conflicts in place", () => {
  const missing = validateCustomEndpoint(input({ baseUrl: "  ", api: "openai-completions" }), existing);
  assert.equal(missing.fieldErrors.baseUrl, "baseUrlRequired");

  const invalid = validateCustomEndpoint(input({ baseUrl: "ftp://example.com" }), existing);
  assert.equal(invalid.fieldErrors.baseUrl, "baseUrlInvalid");

  const noApi = validateCustomEndpoint(input({ api: "" }), existing);
  assert.equal(noApi.fieldErrors.api, "apiRequired");
  const badApi = validateCustomEndpoint(input({ api: "unknown" }), existing);
  assert.equal(badApi.fieldErrors.api, "apiInvalid");

  const conflict = validateCustomEndpoint(input({ name: "My API", baseUrl: "https://other.example/v1" }), existing);
  assert.equal(conflict.fieldErrors.name, "nameConflict");

  const sameEndpoint = validateCustomEndpoint(input({ name: "My API", baseUrl: "https://api.example.com/v1/" }), existing);
  assert.equal(sameEndpoint.fieldErrors.name, undefined);
  assert.equal(sameEndpoint.reuseProvider?.id, "my-api");
});

test("default name comes from the URL hostname and stays unique", () => {
  const validation = validateCustomEndpoint(input({
    baseUrl: "https://api.example.com/v1",
  }), [
    { id: "something", name: "api.example.com", baseUrl: "https://elsewhere.example" },
  ]);
  assert.equal(validation.defaultName, "api.example.com-2");

  const fresh = validateCustomEndpoint(input({ baseUrl: "http://model-box.local:8000/v1" }), []);
  assert.equal(fresh.defaultName, "model-box.local");
});

test("same Base URL and API format reuse merges instead of creating a duplicate", () => {
  assert.equal(
    findReusableCustomProvider(existing, "https://api.example.com/v1/", "openai-completions")?.id,
    "my-api",
  );
  assert.equal(
    findReusableCustomProvider(existing, "https://api.example.com/v1", "anthropic-messages"),
    undefined,
  );

  const built = buildCustomConnectRequest({
    input: input({
      name: "My API",
      baseUrl: "https://api.example.com/v1/",
      apiKey: "sk-test",
      deepseekCompat: true,
      headers: { "X-Trace": "1", "": "ignored" },
      contextWindowOverride: "64000",
      samplingParamsText: '{ "temperature": 0.2 }',
      manualModels: [
        { ...createManualModelDraft(), id: "manual-1", name: "Manual", contextWindow: "8192", reasoning: true, image: true },
        { ...createManualModelDraft(), id: "model-a", name: "Manual Override" },
      ],
    }),
    existingProviders: existing,
    discoveredModels: [
      { id: "model-a", name: "Discovered A", contextWindow: 4096, input: ["text"] },
      { id: "model-b" },
    ],
  });
  assert.equal(built.ok, true);
  assert.equal(built.request.intent, "custom");
  assert.equal(built.request.id, "my-api");
  assert.equal(built.request.name, "My API");
  assert.equal(built.request.api, "openai-completions");
  assert.equal(built.request.baseUrl, "https://api.example.com/v1");
  assert.equal(built.request.apiKey, "sk-test");
  assert.deepEqual(built.request.headers, { "X-Trace": "1" });
  assert.deepEqual(built.request.compat, {
    thinkingFormat: "deepseek",
    requiresReasoningContentOnAssistantMessages: true,
  });
  assert.equal(built.request.models.length, 3);
  const modelA = built.request.models.find((model) => model.id === "model-a");
  assert.equal(modelA.name, "Manual Override");
  assert.equal(modelA.contextWindow, 4096);
  assert.deepEqual(modelA.samplingParams, { temperature: 0.2 });
  const manual = built.request.models.find((model) => model.id === "manual-1");
  assert.equal(manual.name, "Manual");
  assert.equal(manual.contextWindow, 8192);
  assert.equal(manual.reasoning, true);
  assert.deepEqual(manual.input, ["text", "image"]);
  assert.deepEqual(built.request.modelOverrides, {
    "model-a": { contextWindow: 64000 },
    "model-b": { contextWindow: 64000 },
    "manual-1": { contextWindow: 64000 },
  });
});

test("session affinity compatibility is written only when checked and merges with DeepSeek compatibility", () => {
  const affinityOnly = buildCustomConnectRequest({
    input: input({ sendSessionAffinityHeaders: true }),
    discoveredModels: [{ id: "m1" }],
  });
  assert.equal(affinityOnly.ok, true);
  assert.deepEqual(affinityOnly.request.compat, { sendSessionAffinityHeaders: true });

  const both = buildCustomConnectRequest({
    input: input({ deepseekCompat: true, sendSessionAffinityHeaders: true }),
    discoveredModels: [{ id: "m1" }],
  });
  assert.equal(both.ok, true);
  assert.deepEqual(both.request.compat, {
    thinkingFormat: "deepseek",
    requiresReasoningContentOnAssistantMessages: true,
    sendSessionAffinityHeaders: true,
  });
});

test("blank name gets a unique id and empty API key/headers stay out of the request", () => {
  const built = buildCustomConnectRequest({
    input: input({
      baseUrl: "https://new.example.com/v1/",
      apiKey: "   ",
    }),
    existingProviders: [{ id: "new-example-com", baseUrl: "https://old.example.com" }],
    discoveredModels: [{ id: "m1" }],
  });
  assert.equal(built.ok, true);
  assert.equal(built.request.id, "new-example-com-2");
  assert.equal(built.request.name, "new.example.com");
  assert.equal("apiKey" in built.request, false);
  assert.equal("headers" in built.request, false);
  assert.equal("compat" in built.request, false);
  assert.equal("modelOverrides" in built.request, false);
});

test("advanced field and manual model errors are structured and refuse the request", () => {
  const validation = validateCustomEndpoint(input({
    baseUrl: "https://api.example.com/v1",
    contextWindowOverride: "0",
    samplingParamsText: "[1,2]",
    manualModels: [
      { ...createManualModelDraft(), name: "No id" },
      { ...createManualModelDraft(), id: "dup" },
      { ...createManualModelDraft(), id: "dup" },
      { ...createManualModelDraft(), id: "bad-number", maxTokens: "-3" },
    ],
  }), existing);
  assert.equal(validation.fieldErrors.contextWindow, "contextWindowInvalid");
  assert.equal(validation.fieldErrors.samplingParams, "samplingParamsInvalid");
  assert.equal(validation.fieldErrors.models, "modelIdRequired");

  const duplicate = validateCustomEndpoint(input({
    manualModels: [
      { ...createManualModelDraft(), id: "dup" },
      { ...createManualModelDraft(), id: "dup" },
    ],
  }), existing);
  assert.equal(duplicate.fieldErrors.models, "modelDuplicate");

  const badNumber = validateCustomEndpoint(input({
    manualModels: [{ ...createManualModelDraft(), id: "bad-number", maxTokens: "-3" }],
  }), existing);
  assert.equal(badNumber.fieldErrors.models, "modelNumberInvalid");

  const refused = buildCustomConnectRequest({
    input: input({ baseUrl: "not a url" }),
    existingProviders: existing,
  });
  assert.equal(refused.ok, false);
});

test("mergeConnectModels keeps discovered fields and lets manual fields enrich matching ids", () => {
  const merged = mergeConnectModels(
    [{ id: "a", name: "A", contextWindow: 4096 }],
    [{ id: "a", contextWindow: 8192 }, { id: "b" }],
  );
  assert.deepEqual(merged, [
    { id: "a", name: "A", contextWindow: 8192 },
    { id: "b" },
  ]);
  assert.equal(
    sanitizeEndpointErrorMessage("failed with sk-123456", "sk-123456"),
    "failed with ***",
  );
});
