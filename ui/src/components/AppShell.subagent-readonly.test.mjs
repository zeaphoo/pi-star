import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

test("selecting a subagent opens its read-only dialog over the parent instead of the main chat", () => {
  const select = source.slice(
    source.indexOf("const handleSelectSession = useCallback"),
    source.indexOf("const handleNewSession = useCallback"),
  );
  assert.match(select, /if \(isHiddenRelation\(session\.relation\)\)/);
  assert.match(select, /openSubagentDialog\(session\.id, relation\.description \|\| relation\.profile \|\| sessionTitle\(session\)\)/);
  assert.match(select, /const parent = sessionCatalogRef\.current\.find\(\(entry\) => entry\.id === relation\.parentSessionId\)/);
  assert.match(select, /target = parent/);
  assert.match(select, /setSelectedSession\(target\)/);
  assert.match(select, /router\.replace\(`\?session=\$\{encodeURIComponent\(target\.id\)\}\$\{viewParam\}`/);
});

test("opening a subagent from its parent keeps the transcript dialog open", () => {
  const effect = source.slice(
    source.indexOf("const [subagentDialog, setSubagentDialog]"),
    source.indexOf("const [liveArtifacts"),
  );
  assert.match(effect, /getSessionFamily\(sessionsWithSelection, selectedSession\.id\)/);
  assert.match(effect, /family\?\.subagents\.some\(\(child\) => child\.id === current\.sessionId\) \? current : null/);
  assert.doesNotMatch(effect, /setSubagentDialog\(null\)/);
});
