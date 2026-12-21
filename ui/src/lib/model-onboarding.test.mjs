import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });
const {
  showsModelOnboarding,
  newSessionModelView,
  modelsResponseHasNoModels,
} = await jiti.import("./model-onboarding.ts");

const empty = {
  modelsListed: true,
  modelCount: 0,
  modelError: null,
  missingCwd: null,
};

test("无模型仅在列表成功返回空且没有错误或目录缺失时成立", () => {
  assert.equal(showsModelOnboarding(empty), true);
  assert.equal(showsModelOnboarding({ ...empty, modelsListed: false }), false);
  assert.equal(showsModelOnboarding({ ...empty, modelCount: 1 }), false);
  assert.equal(showsModelOnboarding({ ...empty, modelError: "Models could not be loaded" }), false);
  assert.equal(showsModelOnboarding({ ...empty, missingCwd: "/gone" }), false);
});

test("空新会话页在加载中隐藏，确认无模型显示引导，出错保留输入框", () => {
  const base = { isEmptyNew: true, canOpenSettings: true };
  assert.equal(newSessionModelView({ ...base, ...empty, modelsListed: false, modelCount: 0 }), "checking");
  assert.equal(newSessionModelView({ ...base, ...empty }), "onboarding");
  assert.equal(newSessionModelView({ ...base, ...empty, modelCount: 1 }), "composer");
  assert.equal(newSessionModelView({ ...base, ...empty, modelError: "HTTP 500" }), "composer");
  assert.equal(newSessionModelView({ ...base, ...empty, missingCwd: "/gone" }), "composer");
  assert.equal(newSessionModelView({ ...base, ...empty, canOpenSettings: false }), "composer");
  assert.equal(newSessionModelView({ ...base, ...empty, isEmptyNew: false }), "composer");
});

test("无项目页判定不把错误、缺失或非数组响应当成无模型", () => {
  assert.equal(modelsResponseHasNoModels({ modelList: [] }), true);
  assert.equal(modelsResponseHasNoModels({ modelList: [{ id: "m" }] }), false);
  assert.equal(modelsResponseHasNoModels({ modelList: [], modelError: "bad models.json" }), false);
  assert.equal(modelsResponseHasNoModels({ modelList: [], modelError: "" }), true);
  assert.equal(modelsResponseHasNoModels({}), false);
  assert.equal(modelsResponseHasNoModels({ modelList: null }), false);
  assert.equal(modelsResponseHasNoModels(null), false);
  assert.equal(modelsResponseHasNoModels(undefined), false);
});
