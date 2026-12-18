import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  parseWorkspaceDocument,
  readWorkspaceDocument,
  writeWorkspaceSection,
} = await jiti.import("./workspace-state.ts");

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

test("a workspace document keeps known sections and ignores unknown ones", () => {
  const doc = parseWorkspaceDocument({
    version: 1,
    projectKey: "/repo",
    updatedAt: 10,
    sections: {
      terminal: { revision: 2, state: { "/repo": {} } },
      code: { revision: 0, state: {} },
      future: { revision: 9, state: {} },
      broken: { state: {} },
    },
  });
  assert.equal(doc.projectKey, "/repo");
  assert.equal(doc.sections.terminal.revision, 2);
  assert.equal(doc.sections.code.revision, 0);
  assert.equal("future" in doc.sections, false);
  assert.equal("broken" in doc.sections, false);
});

test("a missing project reads as null", async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/workspace-state\?projectKey=%2Frepo/);
    return jsonResponse(404, { error: "Workspace state not found" });
  };
  assert.equal(await readWorkspaceDocument("/repo"), null);
});

test("a stale revision reports a conflict with the current section", async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.baseRevision, 1);
    assert.equal(body.section, "terminal");
    assert.equal(body.createOnly, undefined);
    return jsonResponse(409, {
      error: "conflict",
      code: "conflict",
      current: { revision: 2, state: { "/repo": { tabs: [] } } },
    });
  };
  const result = await writeWorkspaceSection("/repo", "terminal", 1, { "/repo": {} });
  assert.equal(result.ok, false);
  assert.equal(result.conflict, true);
  assert.equal(result.current.revision, 2);
});

test("createOnly is sent for first migration writes", async () => {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.createOnly, true);
    assert.equal(body.baseRevision, 0);
    return jsonResponse(200, { revision: 1 });
  };
  assert.deepEqual(
    await writeWorkspaceSection("/repo", "terminal", 0, { "/repo": {} }, { createOnly: true }),
    { ok: true, revision: 1 },
  );
});

test("a rejected write reports its error without pretending success", async () => {
  globalThis.fetch = async () => jsonResponse(400, { error: "unknown section: nope" });
  const result = await writeWorkspaceSection("/repo", "terminal", 0, {});
  assert.deepEqual(result, { ok: false, conflict: false, error: "unknown section: nope" });
});
