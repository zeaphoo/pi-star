import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { AddModelService, ProviderCatalogCard } = await jiti.import("./AddModelService.tsx");
const { createAddFlowState } = await jiti.import("@/lib/model-add-flow.ts");
const { buildProviderCatalogView } = await jiti.import("@/lib/provider-catalog.ts");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const addSource = await readFile(new URL("./AddModelService.tsx", import.meta.url), "utf8");
const authSource = await readFile(new URL("./ModelAuthPanels.tsx", import.meta.url), "utf8");
const configSource = await readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const msg = (key) => enLocale.messages[key];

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

const oauthProviders = [
  { id: "openai", name: "OpenAI", loggedIn: false, usesCallbackServer: false, supportsApiKey: true },
  { id: "anthropic", name: "Anthropic", loggedIn: false, usesCallbackServer: false, supportsApiKey: true },
];

const apiKeyProviders = [
  ...CN_RECOMMENDED.map((id) => ({
    id,
    displayName: id === "deepseek" ? "DeepSeek" : id === "moonshotai-cn" ? "Moonshot CN" : id,
    configured: false,
    modelCount: 1,
  })),
  { id: "cerebras", displayName: "Cerebras", configured: false, modelCount: 1 },
  { id: "mystery-agent", displayName: "Mystery Agent", configured: false, modelCount: 1 },
  ...Array.from({ length: 12 }, (_, index) => ({
    id: `extended-${index + 1}`,
    displayName: `Extended ${String(index + 1).padStart(2, "0")}`,
    configured: false,
    modelCount: 1,
  })),
];

const source = { oauthProviders, apiKeyProviders, providerNames: { "mystery-agent": "Mystery Agent" } };

function renderFlow(stateOverrides = {}, propOverrides = {}) {
  const state = { ...createAddFlowState("cn"), ...stateOverrides };
  return renderToStaticMarkup(
    h(I18nProvider, null, h(AddModelService, {
      state,
      oauthProviders,
      apiKeyProviders,
      providerNames: source.providerNames,
      connectedIds: [],
      locale: "zh-CN",
      onBack: noop,
      onSegment: noop,
      onQueryChange: noop,
      onRegionPreferenceChange: noop,
      onOpenAll: noop,
      onSelectAuth: noop,
      onConnected: noop,
      onManageProvider: noop,
      onOpenAdvanced: noop,
      onStartUsing: noop,
      onViewProvider: noop,
      onAddModelsManually: noop,
      onRetrySetup: noop,
      onScrollTop: noop,
      ...propOverrides,
    })),
  );
}

function providerIds(html) {
  return [...html.matchAll(/data-provider-id="([^"]+)"/g)].map((match) => match[1]);
}

test("recommended segment shows labeled sections, a fixed toolbar and the dashed more card", () => {
  const html = renderFlow();
  assert.match(html, new RegExp(msg("models.setup.title")));
  assert.match(html, /<button[^>]*aria-pressed="true"[^>]*class="config-scope-switch-option"[^>]*>Recommended<\/button>/);
  assert.match(html, /<button[^>]*aria-pressed="false"[^>]*class="config-scope-switch-option"[^>]*>Local<\/button>/);
  assert.match(html, /<button[^>]*aria-pressed="false"[^>]*class="config-scope-switch-option"[^>]*>Custom<\/button>/);
  assert.match(html, /<option value="auto">Automatic<\/option>/);
  assert.match(html, /<option value="cn"[^>]*>Mainland China<\/option>/);
  assert.match(html, /<option value="intl"[^>]*>International<\/option>/);
  const ids = providerIds(html);
  assert.deepEqual(ids.slice(0, CN_RECOMMENDED.length), CN_RECOMMENDED);
  assert.match(html, new RegExp(msg("models.setup.sectionRecommended")));
  assert.match(html, new RegExp(msg("models.setup.sectionCommon")));
  assert.match(html, new RegExp(msg("models.setup.sectionAll")));
  assert.match(html, /class="models-more-card"/);
  assert.match(html, new RegExp(msg("models.setup.showAllServices")));
  // Tabs and search live in one toolbar above the scrolling body.
  const toolbar = html.indexOf('class="models-add-toolbar"');
  const search = html.indexOf('class="models-add-search"');
  const body = html.indexOf('class="models-add-body"');
  assert.ok(toolbar >= 0 && toolbar < search && search < body);
  // No separate connected section, and no modal overlay.
  assert.doesNotMatch(html, /position:fixed/);
  assert.match(html, /class="models-add-root"/);
  assert.match(html, /role="group" aria-label="Model service source"/);
});

test("search always finds hidden providers in every section", () => {
  const html = renderFlow({ query: "mystery" });
  assert.equal((html.match(/class="models-add-search"/g) ?? []).length, 1);
  assert.match(html, /data-provider-id="mystery-agent"/);
  assert.ok(
    html.indexOf('class="models-add-toolbar"') < html.indexOf('data-provider-id="mystery-agent"'),
    "search sits above the results",
  );
  assert.doesNotMatch(html, /models-more-card/);
});

test("the All section previews three cards plus a Show all card, which reveals the rest", () => {
  const collapsed = renderFlow();
  const collapsedIds = providerIds(collapsed);
  const recommendedCount = CN_RECOMMENDED.length;
  const commonCount = 2; // openai + anthropic are common in the CN region
  assert.equal(collapsedIds.length, recommendedCount + commonCount + 3);
  assert.match(collapsed, new RegExp(msg("models.setup.showAllServices")));
  assert.doesNotMatch(collapsed, new RegExp(msg("models.setup.moreServices")));

  const expanded = renderFlow({ showAll: true });
  const expandedIds = providerIds(expanded);
  assert.ok(expandedIds.length > collapsedIds.length);
  assert.deepEqual(expandedIds.slice(0, collapsedIds.length), collapsedIds, "already visible cards keep their slots");
  assert.doesNotMatch(expanded, /models-more-card/);
  assert.doesNotMatch(expanded, new RegExp(msg("models.setup.showAllServices")));
});

test("provider cards expose the right auth buttons and never make the whole card clickable", () => {
  const view = buildProviderCatalogView(source, { preference: "cn", locale: "zh-CN" });
  const openai = view.more.find((card) => card.id === "openai");
  const deepseek = view.recommended.find((card) => card.id === "deepseek");
  assert.ok(openai && deepseek);

  const both = renderToStaticMarkup(h(I18nProvider, null, h(ProviderCatalogCard, {
    card: openai,
    onChooseAuth: noop,
    onManage: noop,
  })));
  assert.match(both, /<article class="models-provider-card" data-provider-id="openai">/);
  assert.match(both, /<button[^>]*class="config-button config-button-secondary[^"]*models-provider-card-action is-add[^"]*"[^>]*>Login<\/button>/);
  assert.match(both, /<button[^>]*class="config-button config-button-secondary[^"]*models-provider-card-action is-add[^"]*"[^>]*>API key<\/button>/);
  assert.equal(both.match(/models-provider-card-action is-add(?=")/g)?.length, 2);

  const single = renderToStaticMarkup(h(I18nProvider, null, h(ProviderCatalogCard, {
    card: deepseek,
    onChooseAuth: noop,
    onManage: noop,
  })));
  assert.equal(single.match(/models-provider-card-action is-add(?=")/g)?.length, 1);
  assert.match(single, /config-button-secondary[^"]*models-provider-card-action is-add[^"]*"[^>]*>API key<\/button>/);

  const connected = renderToStaticMarkup(h(I18nProvider, null, h(ProviderCatalogCard, {
    card: { ...openai, connected: true, action: "manage", status: "connected" },
    onChooseAuth: noop,
    onManage: noop,
  })));
  assert.match(connected, new RegExp(msg("models.setup.connectedManage")));
  assert.match(connected, /models-provider-card-action is-manage/);
  assert.doesNotMatch(connected, /models-provider-card-action is-add/);
  assert.doesNotMatch(connected, />Login<\/button>/);
  assert.doesNotMatch(connected, />API key<\/button>/);

  // Source-level handlers: each button passes its auth kind, connected calls manage.
  assert.match(addSource, /onClick=\{\(\) => onChooseAuth\(card\.id, card\.name, "oauth"\)\}/);
  assert.match(addSource, /onClick=\{\(\) => onChooseAuth\(card\.id, card\.name, "apikey"\)\}/);
  assert.match(addSource, /onClick=\{\(\) => onManage\(card\.id\)\}/);
});

test("connected providers stay inside their normal tier with the Manage action", () => {
  const html = renderFlow({ segment: "recommended" }, { connectedIds: ["deepseek", "cerebras"] });
  const ids = providerIds(html);
  assert.equal(ids.filter((id) => id === "deepseek").length, 1);
  assert.equal(ids.filter((id) => id === "cerebras").length, 1);
  assert.equal(ids.includes("moonshotai-cn"), true);
  assert.doesNotMatch(html, /id="models-connected-group"/);
  assert.doesNotMatch(html, new RegExp(`<h3[^>]*>${msg("models.setup.groupConnected")}</h3>`));
  assert.match(html, new RegExp(msg("models.setup.connectedManage")));
  // Connected providers are still placed under the standard section headings.
  assert.ok(html.indexOf(msg("models.setup.sectionRecommended")) < html.indexOf('data-provider-id="deepseek"'));
  assert.ok(html.indexOf('data-provider-id="deepseek"') < html.indexOf(msg("models.setup.sectionCommon")));
});

test("region preference reorders cards without filtering any provider in the all-services view", () => {
  const cn = renderFlow({ showAll: true, query: "", regionPreference: "cn" });
  const intl = renderFlow({ showAll: true, query: "", regionPreference: "intl" });
  const cnIds = providerIds(cn);
  const intlIds = providerIds(intl);
  assert.deepEqual(new Set(cnIds), new Set(intlIds));
  assert.equal(cnIds.length, intlIds.length);
  assert.equal(cnIds.includes("cerebras"), true);
  assert.equal(cnIds.includes("openai"), true);
  assert.equal(intlIds.includes("deepseek"), true);
  // Recommended for cn starts with a cn recommendation; intl starts with OpenAI.
  assert.equal(cnIds[0], "deepseek");
  assert.equal(intlIds[0], "openai");
});

test("all-services search covers other regions, unknown providers, local keywords and custom", () => {
  const otherRegion = renderFlow({ showAll: true, query: "cerebras" });
  assert.match(otherRegion, /data-provider-id="cerebras"/);
  assert.match(otherRegion, new RegExp(msg("models.setup.groupOtherRegion")));

  const unknown = renderFlow({ showAll: true, query: "mystery" });
  assert.match(unknown, /data-provider-id="mystery-agent"/);
  assert.match(unknown, new RegExp(msg("models.setup.groupExtended")));

  const local = renderFlow({ showAll: true, query: "ollama" });
  assert.match(local, new RegExp(msg("models.setup.groupLocal")));
  assert.match(local, new RegExp(msg("models.setup.openLocal")));

  const custom = renderFlow({ showAll: true, query: "custom" });
  assert.match(custom, new RegExp(msg("models.setup.groupCustom")));
  assert.match(custom, new RegExp(msg("models.setup.openCustom")));

  const empty = renderFlow({ showAll: true, query: "no-such-service" });
  assert.match(empty, new RegExp(msg("models.setup.noSearchResults")));
});

test("local and custom segments render their guided panels inside the add view", () => {
  const local = renderFlow({ segment: "local" });
  assert.match(local, new RegExp(msg("models.setup.local.probing")));
  assert.match(local, new RegExp(msg("models.setup.local.manualTitle")));
  assert.match(local, new RegExp(msg("models.setup.local.manualUrlLabel")));
  assert.match(local, new RegExp(msg("models.setup.local.manualConnect")));
  assert.match(local, /role="status" aria-live="polite"/);
  assert.match(local, /<button[^>]*aria-pressed="true"[^>]*>Local<\/button>/);

  const custom = renderFlow({ segment: "custom" });
  assert.ok(custom.includes(msg("models.setup.custom.nameLabel")));
  assert.match(custom, new RegExp(msg("models.setup.custom.apiLabel")));
  assert.match(custom, new RegExp(msg("models.setup.custom.baseUrlLabel")));
  assert.match(custom, new RegExp(msg("models.setup.custom.connect")));
  assert.match(custom, new RegExp(msg("models.setup.custom.advancedToggle")));
  assert.match(custom, /aria-expanded="false"/);
  assert.match(custom, /<button[^>]*aria-pressed="true"[^>]*>Custom<\/button>/);
  // Back and region state remain present in the top bar/segments.
  assert.match(custom, new RegExp(msg("models.setup.back")));
});

test("API key auth step reuses the shared credential logic and links to the provider key page", () => {
  const html = renderFlow({
    step: "auth",
    selection: { providerId: "deepseek", providerName: "DeepSeek", authType: "apikey" },
  });
  assert.match(html, new RegExp(msg("models.setup.authTitleApiKey").replace("{provider}", "DeepSeek")));
  assert.match(html, /href="https:\/\/platform\.deepseek\.com\/api_keys"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /title="Opens in a new tab"/);
  assert.match(html, /aria-label="[^"]*API key[^"]*"/);
  assert.match(html, new RegExp(msg("models.setup.connect")));
  assert.doesNotMatch(html, /API Key placeholder|Headers|Advanced settings/);

  // One shared POST/DELETE implementation, used by both detail and add-flow panels.
  assert.equal((authSource.match(/fetch\(`\/api\/auth\/api-key\//g) ?? []).length, 2);
  assert.match(authSource, /export function useApiKeyCredential/);
  assert.match(authSource, /export function ApiKeyConnectStep[\s\S]*?useApiKeyCredential\(provider\.id, \{ onConnected \}\)/);
  assert.match(authSource, /export function ApiKeyDetail[\s\S]*?useApiKeyCredential\(provider\.id, \{ onConnected, onRemoved: onRefresh \}\)/);
});

test("OAuth auth step reuses the existing login flow and keeps paste/device handling shared", () => {
  const html = renderFlow({
    step: "auth",
    selection: { providerId: "openai", providerName: "OpenAI", authType: "oauth" },
  });
  assert.match(html, new RegExp(msg("models.setup.authTitleOAuth").replace("{provider}", "OpenAI")));
  assert.match(html, new RegExp(msg("models.oauthConnect").replace("{provider}", "OpenAI")));

  // Shared hook and status UI are used by the detail and the add step, with a single stream subscription.
  assert.equal((authSource.match(/subscribe\(`auth:\$\{provider\.id\}`/g) ?? []).length, 1);
  assert.match(authSource, /export function OAuthDetail[\s\S]*?useOAuthLogin\(\{ provider, onConnected, onRefresh \}\)/);
  assert.match(authSource, /export function OAuthConnectStep[\s\S]*?useOAuthLogin\(\{ provider, onConnected, autoStart: true \}\)/);
});

test("done summary reports counts/default, exposes both actions, and handles discovery failure retry/manual add", () => {
  const summary = {
    providerId: "deepseek",
    providerName: "DeepSeek",
    discoveredCount: 3,
    enabledCount: 2,
    defaultModel: { provider: "deepseek", modelId: "deepseek-chat", autoSet: true },
    discoveryWarning: null,
    enabledScopeAdjusted: true,
    canRetryDiscovery: false,
    hasAvailableModels: true,
  };
  const html = renderFlow({ step: "done", summary });
  assert.match(html, new RegExp(msg("models.setup.connectedTitle").replace("{provider}", "DeepSeek")));
  assert.match(html, new RegExp(msg("models.setup.summaryCounts").replace("{enabled}", "2").replace("{discovered}", "3")));
  assert.ok(html.includes("Enabled this provider"));
  assert.match(html, new RegExp(msg("models.setup.defaultSet").replace("{model}", "deepseek/deepseek-chat")));
  assert.match(html, new RegExp(msg("models.setup.defaultSetHint")));
  assert.match(html, new RegExp(msg("models.setup.changeDefault")));
  assert.match(html, new RegExp(msg("models.setup.startUsing")));
  assert.match(html, new RegExp(msg("models.setup.viewModels")));
  assert.match(html, /role="status" aria-live="polite"/);

  const existingDefault = renderFlow({
    step: "done",
    summary: {
      ...summary,
      defaultModel: { provider: "openai", modelId: "gpt-5", autoSet: false },
      enabledScopeAdjusted: false,
    },
  });
  assert.match(existingDefault, new RegExp(msg("models.setup.currentDefault").replace("{model}", "openai/gpt-5")));
  assert.doesNotMatch(existingDefault, new RegExp(msg("models.setup.defaultSetHint")));

  const warned = renderFlow({
    step: "done",
    summary: {
      ...summary,
      discoveredCount: 0,
      enabledCount: 0,
      defaultModel: null,
      discoveryWarning: { kind: "discovery", retryable: true, reason: "timeout" },
      canRetryDiscovery: true,
      hasAvailableModels: false,
    },
  });
  assert.match(warned, /role="alert"/);
  assert.match(warned, new RegExp(msg("models.setup.discoveryFailed")));
  assert.match(warned, new RegExp(msg("models.setup.retryDiscovery")));
  assert.match(warned, new RegExp(msg("models.setup.addModelsManually")));
  assert.match(warned, new RegExp(msg("models.setup.startUsing")));
});

test("connecting and error states announce status and offer recovery", () => {
  const connecting = renderFlow({
    step: "connecting",
    selection: { providerId: "deepseek", providerName: "DeepSeek", authType: "apikey" },
  });
  assert.match(connecting, /role="status" aria-live="polite"/);
  assert.match(connecting, new RegExp(msg("models.setup.connecting")));

  const failed = renderFlow({
    step: "error",
    selection: { providerId: "deepseek", providerName: "DeepSeek", authType: "apikey" },
    error: "HTTP 502",
  });
  assert.match(failed, /role="alert"/);
  assert.match(failed, /HTTP 502/);
  assert.match(failed, new RegExp(msg("models.setup.retrySetup")));
  assert.match(failed, new RegExp(msg("models.setup.back")));
});

test("the add view lives inside the panel and the old picker modal is gone", () => {
  assert.doesNotMatch(configSource, /AddProviderPicker/);
  assert.doesNotMatch(configSource, /pickerOpen|setPickerOpen/);
  assert.match(configSource, /<AddModelService/);
  assert.match(configSource, /<ModelsOverview/);
  assert.match(addSource, /modelSetupSummaryActions\(summary\)/);
  assert.match(addSource, /onStartUsing/);
  assert.match(configSource, /onStartUsing=\{onClose\}/);
  assert.match(configSource, /runModelSetup\(\{ providerId, providerName, cwd \}\)/);
});
