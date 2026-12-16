import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// A session's engine is fixed for its live run. The selector is locked while a
// run, queued prompt, bash command or compaction is under way; a pick made
// while busy is ignored rather than remembered for a later turn. Once the
// session is idle the switch is sent at once.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentSession } = await jiti.import("./useAgentSession.ts");

globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.window ??= new EventTarget();

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };

const sessionData = {
  sessionId: "s1",
  filePath: "",
  totalActiveMs: 0,
  tree: [],
  leafId: null,
  context: {
    messages: [], entryIds: [], oldestEntryId: null, hasMore: false, turnsBefore: 0,
    thinkingLevel: "off", model: null,
  },
};

async function setup() {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const sources = [];
  const commands = [];
  let serverBackend = "rpc";
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
    emit(event) {
      this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify(event) });
    }
  };
  globalThis.fetch = async (url, init = {}) => {
    const command = init.body ? JSON.parse(init.body) : null;
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    if (url.startsWith("/api/sessions/s1?")) return json(sessionData);
    if (url === "/api/sessions/s1/state") {
      return json({
        running: false,
        backend: serverBackend,
        state: {
          isStreaming: false,
          isPromptRunning: false,
          isCompacting: false,
          queuedMessages: { steering: [], followUp: [] },
        },
      });
    }
    if (url.startsWith("/api/agent/s1/lease?")) {
      return json({ success: true, running: false, awaitingInput: false, subagentsActive: false });
    }
    if (url === "/api/agent/s1" && init.body) {
      commands.push(command);
      if (command.type === "set_backend") {
        serverBackend = command.backend;
        return json({ success: true, data: { backend: serverBackend } });
      }
      return json({ success: true, data: null });
    }
    if (url.startsWith("/api/agent/s1")) {
      return json({ running: false, state: { isStreaming: false, isPromptRunning: false } });
    }
    throw new Error(`unexpected fetch ${url} ${init.body ?? ""}`);
  };
  const hook = renderHook(useAgentSession, { session: { id: "s1", name: "S", cwd: "/project" } });
  await settle();
  hook.flush();
  const stream = () => sources.find((source) => source.readyState !== 2);
  return {
    hook,
    commands,
    emit: async (...events) => {
      for (const event of events) stream()?.emit(event);
      await settle();
      hook.flush();
    },
    flush: async () => {
      await settle();
      hook.flush();
    },
  };
}

test("a backend picked during a run is ignored and only switches after the run settles", async () => {
  const state = await setup();
  try {
    await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });
    assert.equal(state.hook.result.backend, "rpc");
    assert.equal(state.hook.result.backendLocked, false);

    await state.emit({ type: "agent_start" });
    assert.equal(state.hook.result.backendLocked, true);
    state.hook.result.handleBackendChange("quick");
    await state.flush();
    assert.equal(state.hook.result.backend, "rpc", "the locked engine stays current");
    assert.equal(
      state.commands.filter((command) => command.type === "set_backend").length,
      0,
      "no switch is sent while the run is active",
    );

    await state.emit({ type: "agent_settled", aborted: false });
    assert.equal(state.hook.result.backendLocked, false);
    state.hook.result.handleBackendChange("quick");
    await state.flush();
    assert.deepEqual(
      state.commands.filter((command) => command.type === "set_backend").map((command) => command.backend),
      ["quick"],
    );
    assert.equal(state.hook.result.backend, "quick");
  } finally {
    state.hook.unmount();
    mock.timers.reset();
  }
});

test("compaction and queued prompts lock the engine as well", async () => {
  const state = await setup();
  try {
    await state.emit({ type: "connected", sessionId: "s1", isStreaming: false });

    await state.emit({ type: "compaction_start" });
    assert.equal(state.hook.result.backendLocked, true);
    state.hook.result.handleBackendChange("quick");
    await state.flush();
    assert.equal(state.hook.result.backend, "rpc");
    assert.equal(state.commands.filter((command) => command.type === "set_backend").length, 0);

    await state.emit({ type: "compaction_end", aborted: false });
    assert.equal(state.hook.result.backendLocked, false);

    await state.emit({ type: "queue_update", steering: ["queued while busy"], followUp: [] });
    assert.equal(state.hook.result.backendLocked, true);
    state.hook.result.handleBackendChange("quick");
    await state.flush();
    assert.equal(state.hook.result.backend, "rpc");
    assert.equal(state.commands.filter((command) => command.type === "set_backend").length, 0);

    await state.emit({ type: "queue_update", steering: [], followUp: [] });
    assert.equal(state.hook.result.backendLocked, false);
    state.hook.result.handleBackendChange("quick");
    await state.flush();
    assert.equal(state.hook.result.backend, "quick");
    assert.equal(state.commands.filter((command) => command.type === "set_backend").length, 1);
  } finally {
    state.hook.unmount();
    mock.timers.reset();
  }
});
