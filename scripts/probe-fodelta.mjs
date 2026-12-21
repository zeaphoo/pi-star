#!/usr/bin/env node
/**
 * Download the pinned fodelta binary for this host, verify its checksum and
 * probe the CLI contract CI depends on (`--version` and `init --help`).
 *
 * Prints only the absolute binary path on stdout so a workflow can capture it:
 *   echo "FODELTA_BIN=$(node scripts/probe-fodelta.mjs)" >> "$GITHUB_ENV"
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pins = JSON.parse(readFileSync(join(root, "packaging/pi-runtime.json"), "utf8"));
const version = pins.fodelta;
if (!version) throw new Error("packaging/pi-runtime.json is missing fodelta");

const platform = process.platform;
const arch = process.arch;
function target() {
  const archStr = arch === "arm64" ? "aarch64" : "x86_64";
  if (platform === "darwin") return `${archStr}-apple-darwin`;
  if (platform === "linux") return `${archStr}-unknown-linux-musl`;
  if (platform === "win32") return `${archStr}-pc-windows-msvc`;
  throw new Error(`unsupported fodelta platform: ${platform}/${arch}`);
}
const assetTarget = target();
const suffix = platform === "win32" ? ".zip" : ".tar.gz";
const asset = `fodelta-${version}-${assetTarget}${suffix}`;
const expected = pins.fodeltaSha256?.[assetTarget];
if (!expected) throw new Error(`packaging/pi-runtime.json is missing fodeltaSha256.${assetTarget}`);

const binName = platform === "win32" ? "fodelta.exe" : "fodelta";
const binDir = join(root, "target/pi-runtime/bin");
const dest = join(binDir, binName);
const work = join(root, "target/pi-runtime/fodelta-probe");

function log(message) {
  process.stderr.write(`${message}\n`);
}

function sha256(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolveHash(hash.digest("hex")));
  });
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

function extract(archive, outDir) {
  mkdirSync(outDir, { recursive: true });
  if (platform === "win32") {
    const quote = (value) => value.replace(/'/g, "''");
    const script = `Expand-Archive -LiteralPath '${quote(archive)}' -DestinationPath '${quote(outDir)}' -Force`;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "inherit" });
  } else {
    execFileSync("tar", ["-xzf", archive, "-C", outDir], { stdio: "inherit" });
  }
}

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(binDir, { recursive: true });

const archive = join(work, asset);
log(`download ${asset}`);
execFileSync("curl", ["-fL", "--retry", "3", "--connect-timeout", "30", "-o", archive,
  `https://github.com/zeaphoo/fodelta/releases/download/v${version}/${asset}`], { stdio: "inherit" });

const actual = await sha256(archive);
if (actual.toLowerCase() !== expected.toLowerCase()) {
  throw new Error(`fodelta checksum mismatch for ${asset}: got ${actual}, expected ${expected}`);
}

const extracted = join(work, "extracted");
extract(archive, extracted);
const found = findFile(extracted, binName);
if (!found) throw new Error(`${binName} not found in ${asset}`);
if (existsSync(dest)) rmSync(dest, { force: true });
// Copy through Node so the executable bit is set explicitly.
const { copyFileSync } = await import("node:fs");
copyFileSync(found, dest);
if (platform !== "win32") chmodSync(dest, 0o755);

const versionRun = execFileSync(dest, ["--version"], { encoding: "utf8" });
const printed = versionRun.trim().split(/\s+/).pop();
if (printed !== version) {
  throw new Error(`fodelta --version printed ${printed}, expected ${version}`);
}
const help = execFileSync(dest, ["init", "--help"], { encoding: "utf8" });
if (!/init/i.test(help)) {
  throw new Error("fodelta init --help did not describe init");
}
log(`fodelta ${version} ready: ${dest}`);
process.stdout.write(dest);
