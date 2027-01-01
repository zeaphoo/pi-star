#!/usr/bin/env node
/**
 * Stage the bundled `pi` runtime used by desktop installers.
 *
 * Layout:
 *   app/pi-runtime/
 *     node(.exe)             official Node.js runtime
 *     pi/                    @earendil-works/pi-coding-agent + prod deps
 *     agent-extension/       pi-star's host extension (index.js, subagent.js)
 *     python/                CPython + pip (python-build-standalone)
 *     bin/                   pi + node forwarders, fd, ripgrep, fodelta, just
 *     tool-licenses/         fd/ripgrep/fodelta/just license files
 *     pi-runtime.json        pinned versions / target
 *     NODE-LICENSE, PI-NOTICE, TOOLS-NOTICE.txt
 *
 * The result is gitignored and consumed by scripts/package-*.sh through
 * Tauri's `bundle.resources` injection.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { launcherFiles } from "./pi-launcher.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pins = JSON.parse(readFileSync(join(root, "packaging/pi-runtime.json"), "utf8"));

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const outDir = resolve(arg("out", join(root, "app/pi-runtime")));
const platform = arg("platform", process.platform);
const arch = arg("arch", process.arch);
const force = process.argv.includes("--force");
const nodeVersion = arg("node-version", pins.node);
const piVersion = arg("pi-version", pins.pi);
const pythonVersion = arg("python-version", pins.python || "");
const pythonBuild = arg("python-build", pins.pythonBuild || "");
const fdVersion = arg("fd-version", pins.fd);
const ripgrepVersion = arg("ripgrep-version", pins.ripgrep);
const fodeltaVersion = arg("fodelta-version", pins.fodelta || "");
const justVersion = arg("just-version", pins.just || "");
const minGit = arg("min-git", pins.minGit || "");
const minGitTag = arg("min-git-tag", pins.minGitTag || `v${minGit}.windows.1`);
const localNode = arg("node", process.env.PI_RUNTIME_NODE || "");
const localPiDir = arg("pi-dir", process.env.PI_RUNTIME_PI_DIR || "");
const localPythonDir = arg("python-dir", process.env.PI_RUNTIME_PYTHON_DIR || "");
const localFodelta = arg("fodelta", process.env.PI_RUNTIME_FODELTA || "");

// A local input that lives inside the output is the output: staging clears its
// destination first, so `--pi-dir app/pi-runtime/pi` deletes the very tree it
// was asked to copy from.
for (const [flag, dir] of [["--node", localNode], ["--pi-dir", localPiDir], ["--python-dir", localPythonDir], ["--fodelta", localFodelta]]) {
  if (!dir) continue;
  const resolved = resolve(dir);
  if (resolved === outDir || resolved.startsWith(outDir + sep)) {
    throw new Error(`${flag} ${dir} is inside the output directory; point it at the source copy, not at ${outDir}`);
  }
}

if (!["linux", "darwin", "win32"].includes(platform)) {
  throw new Error(`unsupported platform: ${platform}`);
}
if (!["x64", "arm64"].includes(arch)) {
  throw new Error(`unsupported arch: ${arch}`);
}

const metaPath = join(outDir, "pi-runtime.json");
const required = [
  join(outDir, platform === "win32" ? "node.exe" : "node"),
  join(outDir, "pi/package.json"),
  join(outDir, "pi/dist/bundle/cli.js"),
  join(outDir, "agent-extension/index.js"),
  join(outDir, "agent-extension/subagent.js"),
  join(outDir, "agent-extension/subagent-child.js"),
  join(outDir, "bin", binName("fd")),
  join(outDir, "bin", binName("rg")),
  join(outDir, "bin", binName("fodelta")),
  join(outDir, "bin", binName("just")),
  join(outDir, "bin", "node"),
  join(outDir, "bin", "pi"),
  join(outDir, pythonInterpreter()),
  join(outDir, "python/PYTHON-VERSION"),
  join(outDir, "TOOLS-NOTICE.txt"),
];
if (platform === "win32") {
  required.push(join(outDir, "bin", "pi.cmd"));
  required.push(join(outDir, "bin", "node.cmd"));
  required.push(join(outDir, "git/usr/bin/bash.exe"));
  required.push(join(outDir, "git/cmd/git.exe"));
}

function currentMeta() {
  try {
    return JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    return null;
  }
}

const meta = currentMeta();
const fresh =
  meta &&
  meta.node === nodeVersion &&
  meta.pi === piVersion &&
  meta.python === pythonVersion &&
  meta.pythonBuild === pythonBuild &&
  meta.fd === fdVersion &&
  meta.rg === ripgrepVersion &&
  meta.fodelta === fodeltaVersion &&
  meta.just === justVersion &&
  meta.platform === platform &&
  meta.arch === arch &&
  (platform === "win32" ? meta.git === minGit : !meta.git);
if (!force && fresh && required.every(existsSync)) {
  console.log(`pi runtime already prepared: ${outDir} (node ${nodeVersion}, pi ${piVersion}, ${platform}/${arch})`);
  process.exit(0);
}

function npmCommand() {
  return platform === "win32" ? "npm.cmd" : "npm";
}

function runNpm(args, cwd) {
  const result = spawnSync(npmCommand(), args, {
    cwd,
    stdio: "inherit",
    shell: platform === "win32",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(" ")} failed with status ${result.status}`);
  }
}

function pathArg(value) {
  return process.platform === "win32" ? value.replace(/\\/g, "/") : value;
}

function isGnuTar() {
  try {
    return execFileSync("tar", ["--version"], { encoding: "utf8" }).includes("GNU tar");
  } catch {
    return false;
  }
}

function extract(archive, dest) {
  mkdirSync(dest, { recursive: true });
  const args = [];
  // GNU tar on Git Bash treats `D:` in a Windows path as a remote host.
  if (process.platform === "win32" && isGnuTar()) {
    args.push("--force-local");
  }
  args.push("-xf", pathArg(archive), "-C", pathArg(dest));
  execFileSync("tar", args, { stdio: "inherit" });
}

function extractZip(archive, dest) {
  mkdirSync(dest, { recursive: true });
  if (process.platform === "win32") {
    // Windows has PowerShell in every supported image; Expand-Archive handles
    // zip files without the GNU tar drive-letter ambiguity.
    const quote = (value) => value.replace(/'/g, "''");
    const script = `Expand-Archive -LiteralPath '${quote(pathArg(archive))}' -DestinationPath '${quote(pathArg(dest))}' -Force`;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "inherit" });
  } else {
    execFileSync("unzip", ["-q", archive, "-d", dest], { stdio: "inherit" });
  }
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) {
      const found = findFile(path, name);
      if (found) return found;
    }
  }
  return null;
}

function binName(name) {
  return platform === "win32" ? `${name}.exe` : name;
}

/**
 * Rewrite a copied tree's symlinks so they resolve inside the copy.
 *
 * `cpSync` resolves a symlink's target and writes it back as an absolute path
 * in the *source* tree, which would freeze the staging directory into the
 * bundle: pi's interpreter must resolve under `pi-runtime/python` wherever the
 * installer puts it (an AppImage mount, a .app, Program Files).
 */
function relativiseSymlinks(dir, sourceRoot) {
  // Resolve symlinked work dirs (a target symlink outside the checkout, for
  // instance) so copied links that point back at the staging tree are still
  // recognized as internal and rewritten relatively.
  const source = realpathSync(resolve(sourceRoot));
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (lstatSync(path).isSymbolicLink()) {
        const target = readlinkSync(path);
        const absolute = isAbsolute(target) ? resolve(target) : resolve(current, target);
        const inside = absolute.startsWith(source + sep)
          ? join(dir, relative(source, absolute))
          : absolute;
        const link = relative(current, inside) || ".";
        try {
          rmSync(path);
          symlinkSync(link, path);
        } catch (error) {
          throw new Error(`cannot rewrite the symlink ${path}: ${error instanceof Error ? error.message : String(error)}`);
        }
        continue;
      }
      if (entry.isDirectory()) walk(path);
    }
  };
  if (platform === "win32") return;
  walk(dir);
}

/** The interpreter as it sits inside `pi-runtime/`. */
function pythonInterpreter() {
  return platform === "win32" ? "python/python.exe" : "python/bin/python3";
}

// python-build-standalone's target triples for the platforms we ship.
function pythonTarget() {
  const archStr = arch === "arm64" ? "aarch64" : "x86_64";
  if (platform === "darwin") return `${archStr}-apple-darwin`;
  if (platform === "linux") return `${archStr}-unknown-linux-gnu`;
  return `${archStr}-pc-windows-msvc`;
}

function pythonArchiveName() {
  // `stripped` drops tests and debug symbols: 31 MB instead of 46 MB, and no
  // MCP server needs either.
  return `cpython-${pythonVersion}+${pythonBuild}-${pythonTarget()}-install_only_stripped.tar.gz`;
}

function pythonReleaseUrl() {
  return `https://github.com/astral-sh/python-build-standalone/releases/download/${pythonBuild}/${pythonArchiveName()}`;
}

/**
 * A CPython for machines that have none: Windows, a fresh macOS, a slim Linux
 * image. MCP servers are routinely configured as `python -m …`, and without
 * this they fail before the server starts.
 *
 * `share/`, the GUI toolkit and the two Python programs that only drive it are
 * removed afterwards (about 19 MB installed, no MCP server uses tkinter);
 * pip, venv, ssl and sqlite stay, so `python -m venv` and `pip install` work
 * from an install directory the user can write to.
 */
function installPython(pythonDir, work) {
  rmSync(pythonDir, { recursive: true, force: true });
  if (localPythonDir) {
    cpSync(localPythonDir, pythonDir, { recursive: true });
    relativiseSymlinks(pythonDir, localPythonDir);
    console.log(`python runtime copied from ${localPythonDir}`);
  } else {
    if (!pythonVersion || !pythonBuild) {
      throw new Error("packaging/pi-runtime.json is missing python / pythonBuild");
    }
    const archive = join(work, pythonArchiveName());
    downloadSync(pythonReleaseUrl(), archive);
    const extracted = join(work, "python");
    rmSync(extracted, { recursive: true, force: true });
    extract(archive, extracted);
    const staged = join(extracted, "python");
    if (!existsSync(staged)) throw new Error(`${pythonArchiveName()} did not contain a python/ directory`);
    cpSync(staged, pythonDir, { recursive: true });
    relativiseSymlinks(pythonDir, staged);
    const windows = platform === "win32";
    const stdlib = windows ? "Lib" : `lib/python${pythonVersion.split(".").slice(0, 2).join(".")}`;
    const binDir = windows ? "Scripts" : "bin";
    const removable = [
      "share",
      `${stdlib}/tkinter`,
      `${stdlib}/idlelib`,
      `${stdlib}/turtledemo`,
      "tcl",
      "tk",
      "lib/tcl9.0",
      "lib/tk9.0",
      `${binDir}/idle3`,
      `${binDir}/idle3.13`,
    ];
    for (const relative of removable) {
      rmSync(join(pythonDir, relative), { recursive: true, force: true });
    }
  }

  writeFileSync(join(pythonDir, "PYTHON-VERSION"), `${pythonVersion}\n`);
  const license = [
    "lib/python3/LICENSE.txt",
    `lib/python${pythonVersion.split(".").slice(0, 2).join(".")}/LICENSE.txt`,
    "LICENSE.txt",
    "LICENSE",
  ]
    .map((relative) => join(pythonDir, relative))
    .find(existsSync);
  if (license) cpSync(license, join(outDir, "PYTHON-LICENSE.txt"));
  writeFileSync(
    join(outDir, "PYTHON-NOTICE.txt"),
    `CPython ${pythonVersion} (python-build-standalone ${pythonBuild})\nhttps://github.com/astral-sh/python-build-standalone\n\nPython is licensed under the PSF License Agreement (see PYTHON-LICENSE.txt).\n`,
  );
}

// Shared by fd and ripgrep; mirrors pi's tools-manager release targets.
function toolTarget() {
  const archStr = arch === "arm64" ? "aarch64" : "x86_64";
  if (platform === "darwin") return `${archStr}-apple-darwin.tar.gz`;
  if (platform === "linux") return `${archStr}-unknown-linux-musl.tar.gz`;
  return `${archStr}-pc-windows-msvc.zip`;
}

const TOOLS = [
  {
    name: "fd",
    binary: "fd",
    repo: "sharkdp/fd",
    tagPrefix: "v",
    version: fdVersion,
    license: "MIT OR Apache-2.0",
    assetName: (target) => `fd-v${fdVersion}-${target}`,
  },
  {
    name: "ripgrep",
    binary: "rg",
    repo: "BurntSushi/ripgrep",
    tagPrefix: "",
    version: ripgrepVersion,
    license: "MIT OR Unlicense",
    assetName: (target) => `ripgrep-${ripgrepVersion}-${target}`,
  },
  {
    name: "just",
    binary: "just",
    repo: "casey/just",
    tagPrefix: "",
    version: justVersion,
    license: "CC0-1.0",
    assetName: (target) => `just-${justVersion}-${target}`,
  },
];

function nodeArchiveName() {
  const suffix =
    platform === "win32"
      ? `win-${arch}.zip`
      : platform === "darwin"
        ? `darwin-${arch}.tar.gz`
        : `linux-${arch}.tar.xz`;
  return `node-v${nodeVersion}-${suffix}`;
}

function installMinGit(gitDir, work) {
  if (!minGit) throw new Error("packaging/pi-runtime.json is missing minGit");
  const bits = arch === "arm64" ? "arm64" : "64-bit";
  const name = `MinGit-${minGit}-${bits}.zip`;
  const url = `https://github.com/git-for-windows/git/releases/download/${minGitTag}/${name}`;
  const archive = join(work, name);
  mkdirSync(gitDir, { recursive: true });
  downloadSync(url, archive);
  extractZip(archive, gitDir);

  for (const relative of ["usr/bin/sh.exe", "cmd/git.exe", "LICENSE.txt"]) {
    if (!existsSync(join(gitDir, relative))) {
      throw new Error(`MinGit extraction is missing ${relative}`);
    }
  }
  // MinGit omits the bash.exe name but ships the identical bash binary as
  // sh.exe (verified byte-for-byte against PortableGit). Copy it so bash runs
  // in bash mode rather than POSIX sh mode.
  cpSync(join(gitDir, "usr/bin/sh.exe"), join(gitDir, "usr/bin/bash.exe"));

  cpSync(join(gitDir, "LICENSE.txt"), join(outDir, "GIT-LICENSE.txt"));
  writeFileSync(
    join(outDir, "GIT-NOTICE.txt"),
    `Git for Windows MinGit ${minGit}\n${url}\n\nGit is GPL-2.0; source is available from the URL above and https://github.com/git-for-windows/git.\n`,
  );
}

function downloadSync(url, dest) {
  console.log(`download ${url}`);
  execFileSync("curl", ["-fL", "--retry", "3", "--connect-timeout", "30", "-o", dest, url], {
    stdio: "inherit",
  });
}

function copyLicenseFiles(dir, dest) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      copyLicenseFiles(path, dest);
      continue;
    }
    if (!/^(LICENSE|UNLICENSE|COPYING|NOTICE)/i.test(entry.name)) continue;
    mkdirSync(dest, { recursive: true });
    cpSync(path, join(dest, entry.name));
  }
}

function fodeltaTarget() {
  const archStr = arch === "arm64" ? "aarch64" : "x86_64";
  if (platform === "darwin") return `${archStr}-apple-darwin`;
  if (platform === "linux") return `${archStr}-unknown-linux-musl`;
  return `${archStr}-pc-windows-msvc`;
}

function fodeltaAssetName() {
  const suffix = platform === "win32" ? ".zip" : ".tar.gz";
  return `fodelta-${fodeltaVersion}-${fodeltaTarget()}${suffix}`;
}

function fileSha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// fodelta is the directory-level checkpoint store the Diff view reads. Its
// release archive carries the binary plus LICENSE and docs; stage only the
// binary and license, and fail closed on a missing or mismatched checksum.
function installFodelta(binDir, work) {
  if (!fodeltaVersion) throw new Error("packaging/pi-runtime.json is missing fodelta");
  const target = fodeltaTarget();
  const name = binName("fodelta");
  const dest = join(binDir, name);

  if (localFodelta) {
    if (!existsSync(localFodelta)) throw new Error(`fodelta not found: ${localFodelta}`);
    cpSync(localFodelta, dest);
    const localLicense = join(dirname(localFodelta), "LICENSE");
    if (existsSync(localLicense)) cpSync(localLicense, join(outDir, "FODELTA-LICENSE"));
    console.log(`fodelta copied from ${localFodelta}`);
  } else {
    const asset = fodeltaAssetName();
    const expected = pins.fodeltaSha256?.[target];
    if (!expected) throw new Error(`packaging/pi-runtime.json is missing fodeltaSha256.${target}`);
    const archive = join(work, asset);
    downloadSync(
      `https://github.com/zeaphoo/fodelta/releases/download/v${fodeltaVersion}/${asset}`,
      archive,
    );
    const actual = fileSha256(archive);
    if (actual.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`fodelta checksum mismatch for ${asset}: got ${actual}, expected ${expected}`);
    }
    const extracted = join(work, "fodelta");
    rmSync(extracted, { recursive: true, force: true });
    if (asset.endsWith(".zip")) {
      extractZip(archive, extracted);
    } else {
      extract(archive, extracted);
    }
    const found = findFile(extracted, name);
    if (!found) throw new Error(`${name} not found in ${asset}`);
    cpSync(found, dest);
    const license = findFile(extracted, "LICENSE");
    if (license) cpSync(license, join(outDir, "FODELTA-LICENSE"));
    copyLicenseFiles(extracted, join(outDir, "tool-licenses", "fodelta"));
  }

  if (platform !== "win32") chmodSync(dest, 0o755);
  if (platform === process.platform && arch === process.arch) {
    const result = spawnSync(dest, ["--version"], { encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`bundled fodelta failed: ${result.stderr || result.stdout}`);
    }
    const version = (result.stdout || "").trim().split(/\s+/).pop();
    if (version !== fodeltaVersion) {
      throw new Error(`bundled fodelta is ${version}, expected ${fodeltaVersion}`);
    }
  }

  appendFileSync(
    join(outDir, "TOOLS-NOTICE.txt"),
    `fodelta ${fodeltaVersion}\nhttps://github.com/zeaphoo/fodelta\nLicense: Apache-2.0 (see tool-licenses/fodelta)\n\n`,
  );
}

// pi's grep/find tools look for rg/fd on PATH and otherwise download them on
// first use. Shipping the pinned binaries keeps packaged installs working
// offline (and behind firewalls that block GitHub releases).
function installTools(toolsDir, work) {
  rmSync(toolsDir, { recursive: true, force: true });
  rmSync(join(outDir, "tool-licenses"), { recursive: true, force: true });
  mkdirSync(toolsDir, { recursive: true });
  if (!justVersion) throw new Error("packaging/pi-runtime.json is missing just");

  const target = toolTarget();
  const notices = [];
  for (const tool of TOOLS) {
    const asset = tool.assetName(target);
    const url = `https://github.com/${tool.repo}/releases/download/${tool.tagPrefix}${tool.version}/${asset}`;
    const archive = join(work, asset);
    downloadSync(url, archive);

    const extracted = join(work, `tool-${tool.name}`);
    rmSync(extracted, { recursive: true, force: true });
    if (asset.endsWith(".zip")) {
      extractZip(archive, extracted);
    } else {
      extract(archive, extracted);
    }

    const fileName = binName(tool.binary);
    const found = findFile(extracted, fileName);
    if (!found) throw new Error(`${fileName} not found in ${asset}`);
    const dest = join(toolsDir, fileName);
    cpSync(found, dest);
    if (platform !== "win32") chmodSync(dest, 0o755);

    copyLicenseFiles(extracted, join(outDir, "tool-licenses", tool.name));
    notices.push(
      `${tool.name} ${tool.version}\nhttps://github.com/${tool.repo}\nLicense: ${tool.license} (see tool-licenses/${tool.name})\n`,
    );
  }
  writeFileSync(join(outDir, "TOOLS-NOTICE.txt"), notices.join("\n"));
}

// A `pi` command in the runtime's own bin directory, next to fd and rg;
// pi-star prepends that directory to PATH. See pi-launcher.mjs.
function installLaunchers(binDir) {
  for (const file of launcherFiles(platform)) {
    const path = join(binDir, file.name);
    writeFileSync(path, file.content);
    if (file.mode !== null) chmodSync(path, file.mode);
  }
}

async function stage() {
  const work = join(root, "target/pi-runtime-work");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  // Node runtime
  if (localNode) {
    const target = join(outDir, platform === "win32" ? "node.exe" : "node");
    if (resolve(localNode) !== resolve(target)) {
      cpSync(localNode, target);
      console.log(`node runtime copied from ${localNode}`);
    } else {
      console.log(`node runtime already at ${target}`);
    }
  } else {
    const archive = join(work, nodeArchiveName());
    downloadSync(`https://nodejs.org/dist/v${nodeVersion}/${nodeArchiveName()}`, archive);
    const extracted = join(work, "node");
    if (platform === "win32") {
      extractZip(archive, extracted);
    } else {
      extract(archive, extracted);
    }
    const nodeName = platform === "win32" ? "node.exe" : "node";
    const found = findFile(extracted, nodeName);
    if (!found) throw new Error(`${nodeName} not found in ${nodeArchiveName()}`);
    cpSync(found, join(outDir, nodeName));
    const license = findFile(extracted, "LICENSE");
    if (license) cpSync(license, join(outDir, "NODE-LICENSE"));
  }

  // pi package
  rmSync(join(outDir, "pi"), { recursive: true, force: true });
  if (localPiDir) {
    cpSync(localPiDir, join(outDir, "pi"), { recursive: true });
    console.log(`pi package copied from ${localPiDir}`);
  } else {
    const packed = join(work, "packed");
    mkdirSync(packed, { recursive: true });
    runNpm(["pack", `@earendil-works/pi-coding-agent@${piVersion}`, "--pack-destination", packed], work);
    const tarball = readdirSync(packed).find((name) => name.endsWith(".tgz"));
    if (!tarball) throw new Error("npm pack did not produce a .tgz");
    const extracted = join(work, "pi");
    extract(join(packed, tarball), extracted);
    cpSync(join(extracted, "package"), join(outDir, "pi"), { recursive: true });
    // The published pi tarball ships an npm-shrinkwrap that can lag its own
    // dependencies (0.99.1 referenced 0.99.2) and triggers npm 10's
    // "Cannot read properties of null (reading 'edgesOut')" on CI. Remove it
    // and resolve production deps from package.json instead.
    rmSync(join(outDir, "pi/npm-shrinkwrap.json"), { force: true });
    runNpm(
      [
        "install",
        "--omit=dev",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-package-lock",
        // npm 10 on the CI Node 22 walks dev-dependency peer sets even with
        // --omit=dev and crashes on a null edge; disabling peer resolution
        // installs the same production tree without that arborist bug.
        "--legacy-peer-deps",
      ],
      join(outDir, "pi"),
    );
  }

  // host extension (TypeScript source is loaded by pi's extension loader)
  rmSync(join(outDir, "agent-extension"), { recursive: true, force: true });
  cpSync(join(root, "agent-extension"), join(outDir, "agent-extension"), {
    recursive: true,
    filter: (source) => !source.endsWith(".test.mjs"),
  });

  // MinGit: Windows target machines may not have Git Bash. MinGit ships the
  // same bash binary as PortableGit under the name sh.exe, so copy it to
  // bash.exe; this keeps the bundle ~96 MB instead of ~416 MB.
  const gitDir = join(outDir, "git");
  rmSync(gitDir, { recursive: true, force: true });
  if (platform === "win32") {
    installMinGit(gitDir, work);
  }

  installPython(join(outDir, "python"), work);

  installTools(join(outDir, "bin"), work);
  installFodelta(join(outDir, "bin"), work);
  installLaunchers(join(outDir, "bin"));

  const piLicense = ["LICENSE", "LICENSE.md", "NOTICE"]
    .map((name) => join(outDir, "pi", name))
    .find(existsSync);
  if (piLicense) cpSync(piLicense, join(outDir, "PI-LICENSE"));
  writeFileSync(
    join(outDir, "PI-NOTICE"),
    `@earendil-works/pi-coding-agent ${piVersion}\nhttps://www.npmjs.com/package/@earendil-works/pi-coding-agent\n\nNode.js ${nodeVersion}\nhttps://nodejs.org/\n`,
  );

  writeFileSync(
    metaPath,
    `${JSON.stringify(
      {
        node: nodeVersion,
        pi: piVersion,
        python: pythonVersion,
        pythonBuild,
        fd: fdVersion,
        rg: ripgrepVersion,
        fodelta: fodeltaVersion,
        just: justVersion,
        git: platform === "win32" ? minGit : null,
        platform,
        arch,
      },
      null,
      2,
    )}\n`,
  );

  // Smoke-test the bundled pair. PI_CODING_AGENT_DIR keeps it away from user config.
  const node = join(outDir, platform === "win32" ? "node.exe" : "node");
  const cli = join(outDir, "pi/dist/bundle/cli.js");
  const agentDir = join(work, "agent");
  mkdirSync(agentDir, { recursive: true });
  const result = spawnSync(node, [cli, "--version"], {
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`bundled pi failed to start: ${result.stderr || result.stdout}`);
  }
  const version = (result.stdout || "").trim().split(/\s+/).pop();
  if (platform === process.platform && arch === process.arch) {
    for (const tool of TOOLS) {
      const bin = join(outDir, "bin", binName(tool.binary));
      const toolResult = spawnSync(bin, ["--version"], { encoding: "utf8" });
      if (toolResult.status !== 0) {
        throw new Error(`bundled ${tool.name} failed: ${toolResult.stderr || toolResult.stdout}`);
      }
      console.log(`bundled ${tool.name} ready: ${(toolResult.stdout || "").trim().split(/\r?\n/)[0]}`);
    }
    const fodelta = join(outDir, "bin", binName("fodelta"));
    const fodeltaResult = spawnSync(fodelta, ["--version"], { encoding: "utf8" });
    if (fodeltaResult.status !== 0) {
      throw new Error(`bundled fodelta failed: ${fodeltaResult.stderr || fodeltaResult.stdout}`);
    }
    console.log(`bundled fodelta ready: ${(fodeltaResult.stdout || "").trim().split(/\r?\n/)[0]}`);
  }
  if (platform === process.platform && arch === process.arch) {
    for (const name of platform === "win32" ? ["pi.cmd", "pi", "node.cmd", "node"] : ["pi", "node"]) {
      // The launchers are shell scripts: run each through the shell it targets.
      // On Windows `/bin/sh` does not exist; use the bundled Git Bash so the
      // POSIX launcher is tested through the shell it actually targets.
      const [program, args] =
        name.endsWith(".cmd")
          ? [process.env.ComSpec || "cmd.exe", ["/c", join(outDir, "bin", name), "--version"]]
          : [platform === "win32" ? join(outDir, "git/usr/bin/bash.exe") : "/bin/sh",
            [join(outDir, "bin", name), "--version"]];
      const launcher = spawnSync(program, args, {
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
        encoding: "utf8",
      });
      if (launcher.status !== 0) {
        throw new Error(`bundled bin/${name} failed: ${launcher.stderr || launcher.stdout}`);
      }
      const launcherVersion = (launcher.stdout || "").trim().split(/\r?\n/)[0];
      console.log(`bundled bin/${name} ready: ${launcherVersion}`);
    }
  }
  if (platform === "win32") {
    const bash = join(outDir, "git/usr/bin/bash.exe");
    const git = join(outDir, "git/cmd/git.exe");
    const bashResult = spawnSync(bash, ["--noprofile", "--norc", "-c", "printf pi-star-git"], {
      encoding: "utf8",
    });
    if (bashResult.status !== 0 || bashResult.stdout.trim() !== "pi-star-git") {
      throw new Error(`bundled Git Bash failed: ${bashResult.stderr || bashResult.stdout}`);
    }
    const gitResult = spawnSync(git, ["--version"], { encoding: "utf8" });
    if (gitResult.status !== 0) {
      throw new Error(`bundled git failed: ${gitResult.stderr || gitResult.stdout}`);
    }
    console.log(`portable git ready: ${gitResult.stdout.trim()}`);
  }
  console.log(`pi runtime ready: node ${nodeVersion}, pi ${version}, ${platform}/${arch}`);
  console.log(`  ${outDir}`);
  rmSync(work, { recursive: true, force: true });
}

if (process.argv.includes("--git-only")) {
  if (platform !== "win32") {
    throw new Error("--git-only is only meaningful with --platform win32");
  }
  const work = join(root, "target/pi-runtime-work");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  installMinGit(join(outDir, "git"), work);
  rmSync(work, { recursive: true, force: true });
  console.log(`MinGit ready: ${join(outDir, "git")}`);
} else {
  await stage();
}
