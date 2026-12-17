import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./agent-client.ts", import.meta.url), "utf8");

test("a prompt waits for the server instead of the 15 s bus deadline", () => {
  // The server may need to create the session, start its backend or initialize
  // turn checkpoints before it acknowledges a prompt. Timing the request out
  // leaves a bubble with no reply and restores its text on reload.
  assert.match(source, /options\.timeoutMs \?\? \(command\.type === "prompt" \? 0 : 15_000\)/);
});
