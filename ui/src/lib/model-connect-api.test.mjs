import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  EndpointRequestError,
  connectEndpointProvider,
  discoverEndpointModels,
  isEndpointAbort,
  probeLocalProviders,
} = await jiti.import("./model-connect-api.ts");

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => data };
}

test("probe calls the fixed loopback route with no target parameters", async () => {
  const calls = [];
  const response = await probeLocalProviders({
    fetch: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      return jsonResponse({
        candidates: [{ kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", modelCount: 1, models: ["llama3"] }],
        results: [],
      });
    },
  });
  assert.deepEqual(calls, [{ url: "/api/local-providers/probe", method: "POST", body: "{}" }]);
  assert.equal(response.candidates[0].kind, "ollama");
});

test("discover sends providerName and provider fields and parses the listing", async () => {
  let seen;
  const models = await discoverEndpointModels({
    providerName: "Custom",
    baseUrl: "https://api.example.com/v1",
    api: "openai-completions",
    apiKey: "sk-abc",
    fetch: async (url, init) => {
      seen = { url, method: init.method, body: JSON.parse(init.body) };
      return jsonResponse({
        listing: { data: [{ id: "model-a", context_length: 8192 }] },
        endpoint: "https://api.example.com/v1/models",
      });
    },
  });
  assert.equal(seen.url, "/api/models-config/discover");
  assert.equal(seen.method, "POST");
  assert.deepEqual(seen.body, {
    providerName: "Custom",
    provider: {
      baseUrl: "https://api.example.com/v1",
      api: "openai-completions",
      apiKey: "sk-abc",
    },
  });
  assert.deepEqual(models, [{ id: "model-a", contextWindow: 8192 }]);
});

test("discovery distinguishes no-models from upstream failures and sanitizes details", async () => {
  await assert.rejects(
    discoverEndpointModels({
      providerName: "Custom",
      baseUrl: "http://127.0.0.1:11434",
      api: "openai-completions",
      fetch: async () => jsonResponse({ error: "No models found in the upstream response" }, { ok: false, status: 502 }),
    }),
    (error) => error instanceof EndpointRequestError && error.kind === "no-models",
  );

  await assert.rejects(
    discoverEndpointModels({
      providerName: "Custom",
      baseUrl: "http://127.0.0.1:11434",
      api: "openai-completions",
      apiKey: "sk-secret",
      fetch: async () => jsonResponse({ error: "upstream rejected sk-secret" }, { ok: false, status: 502 }),
    }),
    (error) => error instanceof EndpointRequestError
      && error.kind === "http"
      && error.message === "upstream rejected ***",
  );
});

test("connect posts the single-provider request and returns the created/merged result", async () => {
  let seen;
  const request = {
    intent: "local",
    id: "ollama",
    name: "Ollama",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:11434",
    models: [{ id: "llama3" }],
  };
  const result = await connectEndpointProvider(request, {
    fetch: async (url, init) => {
      seen = { url, method: init.method, body: JSON.parse(init.body) };
      return jsonResponse({
        providerId: "ollama",
        status: "created",
        created: true,
        provider: { name: "Ollama", api: "openai-completions" },
      });
    },
  });
  assert.equal(seen.url, "/api/models-config/connect");
  assert.equal(seen.method, "POST");
  assert.deepEqual(seen.body, request);
  assert.equal(result.providerId, "ollama");
  assert.equal(result.status, "created");
  assert.equal(result.provider.name, "Ollama");
});

test("connect errors never echo the API key", async () => {
  await assert.rejects(
    connectEndpointProvider({
      intent: "custom",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: "sk-very-secret",
    }, {
      fetch: async () => jsonResponse({ error: "bad key sk-very-secret" }, { ok: false, status: 400 }),
    }),
    (error) => error instanceof EndpointRequestError
      && error.kind === "http"
      && error.message === "bad key ***",
  );
});

test("external abort and timeout cancel pending endpoint requests", async () => {
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    discoverEndpointModels({
      providerName: "Custom",
      baseUrl: "http://127.0.0.1:11434",
      api: "openai-completions",
      signal: preAborted.signal,
      fetch: async () => jsonResponse({ listing: { data: [] } }),
    }),
    (error) => isEndpointAbort(error),
  );

  await assert.rejects(
    probeLocalProviders({
      timeoutMs: 5,
      fetch: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    }),
    (error) => error instanceof EndpointRequestError && error.kind === "timeout",
  );
});
