import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { AgentCommandError, isPromptRejectedError, sendAgentCommand } = await jiti.import("./agent-client.ts");

test("agent command HTTP rejections are distinguishable from transport failures", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => new Response(
    JSON.stringify({
      error: "Authentication failed",
      code: "prompt_rejected",
      accepted: false,
    }),
    { status: 500, headers: { "Content-Type": "application/json" } },
  );

  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => {
      assert.equal(error instanceof AgentCommandError, true);
      assert.equal(error.status, 500);
      assert.equal(error.message, "Authentication failed");
      assert.equal(error.code, "prompt_rejected");
      assert.equal(error.accepted, false);
      assert.equal(isPromptRejectedError(error), true);
      return true;
    },
  );

  const transportError = new TypeError("connection reset");
  globalThis.fetch = async () => {
    throw transportError;
  };

  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => {
      assert.equal(error instanceof AgentCommandError, false);
      assert.equal(error.code, "network");
      assert.equal(isPromptRejectedError(error), false);
      return true;
    },
  );
});

test("a prompt refused for a missing folder carries the folder (#1422)", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const { cwdMissingError, cwdMissingBody, missingCwdFromBody } = await jiti.import("./missing-cwd.ts");
  const refusal = cwdMissingError("/old/app");
  assert.equal(refusal.message, "Directory does not exist: /old/app");
  // The route reads the thrown error by its fields, never its class.
  assert.equal(missingCwdFromBody(refusal), "/old/app");
  assert.equal(missingCwdFromBody(new Error("Directory does not exist: /old/app")), null);
  // The body the route answers with: the typed fields beside prompt_rejected.
  globalThis.fetch = async () => Response.json(
    { ...cwdMissingBody(refusal.cwd), code: "prompt_rejected", accepted: false },
    { status: 500 },
  );
  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => {
      assert.equal(error.missingCwd, "/old/app");
      assert.equal(isPromptRejectedError(error), true);
      return true;
    },
  );

  // Any other refusal names no folder, even with a cwd field or the same text.
  globalThis.fetch = async () => Response.json(
    { error: "Directory does not exist: /old/app", cwd: "/old/app", code: "prompt_rejected", accepted: false },
    { status: 500 },
  );
  await assert.rejects(
    sendAgentCommand("session-id", { type: "prompt", message: "hello" }),
    (error) => error.missingCwd === undefined,
  );
  assert.equal(missingCwdFromBody({ reason: "cwd-missing", cwd: "" }), null);
  assert.equal(missingCwdFromBody(null), null);
});

test("an oversized command goes over HTTP while the bus stays open", async (t) => {
  // One shared module cache so the test drives the same bus instance the
  // client imported.
  const shared = createJiti(import.meta.url, { interopDefault: true, moduleCache: true });
  const bus = await shared.import("./stream-bus.ts");
  const client = await shared.import("./agent-client.ts");
  const sent = [];
  bus.__resetBusForTests();
  bus.__setBusLinkForTests({ send(message) { sent.push(message); }, dispose() {} });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    bus.__resetBusForTests();
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body ?? "null")) });
    return Response.json({ success: true, data: { ok: true } });
  };

  const result = await client.sendAgentCommand("s1", {
    type: "prompt",
    message: "x".repeat(bus.MAX_FRAME_BYTES),
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/agent/s1");
  assert.equal(calls[0].body.type, "prompt");
  assert.equal(sent.length, 0);
  assert.equal(bus.busReady(), true);

  // The next small command still uses the open WebSocket bus.
  const pending = client.sendAgentCommand("s1", { type: "get_state" });
  assert.equal(sent.length, 1);
  const requestId = sent[0].frame.payload.requestId;
  bus.__injectBusMessageForTests({
    type: "frame",
    frame: { op: "cmd_result", channel: "agent:s1", id: requestId, status: 200, body: { success: true, data: { model: null } } },
  });
  assert.deepEqual(await pending, { model: null });
  assert.equal(calls.length, 1);
});

test("only an explicit negative prompt acknowledgement is definitive", () => {
  assert.equal(
    isPromptRejectedError(new AgentCommandError("proxy failure", 502)),
    false,
  );
  assert.equal(
    isPromptRejectedError(new AgentCommandError("generic API failure", 500, "internal_error", false)),
    false,
  );
});
