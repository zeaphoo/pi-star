import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { versionsFromHealth } = await createJiti(import.meta.url).import("./app-versions.ts");

const build = { appVersion: "0.6.0", piVersion: "1.8.0" };

test("the server's own versions win over the build's", () => {
  assert.deepEqual(
    versionsFromHealth({ ok: true, name: "pi-star", version: "0.7.0", piVersion: "1.9.1" }, build),
    { appVersion: "0.7.0", piVersion: "1.9.1" },
  );
});

test("a version the server cannot name keeps the build's own", () => {
  // A system pi outside the bundle reports null: the pin is the closest answer.
  assert.deepEqual(versionsFromHealth({ version: "0.7.0", piVersion: null }, build), {
    appVersion: "0.7.0",
    piVersion: "1.8.0",
  });
  assert.deepEqual(versionsFromHealth({ version: "0.7.0" }, build), {
    appVersion: "0.7.0",
    piVersion: "1.8.0",
  });
});

test("an empty or non-string field is not a version", () => {
  assert.deepEqual(versionsFromHealth({ version: "  ", piVersion: 5 }, build), build);
  assert.deepEqual(versionsFromHealth({ version: "", piVersion: "" }, build), build);
  // Surrounding whitespace is not part of a version.
  assert.deepEqual(versionsFromHealth({ version: " 0.7.0 ", piVersion: " 1.9.1\n" }, build), {
    appVersion: "0.7.0",
    piVersion: "1.9.1",
  });
});

test("a malformed payload leaves the build's versions alone", () => {
  for (const payload of [null, undefined, "nope", 42, []]) {
    assert.deepEqual(versionsFromHealth(payload, build), build);
  }
});
