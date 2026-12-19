import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  canDeleteSubagent,
  getAgentsBadge,
  getFoldedMoreAgentsBadge,
  getSessionFamily,
  isActiveSubagentStatus,
  isRunningSubagent,
  listSessionFamilies,
} = await createJiti(import.meta.url).import("./session-family.ts");

function session(id, modified, relation) {
  return {
    path: `/tmp/${id}.jsonl`,
    id,
    cwd: "/tmp",
    created: modified,
    modified,
    messageCount: 1,
    firstMessage: id,
    ...(relation ? { relation } : {}),
  };
}

test("groups nested subagents under their main session and uses family activity for sorting", () => {
  const main = session("main", "2026-01-01T00:00:00.000Z");
  const child = session("child", "2026-01-04T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: "Explore", status: "completed",
  });
  const grandchild = session("grandchild", "2026-01-03T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "child", profile: "review", description: "Review", status: "running",
  });
  const newerRoot = session("newer-root", "2026-01-02T00:00:00.000Z");

  const families = listSessionFamilies([main, child, grandchild, newerRoot]);
  assert.deepEqual(families.map((family) => family.root.id), ["main", "newer-root"]);
  assert.deepEqual(families[0].subagents.map((item) => item.id), ["child", "grandchild"]);
  assert.equal(getSessionFamily([main, child, grandchild], "grandchild")?.root.id, "main");
});

test("does not promote orphaned or cyclic subagent metadata into the main session list", () => {
  const orphan = session("orphan", "2026-01-03T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "missing", profile: "explore", description: "Explore", status: "interrupted",
  });
  const a = session("a", "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "b", profile: "a", description: "A", status: "interrupted",
  });
  const b = session("b", "2026-01-02T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "a", profile: "b", description: "B", status: "interrupted",
  });

  assert.deepEqual(listSessionFamilies([orphan, a, b]), []);
  assert.equal(getSessionFamily([orphan, a, b], "orphan"), null);
});

test("a fork is a family of its own, and its subagents fold into it, not into its origin", () => {
  const origin = session("origin", "2026-01-01T00:00:00.000Z");
  const fork = session("fork", "2026-01-01T00:00:00.000Z", { kind: "fork", originSessionId: "origin" });
  const forkAgent = session("fork-agent", "2026-01-02T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "fork", profile: "explore", description: "Explore", status: "completed",
  });

  const families = listSessionFamilies([fork, origin, forkAgent]);
  assert.deepEqual(families.map((family) => family.root.id), ["fork", "origin"]);
  assert.deepEqual(families[0].subagents.map((item) => item.id), ["fork-agent"]);
  assert.deepEqual(families[1].subagents, []);
  assert.equal(getSessionFamily([fork, origin, forkAgent], "fork-agent")?.root.id, "fork");
});

test("the Agents badge counts running subagents while any runs, else all of them", () => {
  const subagents = ["a", "b", "c"].map((id) => session(id, "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: id, status: "completed",
  }));

  assert.deepEqual(getAgentsBadge(subagents, new Set()), { count: 3, running: false });
  // The main session and other families' runs do not count.
  assert.deepEqual(getAgentsBadge(subagents, new Set(["main", "elsewhere"])), { count: 3, running: false });
  assert.deepEqual(getAgentsBadge(subagents, new Set(["b"])), { count: 1, running: true });
  assert.deepEqual(getAgentsBadge(subagents, new Set(["a", "c", "main"])), { count: 2, running: true });
});

test("a subagent stays live from its persisted active status while the running poll misses it", () => {
  const child = (id, status) => session(id, "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: id, status,
  });
  assert.equal(isActiveSubagentStatus("starting"), true);
  assert.equal(isActiveSubagentStatus("queued"), true);
  assert.equal(isActiveSubagentStatus("running"), true);
  assert.equal(isActiveSubagentStatus("completed"), false);
  assert.equal(isActiveSubagentStatus("failed"), false);
  assert.equal(isRunningSubagent(child("a", "running"), new Set()), true);
  assert.equal(isRunningSubagent(child("b", "completed"), new Set(["b"])), true);
  assert.equal(isRunningSubagent(child("c", "completed"), new Set()), false);
  assert.equal(isRunningSubagent(null, new Set(["c"])), false);
});

test("the Agents badge counts subagents whose persisted status is active even without a live id", () => {
  const subagent = (id, status) => session(id, "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: id, status,
  });
  const subagents = [
    subagent("a", "running"),
    subagent("b", "queued"),
    subagent("c", "starting"),
    subagent("d", "completed"),
  ];

  // A standard PI child runs in its own process, so the server's running poll
  // can miss it while its session file still says running.
  assert.deepEqual(getAgentsBadge(subagents, new Set()), { count: 3, running: true });
  assert.deepEqual(getAgentsBadge(subagents, new Set(["d"])), { count: 4, running: true });
  assert.deepEqual(getAgentsBadge([subagent("e", "failed"), subagent("f", "aborted")], new Set()), { count: 2, running: false });
});

test("a folded More button carries the Agents badge only while subagents run", () => {
  assert.deepEqual(getFoldedMoreAgentsBadge({ count: 2, running: true }, false), { count: 2, running: true });
  // An open More menu shows the Agents button itself; idle subagents and no family mark nothing.
  assert.equal(getFoldedMoreAgentsBadge({ count: 2, running: true }, true), null);
  assert.equal(getFoldedMoreAgentsBadge({ count: 3, running: false }, false), null);
  assert.equal(getFoldedMoreAgentsBadge(null, false), null);
});

test("only a settled subagent is deletable, and never while it runs", () => {
  const subagent = (status) => session("child", "2026-01-01T00:00:00.000Z", {
    kind: "subagent", parentSessionId: "main", profile: "explore", description: "Explore", status,
  });
  for (const status of ["completed", "failed", "aborted", "interrupted"]) {
    assert.equal(canDeleteSubagent(subagent(status), new Set()), true, status);
  }
  for (const status of ["starting", "queued", "running"]) {
    assert.equal(canDeleteSubagent(subagent(status), new Set()), false, status);
  }
  // The running poll wins over a stale settled status in the catalog.
  assert.equal(canDeleteSubagent(subagent("completed"), new Set(["child"])), false);
  // A main session is the sidebar's to delete, not the Agents panel's.
  assert.equal(canDeleteSubagent(session("main", "2026-01-01T00:00:00.000Z"), new Set()), false);
  assert.equal(canDeleteSubagent(session("main", "2026-01-01T00:00:00.000Z", { kind: "fork" }), new Set()), false);
});
