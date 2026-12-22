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
const { LocalCandidateCard, LocalProvidersPanel, LocalStartHints } = await jiti.import("./ModelLocalProviders.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const source = await readFile(new URL("./ModelLocalProviders.tsx", import.meta.url), "utf8");
const apiSource = await readFile(new URL("../lib/model-connect-api.ts", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const msg = (key) => enLocale.messages[key];

function render(node) {
  return renderToStaticMarkup(h(I18nProvider, null, node));
}

const candidate = {
  kind: "ollama",
  name: "Ollama",
  baseUrl: "http://127.0.0.1:11434",
  modelCount: 2,
  models: ["llama3", "qwen2.5"],
};

test("local panel initially shows probing with live status and the manual address form always visible", () => {
  const html = render(h(LocalProvidersPanel, {
    query: "",
    connectedProviderIds: [],
    existingProviders: [],
    onConnected: noop,
    onOpenProvider: noop,
    onOpenAdvanced: noop,
  }));
  assert.match(html, new RegExp(msg("models.setup.local.probing")));
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, new RegExp(msg("models.setup.local.recheck")));
  assert.match(html, new RegExp(msg("models.setup.local.manualTitle")));
  assert.match(html, new RegExp(msg("models.setup.local.manualUrlLabel")));
  assert.match(html, /id="models-local-manual-url"/);
  assert.ok(html.includes(msg("models.setup.local.manualApiKeyLabel")));
  assert.match(html, new RegExp(msg("models.setup.local.manualConnect")));
  // Manual input is present before any probe result arrives.
  assert.equal(html.indexOf("models-local-manual-url") > 0, true);
});

test("local candidate card renders discovered and connected states with the right action", () => {
  const discovered = render(h(LocalCandidateCard, {
    candidate,
    busy: false,
    disabled: false,
    onConnect: noop,
    onManage: noop,
  }));
  assert.match(discovered, /data-local-state="discovered"/);
  assert.match(discovered, /data-base-url="http:\/\/127\.0\.0\.1:11434"/);
  assert.match(discovered, /Ollama/);
  assert.match(discovered, new RegExp(msg("models.modelCount").replace("{count}", "2")));
  assert.match(discovered, /llama3, qwen2\.5/);
  assert.match(discovered, new RegExp(`>${msg("models.setup.connect")}<`));

  const connected = render(h(LocalCandidateCard, {
    candidate,
    existingProvider: { id: "my-ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434", api: "openai-completions" },
    busy: false,
    disabled: false,
    onConnect: noop,
    onManage: noop,
  }));
  assert.match(connected, /data-local-state="connected"/);
  assert.match(connected, new RegExp(msg("models.setup.local.connectedBadge")));
  assert.match(connected, new RegExp(msg("models.setup.connectedManage")));
  assert.doesNotMatch(connected, new RegExp(`>${msg("models.setup.connect")}<`));
});

test("not-found hints list Ollama, LM Studio and llama.cpp commands and docs without running them", () => {
  const html = render(h(LocalStartHints));
  assert.match(html, new RegExp(msg("models.setup.local.startHints")));
  assert.match(html, /data-local-kind="ollama"/);
  assert.match(html, /data-local-kind="lm-studio"/);
  assert.match(html, /data-local-kind="llama-cpp"/);
  assert.match(html, /ollama serve/);
  assert.match(html, /lms server start/);
  assert.match(html, /llama-server/);
  assert.match(html, new RegExp(msg("models.setup.local.copyCommand")));
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="https:\/\/docs\.ollama\.com\/"/);
  assert.doesNotMatch(source, /child_process|node:child_process|execSync|\bexec\(/);
  assert.match(source, /navigator\.clipboard\?\.writeText/);
});

test("panel probes once, cancels on unmount, and never persists or polls", () => {
  assert.match(source, /probeLocalProviders\(\{ signal: controller\.signal/);
  assert.match(source, /useEffect\(\(\) => \{[\s\S]*?runProbe\(\);[\s\S]*?return \(\) => \{[\s\S]*?probeControllerRef\.current\?\.abort\(\);[\s\S]*?connectControllerRef\.current\?\.abort\(\);/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|setInterval/);
  assert.match(source, /findProviderByBaseUrl\(existingProviders, candidate\.baseUrl\)/);
  assert.match(source, /buildLocalConnectRequest\(/);
  assert.match(source, /buildManualLocalConnectRequest\(/);
  assert.match(source, /connectEndpointProvider\(/);
  assert.match(source, /onConnected\(\{ providerId: result\.providerId, providerName: storedName \}\)/);
  assert.match(source, /analyzeBaseUrl\(manualUrl\)/);
  assert.match(source, /manualAnalysis\.info\.loopback/);
  assert.match(source, /manualAnalysis\.info\.plainHttp/);
  assert.match(source, /sanitizeSecretMessage/);
  assert.match(apiSource, /"\/api\/local-providers\/probe"/);
  assert.match(apiSource, /"\/api\/models-config\/connect"/);
});
