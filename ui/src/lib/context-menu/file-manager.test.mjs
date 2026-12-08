import assert from "node:assert/strict";
import test from "node:test";
import {
  fileManagerTarget,
  loadFileManagerSupport,
  revealApplies,
  revealMenuLabelKey,
} from "./file-manager.js";

test("the desktop shell's platform picks the wording", () => {
  assert.equal(revealMenuLabelKey({ platform: "macos" }), "menu.revealInFinder");
  assert.equal(revealMenuLabelKey({ platform: "windows" }), "menu.revealInExplorer");
  assert.equal(revealMenuLabelKey({ platform: "linux" }), "menu.revealInFileManager");
});

test("a plain browser falls back to the user agent", () => {
  assert.equal(fileManagerTarget({ platform: null, userAgent: "Mozilla/5.0 (Macintosh)" }), "finder");
  assert.equal(fileManagerTarget({ platform: null, userAgent: "Mozilla/5.0 (Windows NT 10.0)" }), "explorer");
  assert.equal(revealMenuLabelKey({ platform: null, userAgent: "Mozilla/5.0 (X11; Linux)" }), "menu.revealInFileManager");
});

test("a remote browser does not offer the reveal action", () => {
  assert.equal(revealApplies({ supported: false, reason: "remote" }), false);
  // A desktop shell or a localhost page keeps it.
  assert.equal(revealApplies({ supported: true, reason: null }), true);
  // An unanswered or failed check keeps the action for a later click to report.
  assert.equal(revealApplies(null), true);
});

test("the support check reads the server's answer", async () => {
  const asked = [];
  const remote = async (url, init) => {
    asked.push([url, init]);
    return { ok: true, json: async () => ({ supported: false, reason: "remote", platform: "linux" }) };
  };
  const info = await loadFileManagerSupport(remote);
  assert.equal(info.supported, false);
  assert.equal(asked[0][0], "/api/open-in-explorer");
  assert.equal(asked[0][1].cache, "no-store");
});

test("a failed support check stays unknown", async () => {
  const failing = async () => {
    throw new Error("offline");
  };
  assert.equal(await loadFileManagerSupport(failing), null);
  const broken = async () => ({ ok: false, json: async () => ({}) });
  assert.equal(await loadFileManagerSupport(broken), null);
});
