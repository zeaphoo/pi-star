// Focused browser run for the in-place editor. The full suite starts the same
// server and fixtures; this script keeps the editor checks runnable on their
// own while the older pagination/appearance checks are being stabilized.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { checkFileEditor, checkFileEditorFallback, checkTouchFileEditor } from "./file-editor.mjs";
import { chromiumOptions, repoRoot, startServer } from "./server.mjs";

const uiRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const root = repoRoot(uiRoot);
const artifacts = join(root, "test-results/e2e");
mkdirSync(artifacts, { recursive: true });

const agentDir = mkdtempSync(join(tmpdir(), "pi-star-file-editor-e2e-"));
const project = join(agentDir, "project");
const sessionDir = join(agentDir, "sessions", "e2e");
const sessionId = "e2e-file-editor";
const timestamp = "2026-08-23T00:00:00.000Z";
mkdirSync(project);
mkdirSync(sessionDir, { recursive: true });
writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${sessionId}.jsonl`), [
  { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
  { type: "message", id: "user", parentId: null, timestamp, message: { role: "user", content: "E2E file editor" } },
  { type: "message", id: "answer", parentId: "user", timestamp, message: { role: "assistant", content: [{ type: "text", text: "E2E file editor answer" }] } },
].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
writeFileSync(join(project, "edit.ts"), "export const answer = 41;\n");
writeFileSync(join(project, "large.txt"), "large line\n".repeat(110_000));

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
  await checkFileEditor({ browser, base, project, sessionId, artifacts });
  await checkFileEditorFallback({ browser, base, project, sessionId, artifacts });
  await checkTouchFileEditor({ browser, base, project, sessionId, artifacts });
  console.log("PASS: in-place editor browser checks");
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
