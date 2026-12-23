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
const { ModelsConfig } = await jiti.import("./ModelsConfig.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const source = await readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8");

const h = React.createElement;
const msg = (key) => enLocale.messages[key];

test("overview is the default screen; advanced editor keeps the existing split view and save/discard", () => {
  assert.match(source, /const \[screen, setScreen\] = useState<ModelsScreen>\(initialView === "add" \? "add" : "overview"\)/);
  assert.match(source, /initialView = "overview"/);
  assert.match(source, /screen === "advanced" \? \(/);
  assert.match(source, /<ConfigSplitView>/);
  assert.match(source, /<ConfigSidebar>/);
  assert.match(source, /handleSave/);
  assert.match(source, /discardChanges/);
  assert.match(source, /t\("models\.overview\.advancedEdit"\)/);
  assert.match(source, /t\("models\.overview\.backToOverview"\)/);
  // One step from the overview header to the advanced editor.
  assert.match(source, /onOpenAdvanced=\{openAdvanced\}/);
  assert.match(source, /onOpenAdvanced=\{openAdvanced\}/);
  assert.match(source, /setScreen\("advanced"\)/);
});

test("a detail opened from the overview shares the models.json Save and Discard footer", () => {
  assert.match(source, /const footer = footerVisible && \(/);
  assert.equal((source.match(/\{footer\}/g) ?? []).length, 2);
  const detailStart = source.indexOf(') : screen === "detail" ? (');
  const addStart = source.indexOf(') : addVisible ? (');
  assert.ok(detailStart > 0 && addStart > detailStart, "detail branch found");
  const detail = source.slice(detailStart, addStart);
  assert.match(detail, /<ConfigDetail>[\s\S]*?<\/ConfigDetail>\s*\{footer\}/);
});

test("advanced editor's add action opens the shared in-panel add flow instead of the old modal", () => {
  assert.match(source, /openAddFrom\("advanced"\)/);
  assert.match(source, /<ConfigListAction ref=\{advancedAddButtonRef\}[\s\S]{0,120}openAddFrom\("advanced"\)[\s\S]{0,120}models\.overview\.addService/);
  assert.doesNotMatch(source, /AddProviderPicker/);
  assert.doesNotMatch(source, /position: "fixed", inset: 0, zIndex: 1100/);
});

test("the empty overview opens directly on the three-path add flow without an extra click", () => {
  assert.match(source, /buildModelOverview\(/);
  assert.match(source, /const isEmptyOverview = !providersLoading && overviewView\.services\.length === 0;/);
  assert.match(source, /screen === "overview" && \(addFlow\.step !== "choose" \|\| isEmptyOverview\)/);
  assert.match(source, /embeddedEmpty=\{screen === "overview" && isEmptyOverview && addFlow\.step === "choose"\}/);
});

test("overview header and add flow share region preference read/write and memory state", () => {
  assert.match(source, /createAddFlowState\(loadProviderRegionPreference\(\)\)/);
  assert.match(source, /saveProviderRegionPreference\(preference\)/);
  assert.match(source, /onRegionPreferenceChange=\{changeRegionPreference\}/);
  assert.match(source, /reduceAddFlow\(current, \{ type: "scroll", scrollTop \}\)/);
});

test("Escape and back step through the add flow and details before closing Settings", () => {
  assert.match(source, /if \(addVisible && !embeddedAddRoot\)/);
  assert.match(source, /if \(target === "overview" && isEmptyOverview\) \{[\s\S]*?onClose\(\);/);
  assert.match(source, /handleAddBack/);
  assert.match(source, /backAddFlow\(addFlow\)/);
  assert.match(source, /document\.addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(source, /event\.keyCode === 229/);
  assert.match(source, /setScreen\("overview"\)/);
  assert.match(source, /pendingFocusRef/);
  assert.match(source, /target\.focus\(\)/);
  assert.match(source, /addButtonRef=\{overviewAddButtonRef\}/);
  assert.match(source, /ref=\{advancedAddButtonRef\}/);
});

test("opening the Models panel renders cached data without starting a refresh", () => {
  assert.doesNotMatch(source, /requestStaleModelRefresh/);
  assert.match(source, /onModelsRefreshed\(\(\) => \{[\s\S]*?refreshAuthProviders\(\);[\s\S]*?refreshDefaultModel\(\);[\s\S]*?refreshStoredConfig\(\);/);
});

test("ModelsConfig still renders its panel shell and title when embedded (safe SSR)", () => {
  const html = renderToStaticMarkup(
    h(I18nProvider, null, h(ModelsConfig, { embedded: true, cwd: null, onClose() {} })),
  );
  assert.match(html, /class="config-panel-root is-embedded"/);
  assert.match(html, /class="models-overview-root"/);
  assert.match(html, new RegExp(msg("models.overview.heading")));
  assert.match(html, new RegExp(msg("models.overview.addService")));
  assert.doesNotMatch(html, /AddProviderPicker/);
});

test("initialView add lands directly on the add-service view instead of the overview", () => {
  const html = renderToStaticMarkup(
    h(I18nProvider, null, h(ModelsConfig, { embedded: true, cwd: null, initialView: "add", onClose() {} })),
  );
  assert.match(html, /class="models-add-root"/);
  assert.match(html, new RegExp(msg("models.setup.title")));
  assert.match(html, /class="models-add-segments"/);
  assert.match(html, /class="models-add-loading" role="status" aria-live="polite"/);
  assert.match(html, /class="models-skeleton-grid" aria-hidden="true"/);
  assert.doesNotMatch(html, /class="models-overview-root"/);
});
