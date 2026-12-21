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
const { ModelOnboarding } = await jiti.import("./ModelOnboarding.tsx");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");

const source = await readFile(new URL("./ModelOnboarding.tsx", import.meta.url), "utf8");

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function text(html) {
  return decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

test("模型引导显示提示、说明和唯一的配置按钮", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ModelOnboarding, { onOpenModels() {} })),
  );
  const shown = text(html);
  assert.match(shown, new RegExp(enLocale.messages["modelOnboarding.title"].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(shown, /No model is available yet, so you cannot start a chat\./);
  assert.match(shown, /After saving, close Settings and this page returns to the composer automatically\./);
  assert.match(html, /<button[^>]*type="button"[^>]*>Configure model<\/button>/);
  assert.equal((html.match(/<button/g) ?? []).length, 1, "only the Configure model button");
  assert.doesNotMatch(html, /OpenRouter|OpenAI|Add provider/);
});

test("引导只打开 Models，不请求提供商列表", () => {
  assert.match(source, /onClick=\{onOpenModels\}/);
  assert.match(source, /fetch\("\/api\/models"/);
  assert.match(source, /modelsResponseHasNoModels/);
  assert.doesNotMatch(source, /\/api\/auth\/providers/);
  assert.doesNotMatch(source, /ProviderIcon|onboardingProviders/);
});
