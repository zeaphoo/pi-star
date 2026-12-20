import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { matchRunningSubagent } = await createJiti(import.meta.url).import("./subagent-link.ts");

const child = (id, { description = "Task", profile = "general-purpose", status = "running", created = "2026-01-01T00:00:00.000Z" } = {}) => ({
  id, description, profile, status, created,
});

test("a foreground Agent call links to its active child before the result has a session id", () => {
  const target = matchRunningSubagent(
    "Agent",
    { subagent_type: "Explore", description: "Find parser", prompt: "..." },
    [
      child("done", { description: "Find parser", profile: "Explore", status: "completed" }),
      child("live", { description: "Find parser", profile: "Explore", status: "running" }),
    ],
  );
  assert.deepEqual(target, {
    sessionId: "live",
    description: "Find parser",
    profile: "Explore",
    status: "running",
  });
});

test("the newest matching active child wins, and a profile mismatch does not link", () => {
  const older = child("older", { description: "Same", profile: "explore", created: "2026-01-01T00:00:00.000Z" });
  const newer = child("newer", { description: "Same", profile: "explore", created: "2026-01-02T00:00:00.000Z" });
  assert.equal(matchRunningSubagent("Agent", { subagent_type: "explore", description: "Same" }, [older, newer])?.sessionId, "newer");
  assert.equal(matchRunningSubagent("Agent", { subagent_type: "plan", description: "Same" }, [older, newer]), null);
  assert.equal(matchRunningSubagent("Agent", { subagent_type: "explore", description: "Other" }, [older, newer]), null);
});

test("a name that resolved to another profile still links by its unique description", () => {
  const live = child("live", { description: "Same", profile: "general-purpose" });
  assert.equal(
    matchRunningSubagent("Agent", { subagent_type: "skpdf-helper", description: "Same" }, [live])?.sessionId,
    "live",
  );
  assert.equal(
    matchRunningSubagent("subagent", { description: "Same" }, [live])?.sessionId,
    "live",
  );
});

test("resume and get_subagent_result link only an active child they name", () => {
  const live = child("child-1", { description: "Inspect", profile: "explore" });
  const done = child("child-2", { status: "completed" });
  assert.equal(matchRunningSubagent("Agent", { resume: "child-1", prompt: "next" }, [live])?.sessionId, "child-1");
  assert.equal(matchRunningSubagent("Agent", { resume: "child-2", prompt: "next" }, [done]), null);
  assert.equal(matchRunningSubagent("get_subagent_result", { agent_id: "child-1", wait: true }, [live])?.sessionId, "child-1");
  assert.equal(matchRunningSubagent("get_subagent_result", { agent_id: "child-2", wait: true }, [done]), null);
  // Only subagent tools resolve this way.
  assert.equal(matchRunningSubagent("bash", { description: "Inspect" }, [live]), null);
});
