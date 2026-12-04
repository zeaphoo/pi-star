#!/usr/bin/env node
/**
 * Write `crates/pi-star-core/assets/pi-model-catalog.json`: the model list the
 * Models panel shows before any refresh.
 *
 * The data is pi-ai's bundled catalog (`providers/data/*.json`) from the pi
 * runtime this repository pins, reduced to the fields a `ModelDef` reads and to
 * chat models. pi-star owns the copy so the panel works with either engine and
 * with no runtime staged; regenerate after bumping `packaging/pi-runtime.json`.
 *
 *   node scripts/generate-model-catalog.mjs            # write
 *   node scripts/generate-model-catalog.mjs --check    # exit 1 on drift
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const check = args.includes("--check");
const argValue = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const runtimeDir = resolve(argValue("pi-runtime", join(root, "app/pi-runtime")));
const dataDir = join(runtimeDir, "pi/node_modules/@earendil-works/pi-ai/dist/providers/data");
const piManifest = join(runtimeDir, "pi/package.json");
const outPath = resolve(argValue("out", join(root, "crates/pi-star-core/assets/pi-model-catalog.json")));

if (!existsSync(dataDir)) {
  console.error(`No pi-ai catalog at ${dataDir}`);
  console.error("Run scripts/prepare-pi-runtime.mjs first (it stages the pinned pi runtime).");
  process.exit(2);
}

/** The fields a `ModelDef` reads; anything else is dead weight in the binary. */
const FIELDS = [
  "id",
  "name",
  "api",
  "baseUrl",
  "provider",
  "reasoning",
  "thinkingLevelMap",
  "input",
  "cost",
  "contextWindow",
  "maxTokens",
  "compat",
];

const providers = {};
for (const file of readdirSync(dataDir).filter((name) => name.endsWith(".json")).sort()) {
  const provider = file.slice(0, -".json".length);
  const groups = JSON.parse(readFileSync(join(dataDir, file), "utf8"));
  const models = [];
  for (const byId of Object.values(groups)) {
    for (const model of Object.values(byId)) {
      // Image and classifier models never appear in the chat model selector.
      if (model.type !== "chat") continue;
      const slim = {};
      for (const field of FIELDS) {
        if (model[field] !== undefined) slim[field] = model[field];
      }
      models.push(slim);
    }
  }
  if (models.length > 0) providers[provider] = models;
}

const piVersion = JSON.parse(readFileSync(piManifest, "utf8")).version;
const payload = JSON.stringify({ piVersion, providers }) + "\n";

if (check) {
  const current = existsSync(outPath) ? readFileSync(outPath, "utf8") : "";
  if (current !== payload) {
    console.error(`${outPath} is stale; regenerate with node scripts/generate-model-catalog.mjs`);
    process.exit(1);
  }
  console.log(`Up to date (pi ${piVersion}).`);
  process.exit(0);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, payload);
const models = Object.values(providers).reduce((sum, list) => sum + list.length, 0);
console.log(
  `Wrote ${outPath}: ${Object.keys(providers).length} providers, ${models} chat models, pi ${piVersion}, ${(payload.length / 1024).toFixed(0)} KB.`,
);
