import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { detectLogLevel } = await createJiti(import.meta.url).import("./log-level.ts");

test("detects common level prefixes after line start, timestamps and brackets", () => {
  assert.equal(detectLogLevel("ERROR failed to connect"), "error");
  assert.equal(detectLogLevel("err: short form"), "error");
  assert.equal(detectLogLevel("[WARN] slow query"), "warn");
  assert.equal(detectLogLevel("2024-01-02T03:04:05.123Z [ERROR] boom"), "error");
  assert.equal(detectLogLevel("2024-01-02 03:04:05 INFO ready"), "info");
  assert.equal(detectLogLevel("12:34:56 DEBUG cache hit"), "debug");
  assert.equal(detectLogLevel("(trace) detail"), "debug");
  assert.equal(detectLogLevel("[app] [warning] disk low"), "warn");
  assert.equal(detectLogLevel('{"level":"warn","msg":"x"}'), "warn");
});

test("strips ANSI before recognizing a level and leaves ordinary lines as other", () => {
  assert.equal(detectLogLevel("\u001b[31mERROR\u001b[0m colored"), "error");
  assert.equal(detectLogLevel("something error happened in message"), "other");
  assert.equal(detectLogLevel("GET /health 200"), "other");
  assert.equal(detectLogLevel(""), "other");
});
