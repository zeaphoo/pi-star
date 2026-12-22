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
const { ModelsOverview } = await jiti.import("./ModelsOverview.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const overviewSource = await readFile(new URL("./ModelsOverview.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const msg = (key) => enLocale.messages[key];

function view(providers) {
  return {
    allEnabled: false,
    patterns: ["x/y"],
    stalePatterns: [],
    enabledTotal: 2,
    availableTotal: 4,
    providers,
    scope: "global",
    settingsPath: "~/.pi/agent/settings.json",
    editable: true,
  };
}

const controller = {
  view: view([
    {
      id: "deepseek",
      name: "DeepSeek",
      kind: "builtin",
      enabledCount: 2,
      models: [1, 2].map((n) => ({ id: `m${n}`, name: `M${n}`, ref: `deepseek/m${n}`, enabled: true })),
    },
  ]),
  loading: false,
  pending: null,
  failure: null,
  setModels: noop,
  setProvider: noop,
  refresh: noop,
  resync: noop,
};

function render(overrides = {}) {
  return renderToStaticMarkup(
    h(I18nProvider, null, h(ModelsOverview, {
      overview: {
        region: "cn",
        services: [
          {
            id: "deepseek",
            name: "DeepSeek",
            kind: "apiKey",
            accessType: "apiKey",
            status: "available",
            enabledCount: 2,
            totalCount: 2,
            isDefault: true,
            defaultModelId: "deepseek-chat",
          },
          {
            id: "moonshotai-cn",
            name: "Moonshot CN",
            kind: "apiKey",
            accessType: "apiKey",
            status: "unresolved",
            enabledCount: 0,
            totalCount: 2,
            isDefault: false,
            defaultModelId: null,
          },
          {
            id: "ollama",
            name: "Ollama",
            kind: "custom",
            accessType: "local",
            status: "disabled",
            enabledCount: 0,
            totalCount: 1,
            isDefault: false,
            defaultModelId: null,
          },
        ],
      },
      loading: false,
      loadError: null,
      enabledModels: controller,
      regionPreference: "auto",
      onRegionPreferenceChange: noop,
      onAddService: noop,
      onOpenAdvanced: noop,
      onManageProvider: noop,
      ...overrides,
    })),
  );
}

test("overview renders cards with access type, counts, default marker and manage", () => {
  const html = render();
  assert.match(html, new RegExp(msg("models.overview.heading")));
  assert.match(html, new RegExp(msg("models.overview.addService")));
  assert.match(html, new RegExp(msg("models.overview.advancedEdit")));
  assert.match(html, /<option value="auto"/);
  assert.match(html, /<option value="cn"/);
  assert.match(html, /<option value="intl"/);
  assert.doesNotMatch(html, new RegExp(msg("models.overview.effectiveRegion").split("{region}")[0]));

  assert.match(html, new RegExp(`data-provider-id="deepseek"`));
  assert.match(html, new RegExp(`data-provider-id="moonshotai-cn"`));
  assert.match(html, new RegExp(`data-provider-id="ollama"`));
  assert.ok(html.indexOf('data-provider-id="deepseek"') < html.indexOf('data-provider-id="moonshotai-cn"'));
  assert.match(html, new RegExp(`${msg("models.overview.typeApiKey")}`));
  assert.match(html, new RegExp(`${msg("models.overview.typeLocal")}`));
  assert.match(html, new RegExp(`${msg("models.overview.statusAvailable")}`));
  assert.match(html, new RegExp(`${msg("models.overview.statusUnresolved")}`));
  assert.match(html, new RegExp(`${msg("models.overview.statusDisabled")}`));
  assert.match(html, new RegExp(`${msg("models.overview.modelsCount").replace("{enabled}", "2").replace("{total}", "2")}`));
  assert.match(html, new RegExp(`${msg("models.overview.defaultModel").replace("{model}", "deepseek-chat")}`));
  assert.match(html, new RegExp(msg("models.overview.manage")));
  // Status labels stay (0 enabled = disabled); only the per-card enable-all switch is omitted.
  assert.doesNotMatch(html, /role="switch"/);
  assert.doesNotMatch(html, /models-overview-switch-row/);
  // Cards are articles, not whole-card buttons.
  assert.match(html, /<article class="models-overview-card"/);
});

test("overview manage opens the provider without a per-card enable-all control", () => {
  assert.doesNotMatch(overviewSource, /enabledModelsProviderToggle|ConfigSwitch|models-overview-switch-row/);
  assert.doesNotMatch(overviewSource, /\.setProvider\(/);
  assert.match(overviewSource, /onClick=\{\(\) => onManage\(service\.id\)\}/);
  assert.match(overviewSource, /<ModelRegionSelect value=\{regionPreference\} onChange=\{onRegionPreferenceChange\} \/>/);
});

test("loading and load errors are announced instead of a blank overview", () => {
  const loading = render({ loading: true });
  assert.match(loading, new RegExp(msg("i18n.loading")));
  assert.match(loading, /role="status" aria-live="polite"/);
  const failed = render({ loadError: "bad json" });
  assert.match(failed, /role="alert"/);
  assert.match(failed, /bad json/);
});

test("empty overview keeps the header ready for the direct add path", () => {
  const html = render({ overview: { region: "cn", services: [] } });
  assert.match(html, new RegExp(msg("models.overview.addService")));
  assert.match(html, /class="models-overview-grid"/);
});
