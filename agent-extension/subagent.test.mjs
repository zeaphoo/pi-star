import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    appendSubagentFinalEntries,
    childArguments,
    isReadOnlySelection,
    parentModelReference,
    pinnedTools,
    readOnlyParentTools,
    refuseWriteCapableChild,
    registerSubagentTools,
    repairSubagentSessionChain,
    resolveExtensionArg,
    resolvePiInvocation,
} from "./subagent.js";
import piStarSubagentChild from "./subagent-child.js";

const args = ["--mode", "rpc", "--session-id", "child"];

test("PI_STAR_PI_CLI wins over the bundled runtime", () => {
    const invocation = resolvePiInvocation(
        args,
        { PI_STAR_PI_CLI: "/opt/pi", PI_STAR_PI_NODE: "/runtime/node", PI_STAR_PI_JS: "/runtime/cli.js" },
        { execPath: "/usr/bin/node", script: "/runtime/cli.js" },
    );
    assert.deepEqual(invocation, { command: "/opt/pi", args });
});

test("the bundled runtime starts node with cli.js", () => {
    const invocation = resolvePiInvocation(
        args,
        { PI_STAR_PI_NODE: "/runtime/node", PI_STAR_PI_JS: "/runtime/pi/dist/bundle/cli.js" },
        { execPath: "/usr/bin/node", script: undefined },
    );
    assert.deepEqual(invocation, {
        command: "/runtime/node",
        args: ["/runtime/pi/dist/bundle/cli.js", ...args],
    });
});

test("a node parent reuses its own script", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-star-subagent-"));
    try {
        const script = join(dir, "cli.js");
        writeFileSync(script, "");
        const invocation = resolvePiInvocation(args, {}, { execPath: "/usr/bin/node", script });
        assert.deepEqual(invocation, { command: "/usr/bin/node", args: [script, ...args] });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a standalone pi binary re-runs itself", () => {
    const invocation = resolvePiInvocation(
        args,
        {},
        { execPath: "/usr/local/bin/pi", script: "/usr/local/bin/pi" },
    );
    assert.deepEqual(invocation, { command: "/usr/local/bin/pi", args });
});

test("a generic runtime without a script falls back to PATH", () => {
    const invocation = resolvePiInvocation(args, {}, { execPath: "/usr/bin/node", script: undefined });
    assert.deepEqual(invocation, { command: "pi", args });
});

test("a Bun virtual script falls back to PATH like pi's own subagent example", () => {
    const invocation = resolvePiInvocation(
        args,
        {},
        { execPath: "/usr/bin/bun", script: "/$bunfs/root/pi" },
    );
    assert.deepEqual(invocation, { command: "pi", args });
});

test("subagent final entries follow the transcript branch and repair orphan metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-star-subagent-chain-"));
    try {
        const path = join(dir, "child.jsonl");
        const lines = [
            { type: "session", id: "child", cwd: dir },
            { type: "custom", id: "meta", parentId: "child", customType: "pi-star:subagent", data: {} },
            { type: "message", id: "u1", parentId: "meta", message: { role: "user", content: "task" } },
            { type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: "done" } },
            // Old RPC runs wrote these two as new roots.
            { type: "custom", id: "s1", parentId: null, customType: "pi-star:subagent-status", data: { status: "aborted" } },
            { type: "custom", id: "r1", parentId: null, customType: "pi-star:subagent-result", data: { status: "aborted" } },
            // A later continuation hangs off the orphan result.
            { type: "model_change", id: "m1", parentId: "r1" },
            { type: "message", id: "u2", parentId: "m1", message: { role: "user", content: "hi" } },
        ];
        writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n", "utf8");

        assert.equal(repairSubagentSessionChain(path), true);
        const repaired = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        assert.equal(repaired.find((entry) => entry.id === "s1").parentId, "a1");
        assert.equal(repaired.find((entry) => entry.id === "r1").parentId, "s1");
        assert.equal(repaired.find((entry) => entry.id === "m1").parentId, "r1");
        assert.equal(repairSubagentSessionChain(path), false, "already chained");

        appendSubagentFinalEntries(path, {
            status: "completed",
            result: "ok",
            completedAt: "2026-12-18T12:56:00.000Z",
        });
        const final = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        const [status, result] = final.slice(-2);
        assert.equal(status.customType, "pi-star:subagent-status");
        assert.equal(status.parentId, "u2");
        assert.equal(status.data.status, "completed");
        assert.equal(result.customType, "pi-star:subagent-result");
        assert.equal(result.parentId, status.id);
        assert.equal(result.data.status, "completed");
        assert.equal(final.filter((entry) => entry.type === "custom" && entry.parentId === null).length, 0);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("project profiles load only when the server says the folder is trusted", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { readProfiles } = await import("./subagent.js");
    const agentDir = mkdtempSync(join(tmpdir(), "pi-star-agents-"));
    const project = mkdtempSync(join(tmpdir(), "pi-star-project-"));
    const previousCwd = process.cwd();
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    const previousTrust = process.env.PI_STAR_PROJECT_TRUSTED;
    try {
        mkdirSync(join(project, ".pi", "agents"), { recursive: true });
        writeFileSync(
            join(project, ".pi", "agents", "review.md"),
            "---\nname: review\ndescription: review\n---\n\nReview the change.\n",
        );
        process.env.PI_CODING_AGENT_DIR = agentDir;
        process.chdir(project);

        process.env.PI_STAR_PROJECT_TRUSTED = "0";
        assert.equal(readProfiles().some((profile) => profile.name === "review"), false);

        process.env.PI_STAR_PROJECT_TRUSTED = "1";
        assert.equal(readProfiles().some((profile) => profile.name === "review"), true);
    } finally {
        process.chdir(previousCwd);
        if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
        if (previousTrust === undefined) delete process.env.PI_STAR_PROJECT_TRUSTED;
        else process.env.PI_STAR_PROJECT_TRUSTED = previousTrust;
        rmSync(agentDir, { recursive: true, force: true });
        rmSync(project, { recursive: true, force: true });
    }
});

test("profile resources are read from frontmatter and default off", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { readProfiles } = await import("./subagent.js");
    const agentDir = mkdtempSync(join(tmpdir(), "pi-star-agents-"));
    const project = mkdtempSync(join(tmpdir(), "pi-star-project-"));
    const previousCwd = process.cwd();
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    const previousTrust = process.env.PI_STAR_PROJECT_TRUSTED;
    try {
        mkdirSync(join(project, ".pi", "agents"), { recursive: true });
        writeFileSync(join(project, ".pi", "agents", "res.md"), [
            "---",
            "name: res",
            "description: resources",
            "load_skills: true",
            "skills: [review, testing]",
            "load_extensions: false",
            "mcp: on",
            "codemode: inherit",
            "prompt_mode: replace",
            "inherit_context: true",
            "run_in_background: true",
            "---",
            "",
            "Body.",
        ].join("\n"));
        process.env.PI_CODING_AGENT_DIR = agentDir;
        process.env.PI_STAR_PROJECT_TRUSTED = "1";
        process.chdir(project);

        const res = readProfiles().find((profile) => profile.name === "res");
        assert.ok(res);
        assert.equal(res.loadSkills, true);
        assert.deepEqual(res.skills, ["review", "testing"]);
        assert.equal(res.loadExtensions, false);
        assert.equal(res.mcp, "on");
        assert.equal(res.codemode, "inherit");
        assert.equal(res.promptMode, "replace");
        assert.equal(res.inheritContext, true);
        assert.equal(res.runInBackground, true);

        const builtin = readProfiles().find((profile) => profile.name === "general-purpose");
        assert.equal(builtin.loadSkills, false);
        assert.equal(builtin.loadExtensions, false);
        assert.equal(builtin.mcp, "off");
        assert.equal(builtin.codemode, "off");
        assert.equal(builtin.promptMode, "append");
        assert.equal(builtin.runInBackground, false);
    } finally {
        process.chdir(previousCwd);
        if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
        if (previousTrust === undefined) delete process.env.PI_STAR_PROJECT_TRUSTED;
        else process.env.PI_STAR_PROJECT_TRUSTED = previousTrust;
        rmSync(agentDir, { recursive: true, force: true });
        rmSync(project, { recursive: true, force: true });
    }
});

function childHarness() {
    const handlers = new Map();
    const entries = [];
    let loading = true;
    const pi = {
        on(event, handler) {
            handlers.set(event, handler);
        },
        appendEntry(customType, data) {
            // pi rejects session-bound calls made while the factory is loading.
            if (loading) throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
            entries.push({ customType, data });
        },
    };
    return { pi, handlers, entries, doneLoading: () => { loading = false; } };
}

function withSubagentEnv(meta, queued, run) {
    const previousMeta = process.env.PI_STAR_SUBAGENT_META;
    const previousQueued = process.env.PI_STAR_SUBAGENT_START_QUEUED;
    process.env.PI_STAR_SUBAGENT_META = JSON.stringify(meta);
    if (queued) process.env.PI_STAR_SUBAGENT_START_QUEUED = "1";
    try {
        run();
    } finally {
        if (previousMeta === undefined) delete process.env.PI_STAR_SUBAGENT_META;
        else process.env.PI_STAR_SUBAGENT_META = previousMeta;
        if (previousQueued === undefined) delete process.env.PI_STAR_SUBAGENT_START_QUEUED;
        else process.env.PI_STAR_SUBAGENT_START_QUEUED = previousQueued;
    }
}

test("the child writes its metadata on session_start, not during extension loading", () => {
    withSubagentEnv({ version: 1, parentSessionId: "parent" }, false, () => {
        const { pi, handlers, entries, doneLoading } = childHarness();
        piStarSubagentChild(pi);
        assert.deepEqual(entries, [], "appendEntry during loading aborts the RPC child");
        doneLoading();
        handlers.get("session_start")();
        assert.deepEqual(entries.map((entry) => entry.customType), ["pi-star:subagent", "pi-star:subagent-status"]);
        assert.equal(entries[1].data.status, "running");
        // A second session_start (reload) must not duplicate the header.
        handlers.get("session_start")();
        assert.equal(entries.length, 2);
    });
});

test("a queued child flips to running on its first agent_start", () => {
    withSubagentEnv({ version: 1, parentSessionId: "parent" }, true, () => {
        const { pi, handlers, entries, doneLoading } = childHarness();
        piStarSubagentChild(pi);
        doneLoading();
        handlers.get("session_start")();
        assert.equal(entries[1].data.status, "queued");
        handlers.get("agent_start")();
        assert.equal(entries[2].data.status, "running");
        handlers.get("agent_start")();
        assert.equal(entries.length, 3);
    });
});

test("a profile's extensions list resolves an installed package by name", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-star-subagent-pkg-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    try {
        // pi's install layout: npm packages under <agent>/npm/node_modules/<name>.
        const agent = join(root, "agent");
        const pkg = join(agent, "npm", "node_modules", "@team", "adapter");
        mkdirSync(join(pkg, "extensions"), { recursive: true });
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@team/adapter" }));
        writeFileSync(join(pkg, "extensions", "index.ts"), "export default () => {};");
        // A git package declares its entry in the pi manifest.
        const gitPkg = join(agent, "git", "github.com", "owner", "codegraph");
        mkdirSync(join(gitPkg, "src"), { recursive: true });
        writeFileSync(join(gitPkg, "package.json"), JSON.stringify({ pi: { extensions: ["./src/extension.ts", "./glob/*.ts"] } }));
        writeFileSync(join(gitPkg, "src", "extension.ts"), "export default () => {};");
        mkdirSync(agent, { recursive: true });
        writeFileSync(join(agent, "settings.json"), JSON.stringify({
            packages: ["npm:@team/adapter@1.2.3", "git:github.com/owner/codegraph"],
        }));
        process.env.PI_CODING_AGENT_DIR = agent;

        // A bare package name resolves to every extension file it declares...
        assert.deepEqual(resolveExtensionArg("@team/adapter"), [join(pkg, "extensions", "index.ts")]);
        assert.deepEqual(resolveExtensionArg("codegraph"), [join(gitPkg, "src", "extension.ts")]);
        // ...and the scoped package is also reachable by its unscoped name.
        assert.deepEqual(resolveExtensionArg("adapter"), [join(pkg, "extensions", "index.ts")]);
        // Files that only pass through stay untouched; an unknown name resolves to nothing.
        assert.equal(resolveExtensionArg("builtin:mcp"), "builtin:mcp");
        assert.equal(resolveExtensionArg("not-installed"), null);
    } finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
        rmSync(root, { recursive: true, force: true });
    }
});

// ── Read-only parents, model inheritance, resume and stop ──────────────────

const selectionEntry = (tools) => ({
    type: "custom",
    customType: "pi-star:tool-selection",
    data: { version: 1, tools },
});

test("a pin without write-capable tools is a read-only selection", () => {
    assert.equal(isReadOnlySelection(["read", "grep", "find", "ls"]), true);
    assert.equal(isReadOnlySelection(["read", "bash"]), false);
    assert.equal(isReadOnlySelection(["read", "powershell"]), false);
    // No pin, or an empty one, is not read-only: the session follows its loadout.
    assert.equal(isReadOnlySelection(undefined), false);
    assert.equal(isReadOnlySelection([]), false);
});

test("the newest tool selection wins, and a cleared one pins nothing", () => {
    const ctx = { sessionManager: { getEntries: () => [selectionEntry(["read", "bash"]), selectionEntry(["read", "ls"])] } };
    assert.deepEqual(pinnedTools(ctx), ["read", "ls"]);
    const cleared = {
        sessionManager: {
            getEntries: () => [selectionEntry(["read"]), { type: "custom", customType: "pi-star:tool-selection", data: { version: 1, cleared: true } }],
        },
    };
    assert.equal(pinnedTools(cleared), undefined);
    assert.equal(pinnedTools(undefined), undefined);
});

test("a read-only parent refuses a child that can write, and runs a read-only one", () => {
    const ctx = { sessionManager: { getEntries: () => [selectionEntry(["read", "grep", "find", "ls"])] } };
    const pi = { getActiveTools: () => ["read"] };
    assert.throws(
        () => refuseWriteCapableChild(ctx, { name: "general-purpose", tools: ["read", "bash", "edit", "write"] }, pi),
        /read-only tool selection.*"general-purpose".*"explore" or "plan"/s,
    );
    // A profile with no tools list would get write tools, so it is refused too.
    assert.throws(
        () => refuseWriteCapableChild(ctx, { name: "custom", tools: undefined }, pi),
        /read-only tool selection/,
    );
    assert.doesNotThrow(() => refuseWriteCapableChild(ctx, { name: "explore", tools: ["read", "grep", "find", "ls"] }, pi));
    // Without a read-only pin nothing is refused.
    const writable = { getActiveTools: () => ["read", "bash"] };
    assert.doesNotThrow(() => refuseWriteCapableChild({ sessionManager: { getEntries: () => [] } }, { name: "general-purpose" }, writable));
});

test("a parent that never pinned its tools is read-only when it can only read", () => {
    const ctx = { sessionManager: { getEntries: () => [] } };
    const general = { name: "general-purpose", tools: ["read", "bash"] };
    // A child spawned with `--tools read,grep` has no pin: its active set decides.
    assert.throws(
        () => refuseWriteCapableChild(ctx, general, { getActiveTools: () => ["read", "grep", "find", "ls"] }),
        /read-only tool selection/,
    );
    // A configured loadout that can write, or one this code cannot classify, runs.
    assert.doesNotThrow(() => refuseWriteCapableChild(ctx, general, { getActiveTools: () => ["read", "bash"] }));
    assert.doesNotThrow(() => refuseWriteCapableChild(ctx, general, { getActiveTools: () => ["read", "mcp__github__create_issue"] }));
    assert.equal(readOnlyParentTools(ctx, { getActiveTools: () => [] }), undefined);
    // A writable pin wins over a read-only active set.
    const pinned = { sessionManager: { getEntries: () => [selectionEntry(["read", "bash"])] } };
    assert.equal(readOnlyParentTools(pinned, { getActiveTools: () => ["read", "grep"] }), undefined);
});

test("a child without a model of its own runs on the parent's", () => {
    assert.equal(parentModelReference({ model: { provider: "anthropic", id: "claude-sonnet-4" } }), "anthropic/claude-sonnet-4");
    assert.equal(parentModelReference({}), undefined);
    assert.equal(parentModelReference(undefined), undefined);

    const profile = { name: "explore", tools: ["read"], loadSkills: false, loadExtensions: false, mcp: "off", promptMode: "append" };
    const run = { id: "child", description: "look", parentSessionId: "p", parentSessionPath: "/p.jsonl" };
    const flags = (argv) => {
        const model = argv.indexOf("--model");
        const thinking = argv.indexOf("--thinking");
        return { model: model >= 0 ? argv[model + 1] : undefined, thinking: thinking >= 0 ? argv[thinking + 1] : undefined };
    };
    // The parent's model and thinking level are the fallbacks.
    const inherited = flags(childArguments({ profile, run, sessionPath: "/child.jsonl", model: "openai/gpt-5", thinking: "high" }));
    assert.deepEqual(inherited, { model: "openai/gpt-5", thinking: "high" });
    // The profile's own choices win over the parent's.
    const own = flags(childArguments({ profile: { ...profile, model: "local/qwen3:8b", thinking: "low" }, run, model: "openai/gpt-5", thinking: "high" }));
    assert.deepEqual(own, { model: "local/qwen3:8b", thinking: "low" });
    // The call's own reference wins over both.
    const called = flags(childArguments({ profile: { ...profile, model: "local/qwen3:8b" }, run, params: { model: "openai/gpt-5" }, model: "anthropic/x", thinking: "high" }));
    assert.equal(called.model, "openai/gpt-5");
});

test("a resumed child opens its existing session file instead of creating one", () => {
    const profile = { name: "explore", tools: ["read"], loadSkills: false, loadExtensions: false, mcp: "off", promptMode: "append" };
    const run = { id: "child", description: "look", parentSessionId: "p", parentSessionPath: "/p.jsonl" };
    const fresh = childArguments({ profile, run });
    assert.deepEqual(fresh.slice(0, 2), ["--mode", "rpc"]);
    assert.equal(fresh[2], "--session-id");
    assert.equal(fresh[3], "child");
    const resumed = childArguments({ profile, run, sessionPath: "/sessions/child.jsonl" });
    assert.equal(resumed[2], "--session");
    assert.equal(resumed[3], "/sessions/child.jsonl");
    assert.equal(resumed.includes("--session-id"), false);
});

/** The tool map a fake `pi` hands back, for tools that need a session. */
function fakePi(agent, settings) {
    const tools = new Map();
    const pi = {
        on() {},
        sendMessage() {},
        getActiveTools: () => ["read"],
        registerTool: (tool) => tools.set(tool.name, tool),
    };
    return { pi, tools, agent, settings };
}

function registerInTempAgent() {
    const root = mkdtempSync(join(tmpdir(), "pi-star-subagent-tools-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    const agent = join(root, "agent");
    mkdirSync(join(agent, "agents"), { recursive: true });
    writeFileSync(join(agent, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
    process.env.PI_CODING_AGENT_DIR = agent;
    const sessionFile = join(root, "parent.jsonl");
    writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id: "parent", cwd: root })}\n`);
    return { root, agent, sessionFile, restore: () => (previous === undefined ? delete process.env.PI_CODING_AGENT_DIR : (process.env.PI_CODING_AGENT_DIR = previous)) };
}

test("stop_subagent refuses another session's child and an idle id", async () => {
    const { pi, tools, agent, settings } = fakePi();
    const env = registerInTempAgent();
    try {
        registerSubagentTools(pi);
        assert.ok(tools.has("stop_subagent"));
        const ctx = { sessionManager: { getFile: () => env.sessionFile, getSessionFile: () => env.sessionFile, getEntries: () => [] } };
        const unknown = await tools.get("stop_subagent").execute("call", { agent_id: "nope" }, undefined, () => {}, ctx);
        assert.equal(unknown.isError, true);
        assert.match(unknown.content[0].text, /Subagent not running: nope/);

        // A live run of another parent is not this session's to stop.
        const runs = globalThis[Symbol.for("pi-star.subagent.runs")] ?? new Map();
        globalThis[Symbol.for("pi-star.subagent.runs")] = runs;
        runs.set("foreign", { id: "foreign", parentSessionId: "someone-else", status: "running", proc: { stdin: { write() {} } } });
        const foreign = await tools.get("stop_subagent").execute("call", { agent_id: "foreign" }, undefined, () => {}, ctx);
        assert.equal(foreign.isError, true);
        assert.match(foreign.content[0].text, /belongs to another session/);
        runs.delete("foreign");
    } finally {
        env.restore();
        rmSync(env.root, { recursive: true, force: true });
        void agent;
        void settings;
    }
});

test("resuming an id that finds nothing names the session's own subagents", async () => {
    const { pi, tools } = fakePi();
    const env = registerInTempAgent();
    try {
        registerSubagentTools(pi);
        const ctx = {
            sessionManager: {
                getFile: () => env.sessionFile,
                getSessionFile: () => env.sessionFile,
                getEntries: () => [],
            },
        };
        const result = await tools.get("Agent").execute("call", { prompt: "keep going", description: "again", resume: "missing" }, undefined, () => {}, ctx);
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /Subagent not found: missing/);
    } finally {
        env.restore();
        rmSync(env.root, { recursive: true, force: true });
    }
});

test("two resumes of one child cannot both prompt it", async () => {
    const { pi, tools } = fakePi();
    const env = registerInTempAgent();
    const runs = globalThis[Symbol.for("pi-star.subagent.runs")] ?? new Map();
    globalThis[Symbol.for("pi-star.subagent.runs")] = runs;
    try {
        registerSubagentTools(pi);
        const ctx = { sessionManager: { getFile: () => env.sessionFile, getSessionFile: () => env.sessionFile, getEntries: () => [] } };
        // A settled run whose session file is gone cannot be resumed at all.
        globalThis[Symbol.for("pi-star.subagent.settled")] = new Map([["gone", {
            id: "gone", parentSessionId: "parent", parentSessionPath: env.sessionFile, profile: "explore",
            description: "gone", status: "completed", completedAt: "t", path: join(env.root, "missing.jsonl"),
            assistantMessages: [], waiters: [],
        }]]);
        const missingFile = await tools.get("Agent").execute("call", { prompt: "next", description: "again", resume: "gone" }, undefined, () => {}, ctx);
        assert.equal(missingFile.isError, true);
        assert.match(missingFile.content[0].text, /session file is missing/);

        // A child already running answers the same way, before anything is spawned.
        runs.set("busy", {
            id: "busy", parentSessionId: "parent", parentSessionPath: env.sessionFile, profile: "explore",
            description: "busy", status: "running", path: env.sessionFile, assistantMessages: [], waiters: [],
        });
        const busy = await tools.get("Agent").execute("call", { prompt: "next", description: "again", resume: "busy" }, undefined, () => {}, ctx);
        assert.equal(busy.isError, true);
        assert.match(busy.content[0].text, /is running/);
        runs.delete("busy");
    } finally {
        globalThis[Symbol.for("pi-star.subagent.settled")] = new Map();
        env.restore();
        rmSync(env.root, { recursive: true, force: true });
    }
});
