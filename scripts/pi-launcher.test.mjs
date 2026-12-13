import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { launcherFiles } from "./pi-launcher.mjs";

function stage(platform) {
  const root = mkdtempSync(join(tmpdir(), "pi-launcher-"));
  // A runtime shaped like the staged one, with stand-in binaries that report
  // their arguments: the launchers only have to reach them.
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "pi/dist/bundle"), { recursive: true });
  for (const node of ["node", "node.exe"]) {
    writeFileSync(join(root, node), '#!/bin/sh\nprintf \'%s \' "$@"\nprintf "\\n"\n');
    chmodSync(join(root, node), 0o755);
  }
  writeFileSync(join(root, "pi/dist/bundle/cli.js"), "");
  for (const file of launcherFiles(platform)) {
    writeFileSync(join(root, "bin", file.name), file.content);
    if (file.mode !== null) chmodSync(join(root, "bin", file.name), file.mode);
  }
  return root;
}

test("a POSIX runtime gets an executable pi script and a node forwarder", () => {
  const files = launcherFiles("linux");
  assert.deepEqual(files.map((file) => file.name), ["pi", "node"]);
  for (const file of files) {
    assert.equal(file.mode, 0o755);
    assert.match(file.content, /^#!\/bin\/sh\n/);
    assert.match(file.content, /\/\.\.\/node"/);
  }
});

test("Windows gets pi for Git Bash and pi.cmd for cmd.exe", () => {
  const files = launcherFiles("win32");
  assert.deepEqual(
    files.map((file) => file.name),
    ["pi", "pi.cmd", "node", "node.cmd"],
  );
  const [sh, cmd] = files;
  assert.match(sh.content, /\/\.\.\/node\.exe"/);
  assert.ok(!/[^\r]\n/.test(cmd.content), "cmd.exe wants CRLF line endings");
  assert.match(cmd.content, /"%~dp0\.\.\\node\.exe" "%~dp0\.\.\\pi\\dist\\bundle\\cli\.js" %\*/);
  const nodeCmd = files[3];
  assert.ok(!/[^\r]\n/.test(nodeCmd.content), "cmd.exe wants CRLF line endings");
  assert.match(nodeCmd.content, /"%~dp0\.\.\\node\.exe" %\*/);
});

test("the pi script runs the sibling node and CLI from any directory", () => {
  const root = stage("linux");
  try {
    const result = spawnSync("/bin/sh", [join(root, "bin", "pi"), "--version"], {
      cwd: tmpdir(),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const [script, flag] = result.stdout.trim().split(/\s+/);
    assert.equal(resolve(script), join(root, "pi/dist/bundle/cli.js"));
    assert.equal(flag, "--version");

    // The node forwarder reaches the runtime's own node, arguments intact,
    // from a directory that has no node of its own.
    const node = spawnSync("/bin/sh", [join(root, "bin", "node"), "--version"], {
      cwd: tmpdir(),
      encoding: "utf8",
      env: { ...process.env, PATH: "/usr/bin:/bin" },
    });
    assert.equal(node.status, 0, node.stderr);
    assert.equal(node.stdout.trim(), "--version");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
