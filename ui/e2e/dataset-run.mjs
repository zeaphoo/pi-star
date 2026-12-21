// Standalone browser run for dataset previews.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { checkDatasetPreview } from "./dataset.mjs";
import { chromiumOptions, repoRoot, startServer } from "./server.mjs";

const uiRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const root = repoRoot(uiRoot);
const artifacts = join(root, "test-results/e2e");
mkdirSync(artifacts, { recursive: true });
const agentDir = mkdtempSync(join(tmpdir(), "pi-star-dataset-e2e-"));
const project = join(agentDir, "project");
const sessionDir = join(agentDir, "sessions", "e2e");
const sessionId = "e2e-dataset";
const timestamp = "2026-08-23T00:00:00.000Z";
mkdirSync(project);
mkdirSync(sessionDir, { recursive: true });
writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${sessionId}.jsonl`), [
  { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
  { type: "message", id: "user", parentId: null, timestamp, message: { role: "user", content: "E2E dataset" } },
  { type: "message", id: "answer", parentId: "user", timestamp, message: { role: "assistant", content: [{ type: "text", text: "E2E dataset answer" }] } },
].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
writeFileSync(join(project, "orders.csv"), "id,name,total\n1,Ada,10\n2,Bob,20\n3,Cy,30\n");
writeFileSync(join(project, "config.json5"), "{ // demo\n  name: 'demo',\n  items: [{ id: 1, label: 'one' }, { id: 2, label: 'two' }],\n}\n");
writeFileSync(join(project, "events.jsonl"), "{\"id\":1,\"name\":\"a\"}\nnot json\n{\"id\":2,\"extra\":true}\n");

const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
const base = `http://127.0.0.1:${port}`;
let server;
let serverExited;
let serverLog;
let browser;
try {
  ({ child: server, log: serverLog, exit: serverExited } = await startServer({ root, uiRoot, agentDir, port, artifacts }));
  const deadline = Date.now() + 120_000;
  while (true) {
    assert.equal(server.exitCode, null, "server exited before readiness; see test-results/e2e/server.log");
    const response = await fetch(`${base}/api/sessions`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response?.ok) break;
    assert.ok(Date.now() < deadline, "server readiness timed out; see test-results/e2e/server.log");
    await delay(250);
  }
  browser = await chromium.launch(chromiumOptions());
  await checkDatasetPreview({ browser, base, sessionId, artifacts });
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    const forceKill = setTimeout(() => server.kill("SIGKILL"), 10_000);
    await serverExited;
    clearTimeout(forceKill);
  }
  serverLog?.end();
  rmSync(agentDir, { recursive: true, force: true });
}
