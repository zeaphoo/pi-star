import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  buildModelOverview,
  isLocalProviderEntry,
  sortOverviewServices,
} = await jiti.import("./model-overview.ts");
const {
  compareProviderPriority,
  groupProviderCardsForRegion,
  buildProviderCatalogView,
} = await jiti.import("./provider-catalog.ts");

function enabledView(providers, overrides = {}) {
  return {
    allEnabled: false,
    patterns: ["x/y"],
    stalePatterns: [],
    enabledTotal: providers.reduce((sum, provider) => sum + provider.enabledCount, 0),
    availableTotal: providers.reduce((sum, provider) => sum + provider.models.length, 0),
    providers,
    scope: "global",
    settingsPath: "~/.pi/agent/settings.json",
    editable: true,
    ...overrides,
  };
}

function provider(id, name, enabledCount, total) {
  return {
    id,
    name,
    kind: "builtin",
    enabledCount,
    models: Array.from({ length: total }, (_, index) => ({
      id: `${id}-${index}`,
      name: `${name} ${index}`,
      ref: `${id}/${id}-${index}`,
      enabled: index < enabledCount,
    })),
  };
}

const baseInput = {
  oauthProviders: [
    { id: "openai", name: "OpenAI", loggedIn: true, supportsApiKey: true },
    { id: "anthropic", name: "Anthropic", loggedIn: false, supportsApiKey: true },
  ],
  apiKeyProviders: [
    { id: "deepseek", displayName: "DeepSeek", configured: true, modelCount: 3 },
    { id: "moonshotai-cn", displayName: "Moonshot CN", configured: true, unresolved: true, modelCount: 2 },
    { id: "groq", displayName: "Groq", configured: true, modelCount: 2 },
    { id: "mistral", displayName: "Mistral", configured: false, modelCount: 2 },
  ],
  providerNames: { relay: "Relay" },
  providers: {
    openai: { modelOverrides: { "gpt-5": { contextWindow: 1000 } } },
    ollama: { name: "Local Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: [{ id: "llama" }] },
    relay: { name: "Relay", baseUrl: "https://relay.example.com/v1", models: [{ id: "m1" }] },
  },
  enabledView: enabledView([
    provider("openai", "OpenAI", 2, 2),
    provider("deepseek", "DeepSeek", 3, 3),
    provider("moonshotai-cn", "Moonshot CN", 2, 2),
    provider("groq", "Groq", 0, 2),
    provider("ollama", "Local Ollama", 1, 1),
    provider("relay", "Relay", 1, 1),
  ]),
  defaultModel: { provider: "relay", modelId: "m1" },
  preference: "cn",
  locale: "zh-CN",
};

test("overview joins managed and models.json services once and marks access types/status/counts", () => {
  const view = buildModelOverview(baseInput);
  const byId = Object.fromEntries(view.services.map((service) => [service.id, service]));

  assert.equal(view.region, "cn");
  // an overrides-only models.json block belongs to its managed provider, never a second card
  assert.equal(view.services.filter((service) => service.id === "openai").length, 1);
  assert.equal(byId.openai.kind, "oauth");
  assert.equal(byId.openai.accessType, "subscription");
  assert.equal(byId.deepseek.accessType, "apiKey");
  assert.equal(byId.ollama.accessType, "local");
  assert.equal(byId.relay.accessType, "custom");
  assert.equal(byId["moonshotai-cn"].status, "unresolved");
  assert.equal(byId.groq.status, "disabled");
  assert.equal(byId.deepseek.status, "available");
  assert.equal(byId.deepseek.enabledCount, 3);
  assert.equal(byId.deepseek.totalCount, 3);
  assert.equal(byId.relay.isDefault, true);
  assert.equal(byId.relay.defaultModelId, "m1");
  assert.equal(byId.openai.isDefault, false);
  assert.equal(byId.mistral, undefined, "unconfigured API-key providers are not connected services");
  assert.equal(view.services.some((service) => service.id === "anthropic"), false);
});

test("overview sorting puts the default holder first, then region priority and localized name", () => {
  const view = buildModelOverview(baseInput);
  assert.equal(view.services[0].id, "relay");
  const rest = view.services.slice(1).map((service) => service.id);
  // cn: deepseek (recommended 1) and moonshotai-cn (recommended 2) come before OpenAI (common 1).
  assert.equal(rest.indexOf("deepseek") < rest.indexOf("openai"), true);
  assert.equal(rest.indexOf("moonshotai-cn") < rest.indexOf("openai"), true);
  assert.equal(rest.at(-1), "ollama", "unknown/local provider falls back to extended and sorts last by name");

  const withoutDefault = buildModelOverview({ ...baseInput, defaultModel: null });
  assert.equal(withoutDefault.services[0].id, "deepseek");
  const intl = buildModelOverview({ ...baseInput, defaultModel: null, preference: "intl", locale: "en" });
  assert.equal(intl.services[0].id, "openai");

  const sorted = sortOverviewServices(withoutDefault.services, "cn", "zh-CN");
  assert.equal(sorted[0].id, "deepseek");
  assert.equal(compareProviderPriority({ id: "deepseek", name: "DeepSeek" }, { id: "openai", name: "OpenAI" }, "cn", "en") < 0, true);
  assert.equal(compareProviderPriority({ id: "deepseek", name: "DeepSeek" }, { id: "openai", name: "OpenAI" }, "intl", "en") > 0, true);
});

test("a connected service with zero enabled models is disabled even before any catalog models exist", () => {
  const input = {
    ...baseInput,
    oauthProviders: [],
    apiKeyProviders: [{ id: "empty", displayName: "Empty", configured: true, modelCount: 0 }],
    providerNames: {},
    providers: {},
    enabledView: enabledView([provider("empty", "Empty", 0, 0)]),
    defaultModel: null,
  };
  const view = buildModelOverview(input);
  assert.equal(view.services.length, 1);
  assert.equal(view.services[0].status, "disabled");
});

test("local provider detection covers loopback URLs and known local ids", () => {
  assert.equal(isLocalProviderEntry("ollama", {}), true);
  assert.equal(isLocalProviderEntry("x", { baseUrl: "http://127.0.0.1:1234/v1" }), true);
  assert.equal(isLocalProviderEntry("x", { baseUrl: "http://localhost:8080/v1" }), true);
  assert.equal(isLocalProviderEntry("x", { baseUrl: "http://[::1]:8000/v1" }), true);
  assert.equal(isLocalProviderEntry("x", { baseUrl: "https://api.example.com/v1" }), false);
  assert.equal(isLocalProviderEntry("x", { baseUrl: "not a url" }), false);
});

test("provider grouping and priority helpers are reused by overview and catalog", () => {
  const source = {
    oauthProviders: [{ id: "openai", name: "OpenAI", loggedIn: false }],
    apiKeyProviders: [
      { id: "deepseek", displayName: "DeepSeek", configured: false, modelCount: 1 },
      { id: "cerebras", displayName: "Cerebras", configured: false, modelCount: 1 },
      { id: "mystery", displayName: "Mystery", configured: false, modelCount: 1 },
    ],
  };
  const view = buildProviderCatalogView(source, { preference: "cn", locale: "zh-CN" });
  const cards = [...view.recommended, ...view.more];
  const groups = groupProviderCardsForRegion(cards, "cn", "zh-CN");
  assert.deepEqual(groups.map((group) => group.key), ["current-recommended", "current-common", "other-region", "extended"]);
  assert.equal(groups[0].cards[0].id, "deepseek");
  assert.equal(groups.at(-1).cards[0].id, "mystery");
});
