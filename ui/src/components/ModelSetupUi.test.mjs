import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const settingsCss = await read("../app/settings.css");
const modelsCss = settingsCss.slice(settingsCss.indexOf("/* ── Models overview & add-service flow"));

const componentFiles = {
  add: "./AddModelService.tsx",
  overview: "./ModelsOverview.tsx",
  auth: "./ModelAuthPanels.tsx",
  local: "./ModelLocalProviders.tsx",
  custom: "./ModelCustomEndpoint.tsx",
  fields: "./ModelFormFields.tsx",
  region: "./ModelRegionSelect.tsx",
};
const sources = Object.fromEntries(
  await Promise.all(Object.entries(componentFiles).map(async ([key, path]) => [key, await read(path)])),
);

test("new models UI uses design tokens, readable type and no inline or literal colours", () => {
  assert.doesNotMatch(modelsCss, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(modelsCss, /font-size:\s*(?:9|10|11)px/);
  for (const token of ["var(--bg-panel)", "var(--border)", "var(--text)", "var(--text-muted)", "var(--text-dim)", "var(--accent)", "var(--success)", "var(--warning)", "var(--danger)"]) {
    assert.ok(modelsCss.includes(token), `models styles use ${token}`);
  }
  // Status colours stay tokens and always pair with text labels/dots, never colour alone.
  assert.match(modelsCss, /\.models-status\.is-available \{ color: var\(--success\); \}/);
  assert.match(modelsCss, /\.models-status\.is-disabled \{ color: var\(--text-dim\); \}/);
  assert.match(modelsCss, /\.models-status\.is-unresolved \{ color: var\(--danger\); \}/);
  assert.match(sources.overview, /const STATUS_LABEL_KEYS: Record<OverviewServiceStatus, MessageKey> = \{/);
  assert.match(sources.overview, /const ACCESS_TYPE_LABEL_KEYS: Record<OverviewAccessType, MessageKey> = \{/);
  assert.doesNotMatch(sources.overview, /enabledModelsProviderToggle|ConfigSwitch/);
  // The provider icon tile is a token surface, not a literal white square.
  assert.match(modelsCss, /\.models-provider-icon-box \{[^}]*background: var\(--bg\);/);

  for (const [name, source] of Object.entries(sources)) {
    assert.doesNotMatch(source, /\bstyle=/, `${name} has no inline styles`);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${name} has no literal colours`);
  }
});

test("responsive layout is single-column on narrow screens with vertical summary actions", () => {
  assert.match(modelsCss, /@media \(max-width: 720px\) \{[\s\S]*?\.models-overview-grid,\s*\.models-catalog-grid,\s*\.models-skeleton-grid \{\s*grid-template-columns: 1fr;/);
  assert.match(modelsCss, /@media \(max-width: 640px\) \{[\s\S]*?\.models-add-actions \{\s*flex-direction: column;\s*align-items: stretch;/);
});

test("touch targets are at least 44px for cards, controls, fields and summary actions", () => {
  assert.match(modelsCss, /@media \(max-width: 640px\) \{[\s\S]*?\.models-add-actions \.config-button,\s*\.models-overview-root \.config-button,\s*\.models-add-root \.config-button,/);
  assert.match(modelsCss, /\.models-more-card \{[^}]*min-height: 96px;/);
  assert.match(modelsCss, /@media \(max-width: 640px\) \{[\s\S]*?\.models-region-select select,\s*\.models-add-search \{\s*min-height: 44px;/);
  assert.match(modelsCss, /@media \(max-width: 640px\) \{[\s\S]*?\.models-add-segments \.config-scope-switch-option \{\s*min-height: 44px;/);
  assert.match(modelsCss, /\.models-secret-field \.secret-text-input-toggle \{\s*right: 0;\s*width: 44px;\s*height: 44px;/);
  assert.match(modelsCss, /@media \(pointer: coarse\) \{[\s\S]*?\.models-form-checkbox-row \{\s*min-height: 44px;/);
});

test("every new interactive control has a visible focus ring", () => {
  for (const selector of [
    ".models-topbar-back:focus-visible",
    ".models-region-select select:focus-visible",
    ".models-more-card:focus-visible",
    ".models-add-search:focus-visible",
    ".models-auth-external-link:focus-visible",
    ".models-disclosure-button:focus-visible",
    ".models-form-input:focus-visible",
    ".secret-text-input-toggle:focus-visible",
    ".config-scope-switch-option:focus-visible",
    ".config-button:focus-visible",
    ".config-switch:focus-visible",
  ]) {
    assert.ok(settingsCss.includes(selector), `settings.css defines ${selector}`);
  }
  assert.match(sources.fields, /className=\{`models-form-input secret-text-input/);
  assert.match(sources.fields, /className="secret-text-input-toggle"/);
  assert.match(sources.fields, /aria-pressed=\{visible\}/);
});

test("add view focuses its heading or search box, restores trigger focus and keeps capture Escape stepwise", async () => {
  assert.match(sources.add, /<h2 ref=\{headingRef\} tabIndex=\{-1\} className="models-topbar-title">/);
  assert.match(sources.add, /headingRef\.current\?\.focus\(\)/);
  // Adding tier cards must not steal focus into the toolbar or scroll the body.
  assert.doesNotMatch(sources.add, /searchRef\.current\?\.focus\(\)/);
  const models = await read("./ModelsConfig.tsx");
  assert.match(models, /pendingFocusRef\.current = target === "advanced" \? "advanced-add" : "overview-add"/);
  assert.match(models, /if \(target && target\.isConnected\) target\.focus\(\)/);
  assert.match(models, /addEventListener\("keydown", onKeyDown, true\)/);
  assert.match(models, /event\.stopPropagation\(\)/);
  assert.match(models, /if \(addVisible && !embeddedAddRoot\)/);
  assert.match(models, /event\.keyCode === 229/);
});

test("status changes are announced, errors use alert, busy states expose aria-busy and loading has placeholders", () => {
  assert.match(sources.add, /role="status" aria-live="polite" aria-busy="true"/);
  assert.match(sources.add, /className="models-add-summary" role="status" aria-live="polite"/);
  assert.match(sources.add, /aria-busy=\{state\.step === "connecting" \|\| undefined\}/);
  assert.match(sources.add, /className="models-add-loading" role="status" aria-live="polite"/);
  assert.match(sources.add, /className="models-skeleton-grid" aria-hidden="true"/);
  assert.match(sources.add, /role="alert"/); // connection errors keep retry/back actions

  assert.match(sources.overview, /className="models-overview-loading" role="status" aria-live="polite"/);
  assert.match(sources.overview, /className="models-skeleton-grid" aria-hidden="true"/);
  assert.match(sources.overview, /role="alert"/);

  assert.match(sources.local, /aria-busy=\{probe\.phase === "probing" \|\| connectBusy !== null \|\| undefined\}/);
  assert.match(sources.local, /role="status" aria-live="polite"/);
  assert.match(sources.local, /role="alert"/);
  assert.match(sources.local, /aria-invalid=\{manualFieldError \? true : undefined\}/);
  assert.match(sources.local, /aria-describedby=\{manualUrlDescribedBy\}/);

  assert.match(sources.custom, /aria-busy=\{busy !== null \|\| undefined\}/);
  assert.match(sources.custom, /role="alert"/);
  assert.match(sources.custom, /aria-live="polite"/);
  assert.match(sources.custom, /aria-expanded=\{advancedOpen\}/);

  assert.match(sources.auth, /aria-busy=\{login\.isWorking \|\| undefined\}/);
  assert.match(sources.auth, /aria-busy=\{credential\.saving \|\| undefined\}/);
  assert.match(sources.auth, /role="status" aria-live="polite"/);
  assert.match(sources.auth, /role="alert"/);
  assert.match(sources.auth, /inputRef\.current\?\.focus\(\)/);
  assert.match(sources.auth, /aria-label=\{`\$\{t\("models\.provider\.getKey"\)\} \(\$\{t\("models\.provider\.externalLink"\)\}\)`\}/);

  assert.match(modelsCss, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.models-skeleton-icon,\s*\.models-skeleton-line \{\s*animation: none;/);
});

test("runtime chosen labels are typed message key maps", async () => {
  assert.match(sources.add, /const SEGMENT_LABEL_KEYS: Record<AddFlowSegment, MessageKey> = \{/);
  assert.match(sources.add, /const SEARCH_GROUP_LABEL_KEYS: Record<ProviderSearchGroupKey, MessageKey> = \{/);
  assert.match(sources.custom, /const FIELD_ERROR_KEYS: Record<CustomFieldError, MessageKey> = \{/);
  const catalog = await read("../lib/provider-catalog.ts");
  assert.match(catalog, /tagline\?: MessageKey;/);
  const local = await read("../lib/local-providers.ts");
  assert.match(local, /nameKey: MessageKey;/);
});
