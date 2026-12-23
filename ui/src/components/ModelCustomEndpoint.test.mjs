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
const { CustomEndpointPanel } = await jiti.import("./ModelCustomEndpoint.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const source = await readFile(new URL("./ModelCustomEndpoint.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const msg = (key) => enLocale.messages[key];

function render() {
  return renderToStaticMarkup(
    h(I18nProvider, null, h(CustomEndpointPanel, {
      query: "",
      existingProviders: [],
      onConnected: noop,
      onOpenAdvanced: noop,
    })),
  );
}

test("custom form starts with basic fields only and both disclosures collapsed", () => {
  const html = render();
  assert.ok(html.includes(msg("models.setup.custom.nameLabel")));
  assert.match(html, /id="models-custom-name"/);
  assert.ok(html.includes(msg("models.setup.custom.apiLabel")));
  assert.match(html, /id="models-custom-api"/);
  for (const api of ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]) {
    assert.match(html, new RegExp(`<option value="${api}"`));
  }
  assert.match(html, new RegExp(msg("models.setup.custom.baseUrlLabel")));
  assert.match(html, /id="models-custom-base-url"/);
  assert.ok(html.includes(msg("models.setup.custom.apiKeyLabel")));
  assert.match(html, /type="password"/);
  assert.match(html, new RegExp(msg("models.setup.custom.envCommandToggle")));
  assert.match(html, new RegExp(msg("models.setup.custom.advancedToggle")));
  assert.equal((html.match(/aria-expanded="false"/g) ?? []).length, 2);
  // Advanced fields and env/command input are not rendered until unfolded.
  assert.doesNotMatch(html, /id="models-custom-env-input"/);
  assert.doesNotMatch(html, /id="models-custom-advanced"/);
  assert.doesNotMatch(html, /id="models-custom-context-override"/);
  assert.doesNotMatch(html, /id="models-custom-sampling"/);
  assert.match(html, new RegExp(`>${msg("models.setup.custom.connect")}<`));
  assert.match(html, /type="submit"/);
});

test("custom form reuses shared secret input, validates inline, aborts work, and calls onConnected after connect", () => {
  assert.match(source, /<SecretTextInput/);
  assert.match(source, /validateCustomEndpoint\(input, existingProviders\)/);
  assert.match(source, /FIELD_ERROR_KEYS: Record<CustomFieldError, MessageKey>/);
  assert.match(source, /role="alert"/);
  assert.match(source, /aria-live="polite"/);
  assert.match(source, /findReusableCustomProvider\(existingProviders/);
  assert.match(source, /models\.setup\.custom\.reuseHint/);
  assert.match(source, /discoverEndpointModels\(\{/);
  assert.match(source, /connectEndpointProvider\(built\.request/);
  assert.match(source, /buildCustomConnectRequest\(/);
  assert.match(source, /onConnected\(\{ providerId: result\.providerId, providerName \}\)/);
  assert.match(source, /busyRef\.current/);
  assert.match(source, /controllerRef\.current\?\.abort\(\)/);
  assert.match(source, /sanitizeEndpointErrorMessage\(raw, input\.apiKey\)/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|setInterval/);
  assert.match(source, /models\.setup\.custom\.manualModels/);
  assert.match(source, /models\.setup\.custom\.noModelsTitle/);
  assert.match(source, /models\.setup\.custom\.connectWithManual/);
  assert.match(source, /sendSessionAffinityHeaders/);
  assert.match(source, /models\.sendSessionAffinityHeaders/);
});
