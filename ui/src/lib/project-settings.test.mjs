import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  PROJECT_COLOR_IDS,
  applyProjectAppearancePatch,
  cleanAppearancePatch,
  normalizeProjectEntry,
  parseProjectSettingsDocument,
  patchProjectSettings,
  projectColorOfSettings,
  projectNameOfSettings,
} = await jiti.import("./project-settings.ts");

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

test("a project settings document keeps known appearance fields only", () => {
  const doc = parseProjectSettingsDocument({
    version: 1,
    revision: 4,
    projects: {
      "/repo": {
        appearance: { name: "  Frontend  ", color: "blue", future: 1 },
        updatedAt: 10,
        future: { x: 1 },
      },
      "/bad": { appearance: { name: "x", color: "#ff0000" } },
    },
  });
  assert.equal(doc.revision, 4);
  assert.equal(projectNameOfSettings(doc.projects, "/repo"), "Frontend");
  assert.equal(projectColorOfSettings(doc.projects, "/repo"), "blue");
  assert.equal(doc.projects["/bad"].appearance.color, undefined);
});

test("an appearance patch applies optimistic name and color changes and clears nulls", () => {
  let projects = applyProjectAppearancePatch({}, "/repo", { appearance: { name: "Frontend", color: "teal" } });
  assert.deepEqual(projects["/repo"].appearance, { name: "Frontend", color: "teal" });
  projects = applyProjectAppearancePatch(projects, "/repo", { appearance: { color: "red" } });
  assert.deepEqual(projects["/repo"].appearance, { name: "Frontend", color: "red" });
  projects = applyProjectAppearancePatch(projects, "/repo", { appearance: { name: null, color: null } });
  assert.equal(projects["/repo"].appearance, undefined);
});

test("invalid colors and unknown fields are rejected by the patch cleaner", () => {
  assert.equal(cleanAppearancePatch({ color: "#ff0000" }), null);
  assert.deepEqual(cleanAppearancePatch({ color: "blue" }), { appearance: { color: "blue" } });
  assert.deepEqual(cleanAppearancePatch({ name: "  Frontend " }), { appearance: { name: "Frontend" } });
  assert.deepEqual(cleanAppearancePatch({ name: null }), { appearance: { name: null } });
  assert.equal(normalizeProjectEntry({ appearance: { color: "blue" } }).appearance.color, "blue");
});

test("PATCH sends only the appearance fields and returns the saved entry", async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/project-settings");
    assert.equal(init.method, "PATCH");
    const body = JSON.parse(init.body);
    assert.deepEqual(body, { projectKey: "/repo", patch: { appearance: { color: "blue" } } });
    return jsonResponse(200, {
      revision: 3,
      settings: { appearance: { name: "Frontend", color: "blue" }, updatedAt: 5 },
    });
  };
  const result = await patchProjectSettings("/repo", { appearance: { color: "blue" } });
  assert.equal(result.ok, true);
  assert.equal(result.revision, 3);
  assert.deepEqual(result.settings.appearance, { name: "Frontend", color: "blue" });
});

test("a refused PATCH reports the error", async () => {
  globalThis.fetch = async () => jsonResponse(400, { error: "unknown project color: not-a-color" });
  const result = await patchProjectSettings("/repo", { appearance: { color: "red" } });
  assert.deepEqual(result, { ok: false, error: "unknown project color: not-a-color" });
});


test("the terminal-style palette has fifteen distinct ids plus Default and accepts every one", () => {
  assert.equal(PROJECT_COLOR_IDS.length, 15);
  assert.equal(new Set(PROJECT_COLOR_IDS).size, 15);
  for (const id of PROJECT_COLOR_IDS) {
    assert.deepEqual(cleanAppearancePatch({ color: id }), { appearance: { color: id } });
  }
  // Ids stored before the palette grew keep working.
  for (const legacy of ["blue", "green", "orange", "purple", "pink", "teal", "red", "gray"]) {
    assert.ok(PROJECT_COLOR_IDS.includes(legacy), legacy);
  }
});
