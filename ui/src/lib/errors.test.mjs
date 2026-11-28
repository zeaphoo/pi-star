import assert from "node:assert/strict";
import test from "node:test";

import { errorMessage, responseError, responseErrorMessage } from "./errors.ts";

const response = (status, body, asText = false) => ({
  status,
  json: async () => {
    if (asText) throw new SyntaxError("Unexpected token <");
    return body;
  },
});

test("an error's message, or a thrown non-error as text", () => {
  assert.equal(errorMessage(new Error("boom")), "boom");
  assert.equal(errorMessage("just a string"), "just a string");
  assert.equal(errorMessage(42), "42");
  assert.equal(errorMessage(undefined), "undefined");
});

test("a response's own error text wins, with the fallback for anything else", async () => {
  assert.equal(await responseErrorMessage(response(400, { error: "name is taken" }), "Could not rename"), "name is taken");
  // Not JSON (a proxy's HTML page), an empty body, or a blank error.
  assert.equal(await responseErrorMessage(response(502, null, true), "Could not rename"), "Could not rename (HTTP 502)");
  assert.equal(await responseErrorMessage(response(500, {}), "Could not rename"), "Could not rename (HTTP 500)");
  assert.equal(await responseErrorMessage(response(500, { error: "   " }), "Could not rename"), "Could not rename (HTTP 500)");
  assert.equal(await responseErrorMessage(response(500, { error: 7 }), "Could not rename"), "Could not rename (HTTP 500)");
});

test("the thrown form carries the same message", async () => {
  const error = await responseError(response(409, { error: "already exists" }), "Could not move");
  assert.ok(error instanceof Error);
  assert.equal(error.message, "already exists");
});
