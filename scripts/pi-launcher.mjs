/**
 * The `pi` command staged into `pi-runtime/bin`.
 *
 * A packaged runtime is not an npm install, but a `pi` on PATH is how both
 * npm's global install and the bundled runtime are meant to look from a shell:
 * the same command, starting the same `node + pi/dist/bundle/cli.js` that
 * pi-star's standard backend runs. `pi-star` prepends this directory to the
 * child PATH, so a terminal in the UI finds it first.
 *
 * Both shells need their own file: `pi` for POSIX shells (Git Bash included)
 * and `pi.cmd` for cmd.exe and PowerShell. npm writes the same pair.
 */

/** @param {NodeJS.Platform | string} platform */
export function launcherFiles(platform) {
  const node = platform === "win32" ? "node.exe" : "node";
  const posix = [
    "#!/bin/sh",
    "# pi from the runtime this directory belongs to.",
    'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
    `exec "$here/../${node}" "$here/../pi/dist/bundle/cli.js" "$@"`,
    "",
  ].join("\n");

  /** @type {{ name: string, content: string, mode: number | null }[]} */
  const files = [{ name: "pi", content: posix, mode: 0o755 }];
  if (platform === "win32") {
    files.push({
      name: "pi.cmd",
      content: [
        "@echo off",
        "setlocal",
        `"%~dp0..\\${node}" "%~dp0..\\pi\\dist\\bundle\\cli.js" %*`,
        "",
      ].join("\r\n"),
      mode: null,
    });
  }

  // The runtime's Node is one file beside `bin/`, so it is not on PATH by name
  // and a panel could not run `node` on a machine without its own. A forwarder
  // costs a few bytes; copying the 80 MB binary into `bin/` would cost the
  // installer twice that much compressed.
  files.push({
    name: "node",
    content: [
      "#!/bin/sh",
      "# Node from the runtime this directory belongs to.",
      'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
      `exec "$here/../${node}" "$@"`,
      "",
    ].join("\n"),
    mode: 0o755,
  });
  if (platform === "win32") {
    files.push({
      name: "node.cmd",
      content: ["@echo off", "setlocal", `"%~dp0..\\${node}" %*`, ""].join("\r\n"),
      mode: null,
    });
  }
  return files;
}
