import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { mergeCatalogRow } = await jiti.import("./session-catalog-helpers.ts");

function row(overrides = {}) {
  return {
    path: "/s.jsonl", id: "s1", cwd: "/p", created: "2026-01-01", modified: "2026-01-02",
    messageCount: 0, firstMessage: "", transient: false, ...overrides,
  };
}

test("a hydrated row clears the pending marker the first paint set", () => {
  // The catalogue omits detailsPending once details arrive, so a plain spread
  // would leave the selected session marked pending forever.
  const pending = row({ detailsPending: true, messageCount: 0, firstMessage: "" });
  const hydrated = row({ messageCount: 12, firstMessage: "real first message" });
  const merged = mergeCatalogRow(pending, hydrated);
  assert.equal(merged.detailsPending, undefined);
  assert.equal(merged.messageCount, 12);
  assert.equal(merged.firstMessage, "real first message");
});

test("a summary refresh keeps the details a full listing already loaded", () => {
  const hydrated = row({
    name: "Named",
    messageCount: 12,
    firstMessage: "real first message",
    relation: { kind: "subagent", parentSessionId: "p1" },
  });
  const summary = row({ detailsPending: true, messageCount: 0, firstMessage: "" });
  const merged = mergeCatalogRow(hydrated, summary);
  assert.equal(merged.detailsPending, true);
  assert.equal(merged.name, "Named");
  assert.equal(merged.messageCount, 12);
  assert.equal(merged.firstMessage, "real first message");
  assert.deepEqual(merged.relation, hydrated.relation);
});

test("dropped optional keys are cleared, not inherited", () => {
  const current = row({
    relation: { kind: "fork" },
    branch: "feature/x",
    isWorktree: true,
  });
  const merged = mergeCatalogRow(current, row());
  assert.equal(merged.relation, undefined);
  assert.equal(merged.branch, undefined);
  assert.equal(merged.isWorktree, undefined);
});

test("a locally applied title survives until the catalogue carries it", () => {
  // AppShell writes an auto-generated name onto the selected session before the
  // next listing has picked it up off disk.
  const named = row({ name: "auto-generated title" });
  const merged = mergeCatalogRow(named, row());
  assert.equal(merged.name, "auto-generated title");
  // ...and the catalogue wins once it does carry one.
  assert.equal(mergeCatalogRow(named, row({ name: "renamed on disk" })).name, "renamed on disk");
});

test("values the catalogue does carry always win", () => {
  const merged = mergeCatalogRow(row({ modified: "2026-01-02", messageCount: 1 }), row({ modified: "2026-06-01", messageCount: 99, relation: { kind: "subagent", parentSessionId: "p1" } }));
  assert.equal(merged.modified, "2026-06-01");
  assert.equal(merged.messageCount, 99);
  assert.deepEqual(merged.relation, { kind: "subagent", parentSessionId: "p1" });
});

test("a persisted row clears the transient flag of a fresh session", () => {
  // After a fresh session's first run the sidebar's reload carries its file on
  // disk; that row is what turns on title generation for the selected session.
  const merged = mergeCatalogRow(row({ transient: true, path: "" }), row({ messageCount: 2 }));
  assert.equal(merged.transient, false);
  assert.equal(merged.path, "/s.jsonl");
});

test("a scan that raced the first message keeps the composer's title", () => {
  // pi's prompt ack arrives before the user entry hits the JSONL: the details
  // scan of the header-only file comes back complete but empty.
  const optimistic = row({ messageCount: 1, firstMessage: "typed first message", transient: true });
  const raced = row({ messageCount: 0, firstMessage: "(no messages)" });
  const merged = mergeCatalogRow(optimistic, raced);
  assert.equal(merged.firstMessage, "typed first message");
  assert.equal(merged.messageCount, 1);
  assert.equal(merged.transient, false);
  assert.equal(merged.path, "/s.jsonl");
});

test("an empty details row never clears a title a full listing already loaded", () => {
  const hydrated = row({ messageCount: 12, firstMessage: "real first message" });
  const empty = row({ messageCount: 0, firstMessage: "(no messages)", detailsPending: true });
  const merged = mergeCatalogRow(hydrated, empty);
  assert.equal(merged.firstMessage, "real first message");
  assert.equal(merged.messageCount, 12);
});

test("the placeholder firstMessage is not treated as a title over a real one", () => {
  const current = row({ messageCount: 3, firstMessage: "real title" });
  const placeholder = row({ messageCount: 3, firstMessage: "(no messages)" });
  assert.equal(mergeCatalogRow(current, placeholder).firstMessage, "real title");
  // A real title from the catalogue still replaces a placeholder.
  assert.equal(mergeCatalogRow(row({ messageCount: 3, firstMessage: "(no messages)" }), current).firstMessage, "real title");
});
