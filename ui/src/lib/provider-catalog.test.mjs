import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  PROVIDER_CATALOG,
  PROVIDER_REGION_STORAGE_KEY,
  buildProviderCatalogView,
  getProviderCatalogEntry,
  hasProviderCatalogEntry,
  loadProviderRegionPreference,
  matchesCustomProviderSearch,
  matchesLocalProviderSearch,
  parseProviderRegionPreference,
  providerOrder,
  providerRecommendedModels,
  providerTagline,
  providerTier,
  resolveProviderRegion,
  saveProviderRegionPreference,
  sortProvidersForRegion,
} = await jiti.import("./provider-catalog.ts");
const { enLocale } = await jiti.import("./i18n/messages/en.ts");

const CN_RECOMMENDED = [
  "deepseek",
  "moonshotai-cn",
  "kimi-coding",
  "zai-coding-cn",
  "qwen-token-plan-cn",
  "minimax-cn",
  "xiaomi-token-plan-cn",
  "opencode-go",
];

const INTL_RECOMMENDED = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "xai",
  "groq",
  "mistral",
  "opencode-go",
];

const ALL_IDS = [
  ...CN_RECOMMENDED,
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "xai",
  "groq",
  "mistral",
  "github-copilot",
  "cerebras",
  "openai-codex",
  "moonshotai",
  "minimax",
  "qwen-token-plan",
  "zai",
  "xiaomi",
  "opencode",
  "vercel-ai-gateway",
  "together",
  "fireworks",
  "huggingface",
  "mystery-agent",
];

function providerSource() {
  return {
    oauthProviders: [
      { id: "openai", name: "OpenAI (ChatGPT subscription)", loggedIn: false, supportsApiKey: true },
      { id: "anthropic", name: "Anthropic (Claude Pro/Max)", loggedIn: false, supportsApiKey: true },
      { id: "github-copilot", name: "GitHub Copilot", loggedIn: false, supportsApiKey: true },
      { id: "openai-codex", name: "ChatGPT Plus/Pro (legacy)", loggedIn: false, supportsApiKey: false },
    ],
    apiKeyProviders: ALL_IDS
      .filter((id) => !["openai", "anthropic", "github-copilot", "openai-codex"].includes(id))
      .map((id) => ({
        id,
        displayName: id === "mystery-agent" ? "Mystery Agent" : id,
        configured: false,
        modelCount: 1,
        supportsOAuth: false,
      })),
    providerNames: { "mystery-agent": "Mystery Agent" },
  };
}

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

test("catalog metadata marks known providers per region and falls back for unknown ids", () => {
  const deepseek = getProviderCatalogEntry("deepseek");
  assert.equal(deepseek.tiers.cn.tier, "recommended");
  assert.equal(deepseek.tiers.cn.order, 1);
  assert.equal(deepseek.tiers.intl.tier, "common");
  assert.deepEqual(deepseek.regions, ["cn"]);
  assert.equal(hasProviderCatalogEntry("deepseek"), true);
  assert.match(providerTagline("deepseek"), /^models\.providerTagline\./);
  assert.equal(providerTagline("deepseek") in enLocale.messages, true);
  assert.equal(deepseek.keyUrl.startsWith("https://"), true);
  assert.equal(deepseek.docsUrl.startsWith("https://"), true);
  assert.deepEqual(providerRecommendedModels("deepseek"), ["deepseek-chat", "deepseek-reasoner"]);
  assert.equal(providerTier("deepseek", "cn"), "recommended");
  assert.equal(providerOrder("deepseek", "cn"), 1);

  assert.equal(hasProviderCatalogEntry("mystery-agent"), false);
  assert.equal(providerTier("mystery-agent", "cn"), "extended");
  assert.equal(providerTier("mystery-agent", "intl"), "extended");
  assert.equal(providerOrder("mystery-agent", "intl"), Number.MAX_SAFE_INTEGER);
  assert.deepEqual(getProviderCatalogEntry("mystery-agent").recommendedModels, []);
  assert.equal(providerTagline("mystery-agent"), undefined);

  for (const [id, entry] of Object.entries(PROVIDER_CATALOG)) {
    if (!entry.tagline) continue;
    assert.equal(entry.tagline in enLocale.messages, true, `${id} tagline key exists`);
  }
});

test("region preference: auto derives from zh-CN only, manual overrides", () => {
  assert.equal(resolveProviderRegion("auto", "zh-CN"), "cn");
  assert.equal(resolveProviderRegion("auto", "zh-cn"), "cn");
  assert.equal(resolveProviderRegion("auto", "en"), "intl");
  assert.equal(resolveProviderRegion("auto", "zh-TW"), "intl");
  assert.equal(resolveProviderRegion("auto", "ko"), "intl");
  assert.equal(resolveProviderRegion("auto", "ru"), "intl");
  assert.equal(resolveProviderRegion("cn", "en"), "cn");
  assert.equal(resolveProviderRegion("intl", "zh-CN"), "intl");
});

test("region preference storage validates values and tolerates broken storage", () => {
  assert.equal(parseProviderRegionPreference("cn"), "cn");
  assert.equal(parseProviderRegionPreference("intl"), "intl");
  assert.equal(parseProviderRegionPreference("auto"), "auto");
  assert.equal(parseProviderRegionPreference("mars"), "auto");
  assert.equal(parseProviderRegionPreference(null), "auto");

  const storage = fakeStorage();
  assert.equal(loadProviderRegionPreference(storage), "auto");
  assert.equal(saveProviderRegionPreference("intl", storage), true);
  assert.equal(storage.values.get(PROVIDER_REGION_STORAGE_KEY), "intl");
  assert.equal(loadProviderRegionPreference(storage), "intl");

  const corrupt = fakeStorage({ [PROVIDER_REGION_STORAGE_KEY]: "not-a-region" });
  assert.equal(loadProviderRegionPreference(corrupt), "auto");
  assert.equal(saveProviderRegionPreference("bogus", corrupt), false);
  assert.equal(corrupt.values.get(PROVIDER_REGION_STORAGE_KEY), "not-a-region");

  const throwing = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  assert.equal(loadProviderRegionPreference(throwing), "auto");
  assert.equal(saveProviderRegionPreference("cn", throwing), false);
});

test("recommended view follows the region order, caps at 8 cards and keeps a more list", () => {
  const cnView = buildProviderCatalogView(providerSource(), {
    preference: "auto",
    locale: "zh-CN",
  });
  assert.equal(cnView.region, "cn");
  assert.deepEqual(cnView.recommended.map((card) => card.id), CN_RECOMMENDED);
  assert.equal(cnView.recommended.every((card) => card.tier === "recommended" && card.action === "connect"), true);
  assert.equal(cnView.hasMore, true);
  assert.equal(cnView.connected.length, 0);
  assert.equal(cnView.recommended.length + cnView.more.length, ALL_IDS.length);
  assert.equal(cnView.more.some((card) => card.id === "deepseek"), false);
  assert.equal(cnView.more.some((card) => card.id === "openai"), true);

  const intlView = buildProviderCatalogView(providerSource(), {
    preference: "auto",
    locale: "en",
  });
  assert.equal(intlView.region, "intl");
  assert.deepEqual(intlView.recommended.map((card) => card.id), INTL_RECOMMENDED);
  // Recommended providers beyond the seven-card cap lead the more list.
  assert.deepEqual(intlView.more.slice(0, 3).map((card) => card.id), [
    "github-copilot",
    "cerebras",
    "openai-codex",
  ]);

  const smaller = buildProviderCatalogView(providerSource(), {
    preference: "cn",
    locale: "en",
    recommendedLimit: 4,
  });
  assert.equal(smaller.region, "cn");
  assert.deepEqual(smaller.recommended.map((card) => card.id), CN_RECOMMENDED.slice(0, 4));
  assert.equal(smaller.more.length, ALL_IDS.length - 4);
});

test("manual region preference overrides locale without filtering providers", () => {
  const view = buildProviderCatalogView(providerSource(), {
    preference: "intl",
    locale: "zh-CN",
  });
  assert.equal(view.region, "intl");
  assert.equal(view.recommended[0].id, "openai");
  const allIds = new Set([...view.recommended, ...view.more, ...view.connected].map((card) => card.id));
  assert.equal(allIds.size, ALL_IDS.length);

  const cnFromEnglish = buildProviderCatalogView(providerSource(), {
    preference: "cn",
    locale: "en",
  });
  assert.equal(cnFromEnglish.region, "cn");
  assert.equal(cnFromEnglish.recommended[0].id, "deepseek");
});

test("unknown providers stay extended and sort after catalogued ones by name", () => {
  const view = buildProviderCatalogView(providerSource(), {
    preference: "cn",
    locale: "zh-CN",
  });
  const mystery = view.more.find((card) => card.id === "mystery-agent");
  assert.ok(mystery);
  assert.equal(mystery.tier, "extended");
  assert.equal(mystery.catalogued, false);
  assert.equal(mystery.action, "connect");
  assert.equal(view.recommended.some((card) => card.id === "mystery-agent"), false);

  const sorted = sortProvidersForRegion(providerSource(), {
    preference: "cn",
    locale: "zh-CN",
  }).map((card) => card.id);
  const mysteryIndex = sorted.indexOf("mystery-agent");
  assert.equal(mysteryIndex > CN_RECOMMENDED.length, true);
});

test("connected providers leave available lists and appear once as connected/manage", () => {
  const view = buildProviderCatalogView(providerSource(), {
    preference: "cn",
    locale: "zh-CN",
    connectedIds: ["deepseek", "openai"],
  });
  assert.equal(view.recommended.some((card) => card.id === "deepseek"), false);
  assert.equal(view.more.some((card) => card.id === "openai"), false);
  assert.deepEqual(view.connected.map((card) => card.id).sort(), ["deepseek", "openai"]);
  for (const card of view.connected) {
    assert.equal(card.connected, true);
    assert.equal(card.action, "manage");
    assert.equal(card.status, "connected");
  }

  const search = buildProviderCatalogView(providerSource(), {
    preference: "cn",
    locale: "zh-CN",
    connectedIds: ["deepseek"],
    query: "deepseek",
  });
  const hits = search.search.flatMap((group) => group.cards);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, "deepseek");
  assert.equal(hits[0].action, "manage");
});

test("search covers every provider across regions and tiers and matches taglines", () => {
  const source = providerSource();
  const translated = (key) => enLocale.messages[key] ?? key;

  const otherRegion = buildProviderCatalogView(source, {
    preference: "cn",
    locale: "zh-CN",
    query: "cerebras",
  });
  const otherHits = otherRegion.search.flatMap((group) => group.cards);
  assert.deepEqual(otherHits.map((card) => card.id), ["cerebras"]);
  assert.equal(otherRegion.search.find((group) => group.cards.some((card) => card.id === "cerebras")).key, "other-region");

  const unknown = buildProviderCatalogView(source, {
    preference: "cn",
    locale: "zh-CN",
    query: "mystery",
  });
  const unknownHits = unknown.search.flatMap((group) => group.cards);
  assert.deepEqual(unknownHits.map((card) => card.id), ["mystery-agent"]);
  assert.equal(unknown.search[0].key, "extended");

  // Tagline text is searchable when a translator is supplied.
  const taglineSearch = buildProviderCatalogView(source, {
    preference: "cn",
    locale: "zh-CN",
    query: "wafer-scale",
    translate: translated,
  });
  const taglineHits = taglineSearch.search.flatMap((group) => group.cards);
  assert.deepEqual(taglineHits.map((card) => card.id), ["cerebras"]);
  assert.equal(taglineSearch.search[0].key, "other-region");

  // Search ignores the current region's tier: a global provider found from the
  // China preference is still grouped by its relevance to China.
  const currentCommon = buildProviderCatalogView(source, {
    preference: "intl",
    locale: "en",
    query: "deepseek",
  });
  assert.equal(currentCommon.search[0].key, "current-common");
  assert.deepEqual(currentCommon.search[0].cards.map((card) => card.id), ["deepseek"]);

  // Group ordering follows region relevance, never alphabetically across groups.
  const broad = buildProviderCatalogView(source, {
    preference: "cn",
    locale: "zh-CN",
    query: "model",
    translate: translated,
  });
  const order = ["current-recommended", "current-common", "other-region", "extended"];
  assert.deepEqual(
    broad.search.map((group) => group.key),
    order.filter((key) => broad.search.some((group) => group.key === key)),
  );
});

test("local and custom search keywords are recognized separately from provider ids", () => {
  assert.equal(matchesLocalProviderSearch("ollama"), true);
  assert.equal(matchesLocalProviderSearch("local"), true);
  assert.equal(matchesLocalProviderSearch("本地模型"), true);
  assert.equal(matchesLocalProviderSearch("openai"), false);
  assert.equal(matchesCustomProviderSearch("custom endpoint"), true);
  assert.equal(matchesCustomProviderSearch("自定义"), true);
  assert.equal(matchesCustomProviderSearch("deepseek"), false);
});
