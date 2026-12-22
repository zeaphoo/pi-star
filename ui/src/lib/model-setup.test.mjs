import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  createModelSetupState,
  modelSetupSummaryActions,
  reduceModelSetupState,
  retryModelSetupDiscovery,
  runModelSetup,
  selectDefaultModelCandidate,
} = await jiti.import("./model-setup.ts");

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => data,
  };
}

function modelList(providerId, entries) {
  return entries.map((entry) => ({
    id: entry.id,
    name: entry.name ?? entry.id,
    ref: `${providerId}/${entry.id}`,
    enabled: entry.enabled === true,
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {}),
  }));
}

function createServer({
  providerId = "deepseek",
  providerName = "DeepSeek",
  models = [
    { id: "deepseek-v3", enabled: false },
    { id: "deepseek-reasoner", enabled: false },
    { id: "deepseek-chat", enabled: false },
  ],
  allEnabled = false,
  editable = true,
  defaultModel = null,
  otherProviders = [],
  refresh = "ok",
} = {}) {
  const calls = [];
  const state = {
    refresh,
    enabledView: {
      allEnabled,
      patterns: allEnabled ? null : ["openai/gpt-5"],
      stalePatterns: [],
      enabledTotal: models.filter((model) => model.enabled).length,
      availableTotal: models.length,
      providers: [
        ...otherProviders,
        {
          id: providerId,
          name: providerName,
          kind: "builtin",
          enabledCount: models.filter((model) => model.enabled).length,
          models: modelList(providerId, models),
        },
      ],
      scope: "global",
      settingsPath: "~/.pi/agent/settings.json",
      editable,
    },
    modelsData: {
      defaultModel,
      modelList: [],
    },
  };

  const fetch = async (url, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });

    if (url === "/api/models/refresh" && method === "POST") {
      if (state.refresh === "timeout") return new Promise(() => {});
      if (state.refresh === "http-error") return jsonResponse({ error: "upstream nope" }, { ok: false, status: 502 });
      if (state.refresh === "runtime") return jsonResponse({ completed: false, changed: false, reason: "runtime" });
      if (state.refresh === "offline") return jsonResponse({ completed: false, changed: false, reason: "offline" });
      return jsonResponse({ completed: true, changed: true, source: "provider", models: models.length });
    }
    if (url.startsWith("/api/models/enabled") && method === "GET") {
      return jsonResponse(state.enabledView);
    }
    if (url === "/api/models/enabled" && method === "PUT") {
      if (body?.op === "provider") {
        const provider = state.enabledView.providers.find((entry) => entry.id === body.provider);
        if (provider) {
          provider.enabledCount = provider.models.length;
          for (const model of provider.models) model.enabled = true;
          state.enabledView.enabledTotal = state.enabledView.providers
            .reduce((total, entry) => total + entry.enabledCount, 0);
        }
      }
      return jsonResponse(state.enabledView);
    }
    if (url.startsWith("/api/models") && method === "GET"
      && (url === "/api/models" || url.startsWith("/api/models?"))) {
      return jsonResponse(state.modelsData);
    }
    if (url === "/api/models/default" && method === "PUT") {
      state.modelsData.defaultModel = { provider: body.provider, modelId: body.modelId };
      return jsonResponse({ ok: true });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  return { state, calls, fetch };
}

function callsOf(calls, method, pathPrefix) {
  return calls.filter((call) => call.method === method
    && (call.url === pathPrefix || call.url.startsWith(`${pathPrefix}?`)));
}

test("connect-and-use enables a hidden provider, picks a catalog-recommended default, and reports the summary", async () => {
  const server = createServer();

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  assert.deepEqual(callsOf(server.calls, "POST", "/api/models/refresh").map((call) => call.body), [
    { provider: "deepseek" },
  ]);
  assert.deepEqual(callsOf(server.calls, "PUT", "/api/models/enabled").map((call) => call.body), [
    { op: "provider", provider: "deepseek", enabled: true },
  ]);
  assert.deepEqual(callsOf(server.calls, "PUT", "/api/models/default").map((call) => call.body), [
    { provider: "deepseek", modelId: "deepseek-chat" },
  ]);

  assert.equal(summary.providerId, "deepseek");
  assert.equal(summary.providerName, "DeepSeek");
  assert.equal(summary.discoveredCount, 3);
  assert.equal(summary.enabledCount, 3);
  assert.equal(summary.enabledScopeAdjusted, true);
  assert.equal(summary.discoveryWarning, null);
  assert.equal(summary.canRetryDiscovery, false);
  assert.equal(summary.hasAvailableModels, true);
  // Catalog order (deepseek-chat before deepseek-reasoner) wins over list order.
  assert.deepEqual(summary.defaultModel, {
    provider: "deepseek",
    modelId: "deepseek-chat",
    autoSet: true,
  });

  const actions = modelSetupSummaryActions(summary);
  assert.equal(actions.startUsing.available, true);
  assert.equal(actions.startUsing.labelKey, "models.setup.startUsing");
  assert.equal(actions.startUsing.closeSettings, true);
  assert.equal(actions.startUsing.refreshModels, true);
  assert.equal(actions.viewModels.available, true);
  assert.equal(actions.viewModels.labelKey, "models.setup.viewModels");
  assert.equal(actions.viewModels.providerId, "deepseek");
  assert.deepEqual(actions.viewModels.destination, { type: "provider-detail", providerId: "deepseek" });
  assert.equal(actions.retryDiscovery.available, false);
  assert.equal(actions.addModelsManually.available, false);
  assert.equal(actions.changeDefault.available, true);
});

test("does not write enabled scope when the provider still has enabled models", async () => {
  const server = createServer({
    allEnabled: true,
    models: [
      { id: "deepseek-v3", enabled: true },
      { id: "deepseek-chat", enabled: true },
    ],
    defaultModel: { provider: "openai", modelId: "gpt-5" },
  });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  assert.equal(callsOf(server.calls, "PUT", "/api/models/enabled").length, 0);
  assert.equal(callsOf(server.calls, "PUT", "/api/models/default").length, 0);
  assert.equal(summary.enabledScopeAdjusted, false);
  assert.equal(summary.enabledCount, 2);
  assert.deepEqual(summary.defaultModel, {
    provider: "openai",
    modelId: "gpt-5",
    autoSet: false,
  });
});

test("a partially enabled provider is not touched by scope correction", async () => {
  const server = createServer({
    allEnabled: false,
    models: [
      { id: "deepseek-v3", enabled: true },
      { id: "deepseek-chat", enabled: false },
    ],
    defaultModel: { provider: "openai", modelId: "gpt-5" },
  });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  assert.equal(callsOf(server.calls, "PUT", "/api/models/enabled").length, 0);
  assert.equal(summary.enabledScopeAdjusted, false);
  assert.equal(summary.enabledCount, 1);
});

test("scope correction opens only the new provider and leaves others unchanged", async () => {
  const otherProvider = {
    id: "openai",
    name: "OpenAI",
    kind: "builtin",
    enabledCount: 1,
    models: modelList("openai", [{ id: "gpt-5", enabled: true }]),
  };
  const server = createServer({ otherProviders: [otherProvider] });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  const enabledWrites = callsOf(server.calls, "PUT", "/api/models/enabled");
  assert.equal(enabledWrites.length, 1);
  assert.deepEqual(enabledWrites[0].body, {
    op: "provider",
    provider: "deepseek",
    enabled: true,
  });
  assert.equal("refs" in enabledWrites[0].body, false);
  assert.equal(server.state.enabledView.providers.find((p) => p.id === "openai").enabledCount, 1);
  assert.equal(summary.enabledScopeAdjusted, true);
  assert.equal(summary.enabledCount, 3);
});

test("discovery timeout is a retryable warning, not a failed connection; retry completes it", async () => {
  const server = createServer({
    allEnabled: true,
    models: [{ id: "deepseek-chat", enabled: true }],
    refresh: "timeout",
  });
  const options = {
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
    discoveryTimeoutMs: 10,
    recommendedModels: ["deepseek-chat"],
  };

  const first = await runModelSetup(options);
  assert.equal(first.providerId, "deepseek");
  assert.equal(first.discoveryWarning?.kind, "discovery");
  assert.equal(first.discoveryWarning?.retryable, true);
  assert.equal(first.discoveryWarning?.reason, "timeout");
  assert.equal(first.canRetryDiscovery, true);
  assert.equal(first.enabledCount, 1);
  assert.deepEqual(first.defaultModel, {
    provider: "deepseek",
    modelId: "deepseek-chat",
    autoSet: true,
  });
  const actions = modelSetupSummaryActions(first);
  assert.equal(actions.retryDiscovery.available, true);
  assert.equal(actions.addModelsManually.available, true);
  assert.equal(actions.startUsing.available, true);
  assert.equal(actions.viewModels.available, true);

  server.state.refresh = "ok";
  const second = await retryModelSetupDiscovery(options);
  assert.equal(callsOf(server.calls, "POST", "/api/models/refresh").length, 2);
  assert.equal(second.discoveryWarning, null);
  assert.equal(second.canRetryDiscovery, false);
  assert.deepEqual(second.defaultModel, {
    provider: "deepseek",
    modelId: "deepseek-chat",
    autoSet: false,
  });
  // Retry is idempotent: the default already exists, so it is not set again.
  assert.equal(callsOf(server.calls, "PUT", "/api/models/default").length, 1);
});

test("completed refresh failure statuses become retryable discovery warnings", async () => {
  for (const [refresh, reason] of [
    ["runtime", "runtime"],
    ["offline", "offline"],
    ["http-error", "http"],
  ]) {
    const server = createServer({
      allEnabled: true,
      models: [{ id: "deepseek-chat", enabled: true }],
      defaultModel: { provider: "openai", modelId: "gpt-5" },
      refresh,
    });
    const summary = await runModelSetup({
      providerId: "deepseek",
      providerName: "DeepSeek",
      fetch: server.fetch,
    });
    assert.equal(summary.discoveryWarning?.reason, reason, refresh);
    assert.equal(summary.discoveryWarning?.retryable, true, refresh);
    assert.equal(summary.defaultModel?.autoSet, false, refresh);
  }
});

test("an existing default model is never replaced", async () => {
  const server = createServer({
    defaultModel: { provider: "openai", modelId: "gpt-5" },
  });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  assert.equal(callsOf(server.calls, "PUT", "/api/models/default").length, 0);
  assert.deepEqual(summary.defaultModel, {
    provider: "openai",
    modelId: "gpt-5",
    autoSet: false,
  });
  assert.equal(summary.enabledScopeAdjusted, true);
});

test("without a default model, falls back to the first enabled model when no recommendation is available", async () => {
  const server = createServer({
    allEnabled: false,
    models: [
      { id: "deepseek-v3", enabled: true },
      { id: "deepseek-chat", enabled: false },
      { id: "deepseek-reasoner", enabled: false },
    ],
  });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });

  assert.deepEqual(callsOf(server.calls, "PUT", "/api/models/default").map((call) => call.body), [
    { provider: "deepseek", modelId: "deepseek-v3" },
  ]);
  assert.deepEqual(summary.defaultModel, {
    provider: "deepseek",
    modelId: "deepseek-v3",
    autoSet: true,
  });
});

test("without a default model, a recommended model in list order wins over non-recommended earlier models", async () => {
  const server = createServer({
    allEnabled: false,
    models: [
      { id: "deepseek-v3", enabled: true },
      { id: "deepseek-reasoner", enabled: true },
      { id: "deepseek-chat", enabled: true },
    ],
  });

  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });
  assert.equal(summary.defaultModel?.modelId, "deepseek-chat");

  const candidate = selectDefaultModelCandidate({
    providerId: "deepseek",
    view: server.state.enabledView,
  });
  assert.equal(candidate?.id, "deepseek-chat");
});

test("no default is written when the provider has no enabled model", async () => {
  const server = createServer({
    allEnabled: true,
    models: [],
  });
  const summary = await runModelSetup({
    providerId: "deepseek",
    providerName: "DeepSeek",
    fetch: server.fetch,
  });
  assert.equal(callsOf(server.calls, "PUT", "/api/models/enabled").length, 0);
  assert.equal(callsOf(server.calls, "PUT", "/api/models/default").length, 0);
  assert.equal(summary.defaultModel, null);
  assert.equal(summary.discoveredCount, 0);
  assert.equal(summary.enabledCount, 0);
  assert.equal(summary.hasAvailableModels, false);
  assert.equal(modelSetupSummaryActions(summary).addModelsManually.available, true);
});

test("summary state transitions cover the two done actions and retry", () => {
  const summary = {
    providerId: "deepseek",
    providerName: "DeepSeek",
    discoveredCount: 2,
    enabledCount: 2,
    defaultModel: { provider: "deepseek", modelId: "deepseek-chat", autoSet: true },
    discoveryWarning: null,
    enabledScopeAdjusted: true,
    canRetryDiscovery: false,
    hasAvailableModels: true,
  };

  let state = createModelSetupState();
  assert.equal(state.status, "idle");
  state = reduceModelSetupState(state, {
    type: "begin",
    providerId: "deepseek",
    providerName: "DeepSeek",
  });
  assert.equal(state.status, "connecting");

  // An action before done is ignored.
  assert.deepEqual(
    reduceModelSetupState(state, { type: "action", action: "start-using" }),
    state,
  );

  state = reduceModelSetupState(state, { type: "done", summary });
  assert.equal(state.status, "done");
  assert.equal(state.summary?.providerId, "deepseek");
  assert.equal(state.canRetryDiscovery, false);

  const starting = reduceModelSetupState(state, { type: "action", action: "start-using" });
  assert.equal(starting.status, "starting");
  assert.deepEqual(starting.actionEffect, {
    type: "close-settings",
    refreshModels: true,
    providerId: "deepseek",
  });

  const viewing = reduceModelSetupState(state, { type: "action", action: "view-models" });
  assert.equal(viewing.status, "viewing");
  assert.deepEqual(viewing.actionEffect, {
    type: "open-provider-detail",
    providerId: "deepseek",
  });

  const retryState = reduceModelSetupState(state, { type: "retry-discovery" });
  assert.equal(retryState.status, "connecting");
  assert.equal(retryState.summary, null);
  assert.equal(retryState.providerId, "deepseek");

  const failed = reduceModelSetupState(retryState, { type: "fail", message: "HTTP 502" });
  assert.equal(failed.status, "error");
  assert.equal(failed.error, "HTTP 502");

  const reset = reduceModelSetupState(failed, { type: "reset" });
  assert.deepEqual(reset, createModelSetupState());
});
