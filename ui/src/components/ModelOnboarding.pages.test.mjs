import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const settingsPanel = await readFile(new URL("./SettingsPanel.tsx", import.meta.url), "utf8");
const modelsConfig = await readFile(new URL("./ModelsConfig.tsx", import.meta.url), "utf8");

test("空新会话页用模型列表状态决定隐藏输入框、显示引导或保留原有输入框", () => {
  assert.match(chatWindow, /import \{ ModelOnboarding \} from "\.\/ModelOnboarding"/);
  assert.match(chatWindow, /import \{ newSessionModelView \} from "@\/lib\/model-onboarding"/);
  assert.match(chatWindow, /\bmodelsListed\b/);
  assert.match(chatWindow, /const modelView = newSessionModelView\(\{[\s\S]*?isEmptyNew,[\s\S]*?canOpenSettings: Boolean\(onOpenSettings\),[\s\S]*?modelsListed,[\s\S]*?modelCount: modelList\.length,[\s\S]*?modelError,[\s\S]*?missingCwd,/);
  assert.match(chatWindow, /modelView === "onboarding" \? \([\s\S]*?<ModelOnboarding onOpenModels=\{\(\) => onOpenSettings\?\.\("models", \{ modelsView: "add" \}\)\} \/>/);
  assert.match(chatWindow, /\) : modelView === "checking" \? null : \(\s*<ChatInput/);
});

test("无项目占位页无模型时显示引导，其他状态保留选择项目提示", () => {
  assert.match(appShell, /import \{ ModelOnboarding, useNoModelsAvailable \} from "\.\/ModelOnboarding"/);
  assert.match(appShell, /const noModelsAvailable = useNoModelsAvailable\(showPlaceholder && !activeCwd, modelsRefreshKey\)/);
  assert.match(appShell, /\) : noModelsAvailable \? \([\s\S]*?className="model-onboarding-page"[\s\S]*?<ModelOnboarding onOpenModels=\{\(\) => openSettingsSection\("models", \{ modelsView: "add" \}\)\} \/>/);
  assert.match(appShell, /\) : \([\s\S]*?translate\("workspace\.getStarted"\)[\s\S]*?translate\("workspace\.selectProject"\)/);
  assert.doesNotMatch(appShell, /workspace\.addModels/);
});

test("onboarding opens Settings › Models directly in the add view through a one-shot option", () => {
  // AppShell accepts the optional target, stores it only while Settings is open,
  // and passes it to SettingsPanel; ordinary Models entries pass no option.
  assert.match(appShell, /const \[settingsModelsView, setSettingsModelsView\] = useState<SettingsModelsView \| null>\(null\)/);
  assert.match(appShell, /const openSettingsSection = useCallback\(\(section: SettingsSection, options\?: OpenSettingsOptions\) => \{[\s\S]*?setSettingsModelsView\(section === "models" \? options\?\.modelsView \?\? null : null\);[\s\S]*?setSettingsSection\(section\);/);
  assert.match(appShell, /onClick=\{\(\) => openSettingsSection\(section\)\}/);
  assert.doesNotMatch(appShell, /onClick=\{\(\) => openSettingsSection\(section, \{ modelsView: "add" \}\)\}/);
  assert.match(appShell, /useShortcutCommand\("settings\.open", \(\) => openSettingsSection\("general"\), true\)/);
  assert.match(appShell, /modelsInitialView=\{settingsModelsView \?\? undefined\}/);
  assert.match(appShell, /setSettingsSection\(null\);\s*setSettingsModelsView\(null\);\s*setModelsRefreshKey\(\(key\) => key \+ 1\);/);

  // SettingsPanel forwards the one-shot landing view to ModelsConfig.
  assert.match(settingsPanel, /modelsInitialView\?: "overview" \| "add"/);
  assert.match(settingsPanel, /<ModelsConfig embedded cwd=\{cwd\} initialView=\{modelsInitialView\} onClose=\{onClose\} \/>/);

  // ModelsConfig defaults to the overview when no target is given, lands on the
  // add view when asked, then picks Recommended vs Local once provider lists answer.
  assert.match(modelsConfig, /initialView = "overview"/);
  assert.match(modelsConfig, /useState<ModelsScreen>\(initialView === "add" \? "add" : "overview"\)/);
  assert.match(modelsConfig, /buildProviderCatalogView\(/);
  assert.match(modelsConfig, /defaultAddSegmentForView\(catalog\.recommended\.length > 0\)/);
  assert.match(modelsConfig, /reduceAddFlow\(current, \{ type: "segment", segment \}\)/);
});

test("onboarding itself does not request providers or render auth buttons", async () => {
  const onboarding = await readFile(new URL("./ModelOnboarding.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(onboarding, /\/api\/auth\/providers/);
  assert.doesNotMatch(onboarding, /ProviderIcon|OAuth|api[-_ ]?key/i);
});
