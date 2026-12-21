import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

test("空新会话页用模型列表状态决定隐藏输入框、显示引导或保留原有输入框", () => {
  assert.match(chatWindow, /import \{ ModelOnboarding \} from "\.\/ModelOnboarding"/);
  assert.match(chatWindow, /import \{ newSessionModelView \} from "@\/lib\/model-onboarding"/);
  assert.match(chatWindow, /\bmodelsListed\b/);
  assert.match(chatWindow, /const modelView = newSessionModelView\(\{[\s\S]*?isEmptyNew,[\s\S]*?canOpenSettings: Boolean\(onOpenSettings\),[\s\S]*?modelsListed,[\s\S]*?modelCount: modelList\.length,[\s\S]*?modelError,[\s\S]*?missingCwd,/);
  assert.match(chatWindow, /modelView === "onboarding" \? \([\s\S]*?<ModelOnboarding onOpenModels=\{\(\) => onOpenSettings\?\.\("models"\)\} \/>/);
  assert.match(chatWindow, /\) : modelView === "checking" \? null : \(\s*<ChatInput/);
});

test("无项目占位页无模型时显示引导，其他状态保留选择项目提示", () => {
  assert.match(appShell, /import \{ ModelOnboarding, useNoModelsAvailable \} from "\.\/ModelOnboarding"/);
  assert.match(appShell, /const noModelsAvailable = useNoModelsAvailable\(showPlaceholder && !activeCwd, modelsRefreshKey\)/);
  assert.match(appShell, /\) : noModelsAvailable \? \([\s\S]*?className="model-onboarding-page"[\s\S]*?<ModelOnboarding onOpenModels=\{\(\) => openSettingsSection\("models"\)\} \/>/);
  assert.match(appShell, /\) : \([\s\S]*?translate\("workspace\.getStarted"\)[\s\S]*?translate\("workspace\.selectProject"\)/);
  assert.doesNotMatch(appShell, /workspace\.addModels/);
});
