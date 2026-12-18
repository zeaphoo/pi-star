// Starts the pi-star binary for the browser suites. pi-web's runner spawned
// `next dev`/`next start`; pi-star serves the already-built `ui/dist` itself.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, statSync } from "node:fs";
import { join } from "node:path";

/** The repository root that holds `target/` and `ui/`. */
export function repoRoot(uiRoot) {
  return join(uiRoot, "..");
}

/** Playwright launch options; `PI_STAR_CHROMIUM` points at a system browser. */
export function chromiumOptions() {
  return {
    ...(process.env.PI_STAR_CHROMIUM ? { executablePath: process.env.PI_STAR_CHROMIUM } : {}),
    args: ["--no-sandbox"],
  };
}

export function resolveServerBinary(root) {
  if (process.env.PI_STAR_BIN) {
    assert.ok(existsSync(process.env.PI_STAR_BIN), `PI_STAR_BIN is not a file: ${process.env.PI_STAR_BIN}`);
    return process.env.PI_STAR_BIN;
  }
  const candidates = [join(root, "target/release/pi-star"), join(root, "target/debug/pi-star")]
    .filter((candidate) => existsSync(candidate));
  assert.ok(candidates.length > 0, `pi-star binary not found (tried target/release and target/debug); run cargo build first`);
  // The newest build wins. A release binary from months ago used to shadow a
  // debug build made a minute ago, and the suite then tested the old routes —
  // which reads as an unrelated product failure.
  const binary = candidates.reduce((newest, candidate) =>
    statSync(candidate).mtimeMs > statSync(newest).mtimeMs ? candidate : newest);
  console.log(`server binary: ${binary}`);
  return binary;
}

/**
 * Spawns pi-star on `port` with the fixture agent directory and waits for
 * `/api/sessions`. Returns the child, its log stream, and its exit promise.
 */
export async function startServer({ root, uiRoot, agentDir, port, artifacts, env = {} }) {
  const binary = resolveServerBinary(root);
  const log = createWriteStream(join(artifacts, "server.log"));
  const child = spawn(binary, [
    "--hostname", "127.0.0.1",
    "--port", String(port),
    "--ui-dir", join(uiRoot, "dist"),
    "--agent-dir", agentDir,
    "--data-dir", join(artifacts, "pi-star-data"),
    "--no-open",
  ], {
    cwd: root,
    env: {
      ...process.env,
      PI_WEB_PASSWORD: "",
      // The browser suites must not depend on the release feed; the remote
      // feed is covered by the Rust integration test.
      PI_STAR_SKIP_VERSION_CHECK: "1",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const exit = once(child, "exit");
  return { child, log, exit, binary };
}
