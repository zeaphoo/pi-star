import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  LOCAL_PROVIDER_PRESETS,
  LOCAL_START_HINT_KINDS,
  buildLocalConnectRequest,
  buildManualLocalConnectRequest,
  localPresetForKind,
  localProviderIdFor,
  localStartHintPresets,
  manualLocalIdentity,
  parseLocalProbeResponse,
  probeSampleModels,
} = await jiti.import("./local-providers.ts");
const {
  analyzeBaseUrl,
  isLoopbackHost,
  normalizeBaseUrl,
  sanitizeSecretMessage,
} = await jiti.import("./provider-endpoint.ts");

function candidate(overrides = {}) {
  return {
    kind: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434",
    modelCount: 2,
    models: ["llama3", "qwen2.5"],
    ...overrides,
  };
}

test("local presets stay typed, include the required runtimes, and carry copy-only commands and docs", () => {
  const kinds = LOCAL_PROVIDER_PRESETS.map((preset) => preset.kind);
  for (const kind of ["ollama", "lm-studio", "llama-cpp", "vllm", "sglang", "localai", "openai-compatible"]) {
    assert.ok(kinds.includes(kind), kind);
  }
  assert.deepEqual(LOCAL_START_HINT_KINDS, ["ollama", "lm-studio", "llama-cpp"]);
  const hints = localStartHintPresets();
  assert.deepEqual(hints.map((preset) => preset.kind), ["ollama", "lm-studio", "llama-cpp"]);
  for (const preset of LOCAL_PROVIDER_PRESETS) {
    assert.match(preset.nameKey, /^models\.setup\.local\.preset/);
    assert.match(preset.docsUrl, /^https:\/\//);
    if (preset.kind !== "openai-compatible") assert.ok(preset.commands.length >= 1);
  }
  assert.equal(localPresetForKind("ollama").providerId, "ollama");
  assert.equal(localPresetForKind("unknown").kind, "openai-compatible");
});

test("probe responses parse candidates and per-item results defensively", () => {
  const response = parseLocalProbeResponse({
    candidates: [
      { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", modelCount: 3, models: ["llama3", "qwen2.5"] },
      { kind: "lm-studio", name: "LM Studio", baseUrl: "http://127.0.0.1:1234" },
      { kind: "", name: "Broken", baseUrl: "http://127.0.0.1:9" },
      "not an object",
    ],
    results: [
      { kind: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", reachable: true, error: null },
      { kind: "vllm", name: "vLLM", baseUrl: "http://127.0.0.1:8000", reachable: false, error: "unreachable" },
    ],
  });
  assert.equal(response.candidates.length, 2);
  assert.deepEqual(response.candidates[0], candidate({ modelCount: 3 }));
  assert.equal(response.candidates[1].modelCount, 0);
  assert.equal(response.results.length, 2);
  assert.equal(response.results[1].reachable, false);
  assert.equal(response.results[1].error, "unreachable");
  assert.deepEqual(parseLocalProbeResponse(null), { candidates: [], results: [] });
});

test("URL validation accepts http/https, flags remote and plain http, and rejects invalid input", () => {
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("[::1]"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("192.168.1.5"), false);

  const local = analyzeBaseUrl("http://127.0.0.1:11434/");
  assert.equal(local.ok, true);
  assert.equal(local.info.normalized, "http://127.0.0.1:11434");
  assert.equal(local.info.loopback, true);
  assert.equal(local.info.plainHttp, true);

  const ipv6 = analyzeBaseUrl("http://[::1]:11434/");
  assert.equal(ipv6.ok, true);
  assert.equal(ipv6.info.loopback, true);

  const remote = analyzeBaseUrl("https://192.168.1.5:8443/v1/");
  assert.equal(remote.ok, true);
  assert.equal(remote.info.normalized, "https://192.168.1.5:8443/v1");
  assert.equal(remote.info.loopback, false);
  assert.equal(remote.info.plainHttp, false);

  assert.equal(analyzeBaseUrl("   ").reason, "empty");
  assert.equal(analyzeBaseUrl("ftp://example.com").reason, "scheme");
  assert.equal(analyzeBaseUrl("not a url").reason, "invalid");
  assert.equal(analyzeBaseUrl("http://user:pass@example.com").ok, false);
  assert.equal(analyzeBaseUrl("http://example.com/?a=1").ok, false);
  assert.equal(normalizeBaseUrl("https://LOCALHOST:443/v1/"), "https://localhost/v1");
});

test("provider ids reuse the same Base URL, suffix conflicts, and fall back to the preset id", () => {
  const existing = [{ id: "ollama", baseUrl: "http://127.0.0.1:1234", api: "openai-completions" }];
  assert.equal(localProviderIdFor("ollama", "http://127.0.0.1:11434", []), "ollama");
  assert.equal(localProviderIdFor("ollama", "http://127.0.0.1:11434/", existing), "ollama-2");
  assert.equal(
    localProviderIdFor("ollama", "http://127.0.0.1:11434", [
      ...existing,
      { id: "ollama-2", baseUrl: "http://127.0.0.1:12345" },
    ]),
    "ollama-3",
  );
  assert.equal(
    localProviderIdFor("ollama", "http://127.0.0.1:1234/", existing),
    "ollama",
  );
  // Unrelated existing id at the same Base URL wins over the preset id.
  assert.equal(
    localProviderIdFor("ollama", "http://127.0.0.1:11434", [
      { id: "my-local", baseUrl: "http://127.0.0.1:11434" },
    ]),
    "my-local",
  );
});

test("one-click local request uses openai-completions, no key by default, and passes models", () => {
  const request = buildLocalConnectRequest({
    kind: "ollama",
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/",
    models: [{ id: "llama3", contextWindow: 8192 }, { id: "qwen2.5" }],
    existingProviders: [],
  });
  assert.deepEqual(request, {
    intent: "local",
    id: "ollama",
    name: "Ollama",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:11434",
    models: [{ id: "llama3", contextWindow: 8192 }, { id: "qwen2.5" }],
  });
  assert.equal("apiKey" in request, false);

  const withKey = buildLocalConnectRequest({
    kind: "openai-compatible",
    name: "Manual",
    baseUrl: "http://192.168.1.9:8000",
    apiKey: "  secret-key  ",
    models: probeSampleModels(candidate({ models: ["m1", "m2"] })),
    existingProviders: [{ id: "openai-compatible", baseUrl: "http://127.0.0.1:9999" }],
  });
  assert.equal(withKey.id, "openai-compatible-2");
  assert.equal(withKey.apiKey, "secret-key");
  assert.deepEqual(withKey.models, [{ id: "m1" }, { id: "m2" }]);
  assert.equal(buildLocalConnectRequest({ kind: "ollama", baseUrl: "ftp://x", existingProviders: [] }), null);
});

test("manual local identity derives a unique hostname name and keeps existing same-URL ids", () => {
  const fresh = manualLocalIdentity("http://192.168.1.20:8000/", [
    { id: "192-168-1-20", name: "192.168.1.20", baseUrl: "http://127.0.0.1:1" },
  ]);
  assert.equal(fresh.name, "192.168.1.20-2");
  assert.equal(fresh.id, "192-168-1-20-2");

  const existing = [{ id: "lan-box", name: "LAN Box", baseUrl: "http://192.168.1.20:8000/" }];
  assert.deepEqual(manualLocalIdentity("http://192.168.1.20:8000", existing), {
    id: "lan-box",
    name: "LAN Box",
  });

  const request = buildManualLocalConnectRequest({
    baseUrl: "http://192.168.1.20:8000/",
    apiKey: "",
    existingProviders: existing,
  });
  assert.equal(request.id, "lan-box");
  assert.equal(request.baseUrl, "http://192.168.1.20:8000");
  assert.equal(request.api, "openai-completions");
  assert.equal("apiKey" in request, false);
});

test("error text sanitizes literal credentials", () => {
  assert.equal(
    sanitizeSecretMessage("upstream rejected sk-secret-123", ["sk-secret-123"]),
    "upstream rejected ***",
  );
});
