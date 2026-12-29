import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import piStarHost, { resolveActiveTools } from "./index.js";

const CODING = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const SUBAGENT = ["Agent", "get_subagent_result", "steer_subagent", "stop_subagent"];

function fakePi({ registered = [], active = [] } = {}) {
    const state = { active: [...active] };
    const tools = new Map(registered.map((name) => [name, { name, label: name, description: "", parameters: { type: "object" }, exposure: "direct" }]));
    const commands = new Map();
    const handlers = new Map();
    const pi = {
        on(event, handler) {
            const list = handlers.get(event) ?? [];
            list.push(handler);
            handlers.set(event, list);
        },
        registerTool(tool) { tools.set(tool.name, tool); },
        registerCommand(name, command) { commands.set(name, command); },
        getAllTools: () => [...tools.values()],
        getActiveTools: () => [...state.active],
        setActiveTools(names) { state.active = [...names]; },
    };
    return { pi, state, commands, tools, handlers };
}

test("a preset replaces the coding tools and carries the session's own", () => {
    const { pi } = fakePi({
        registered: [...CODING, "codemode", "tool_search", ...SUBAGENT],
        active: [...CODING, "codemode"],
    });

    // `tool_search` is registered but inactive (pi's default), so it is not carried.
    assert.deepEqual(resolveActiveTools(pi, CODING), [
        "codemode",
        ...SUBAGENT,
        ...CODING,
    ]);
});

test("an empty selection is Chat only", () => {
    const { pi } = fakePi({
        registered: [...CODING, "codemode", ...SUBAGENT],
        active: [...CODING, "codemode"],
    });

    assert.deepEqual(resolveActiveTools(pi, []), []);
});

test("the subagent tools are carried only while their own setting registered them", () => {
    const { pi } = fakePi({
        registered: [...CODING, "codemode"],
        active: [...CODING, "codemode"],
    });

    assert.deepEqual(resolveActiveTools(pi, ["read", "grep", "find", "ls"]), [
        "codemode",
        "read",
        "grep",
        "find",
        "ls",
    ]);
});

test("a selection naming another registered tool keeps it", () => {
    const { pi } = fakePi({
        registered: [...CODING, "codemode", "mcp__demo__echo"],
        active: [...CODING, "codemode"],
    });

    assert.deepEqual(resolveActiveTools(pi, [...CODING, "mcp__demo__echo"]), [
        "codemode",
        "mcp__demo__echo",
        ...CODING,
    ]);
});

test("a subagent's profile grant adds nothing back", () => {
    const { pi } = fakePi({
        registered: [...CODING, "codemode", ...SUBAGENT],
        active: [...CODING, "codemode"],
    });

    assert.deepEqual(resolveActiveTools(pi, ["read", "grep", "find", "ls"], false), [
        "read",
        "grep",
        "find",
        "ls",
    ]);
});

test("provider requests to CommandCode carry a stable session id header", () => {
    const { pi, handlers } = fakePi();
    piStarHost(pi);
    const hook = handlers.get("before_provider_headers")[0];
    const ctx = {
        model: { provider: "custom", baseUrl: "https://api.commandcode.ai/v1" },
        sessionManager: { getSessionId: () => "session-1" },
    };

    const headers = {};
    hook({ type: "before_provider_headers", headers }, ctx);
    hook({ type: "before_provider_headers", headers }, ctx);
    assert.equal(headers["CommandCode-Session-Id"], "session-1");

    const existing = { "commandcode-session-id": "caller-session" };
    hook({ type: "before_provider_headers", headers: existing }, ctx);
    assert.deepEqual(existing, { "commandcode-session-id": "caller-session" });

    const other = {};
    hook({ type: "before_provider_headers", headers: other }, {
        model: { provider: "openai", baseUrl: "https://api.openai.com/v1" },
        sessionManager: { getSessionId: () => "session-1" },
    });
    assert.deepEqual(other, {});
});

test("set_tools applies the carried loadout", async () => {
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-star-extension-"));
    try {
        const { pi, state, commands } = fakePi({
            registered: [...CODING, "codemode", ...SUBAGENT],
            active: [...CODING, "codemode"],
        });
        piStarHost(pi);
        const handler = commands.get("pi-star-host").handler;

        await handler(`/pi-star-host ${JSON.stringify({
            id: "1",
            method: "set_tools",
            params: { toolNames: ["read", "grep", "find", "ls"] },
        })}`, {});
        assert.deepEqual(state.active, ["codemode", ...SUBAGENT, "read", "grep", "find", "ls"]);

        await handler(`/pi-star-host ${JSON.stringify({
            id: "2",
            method: "set_tools",
            params: { toolNames: [] },
        })}`, {});
        assert.deepEqual(state.active, []);
    }
    finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
    }
});
