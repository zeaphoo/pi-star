/**
 * pi-star agent-side host extension.
 *
 * Loaded by `pi --mode rpc --extension <this file>`. It adds the few host
 * operations pi's JSONL RPC does not expose (get/set active tools, tree
 * navigation, branch fork, reload) and reports their results to the Rust
 * control channel.
 */
import net from "node:net";
import { registerSubagentTools } from "./subagent.js";
const KEY = Symbol.for("pi-star.agent-extension.control");
function state() {
    const global = globalThis;
    if (!global[KEY]) {
        global[KEY] = { socket: null, buffer: "", connecting: false };
    }
    return global[KEY];
}
function connect() {
    const store = state();
    if (store.socket && !store.socket.destroyed)
        return;
    if (store.connecting)
        return;
    const address = process.env.PI_STAR_CONTROL_ADDR;
    const token = process.env.PI_STAR_CONTROL_TOKEN;
    if (!address || !token)
        return;
    const split = address.lastIndexOf(":");
    if (split < 0)
        return;
    const host = address.slice(0, split);
    const port = Number(address.slice(split + 1));
    if (!Number.isFinite(port))
        return;
    store.connecting = true;
    const socket = net.createConnection({ host, port }, () => {
        store.connecting = false;
        socket.write(`${JSON.stringify({ type: "hello", token })}\n`);
    });
    store.socket = socket;
    socket.setNoDelay(true);
    socket.on("data", (chunk) => {
        store.buffer += chunk.toString("utf8");
        while (true) {
            const index = store.buffer.indexOf("\n");
            if (index < 0)
                break;
            const line = store.buffer.slice(0, index).replace(/\r$/, "");
            store.buffer = store.buffer.slice(index + 1);
            if (line.trim()) {
                try {
                    JSON.parse(line);
                }
                catch {
                    // The control channel only carries JSON; ignore malformed records.
                }
            }
        }
    });
    socket.on("error", () => {
        store.connecting = false;
    });
    socket.on("close", () => {
        store.connecting = false;
        store.socket = null;
        // A reload tears down the extension runtime; reconnect for the next one.
        setTimeout(() => connect(), 250).unref?.();
    });
}
function respond(id, success, data, error) {
    connect();
    const store = state();
    if (!store.socket || store.socket.destroyed)
        return;
    store.socket.write(`${JSON.stringify({ type: "response", id, success, ...(success ? { data } : { error }) })}\n`);
}
function isCommandCodeModel(model) {
    if (!model || typeof model !== "object")
        return false;
    const provider = typeof model.provider === "string" ? model.provider.trim().toLowerCase() : "";
    if (provider === "commandcode" || provider === "command-code")
        return true;
    if (typeof model.baseUrl !== "string")
        return false;
    try {
        const host = new URL(model.baseUrl).hostname.toLowerCase();
        return host === "commandcode.ai" || host.endsWith(".commandcode.ai");
    }
    catch {
        return false;
    }
}
export function addCommandCodeSessionHeader(headers, model, sessionId) {
    if (!headers || typeof headers !== "object" || !isCommandCodeModel(model))
        return;
    if (typeof sessionId !== "string" || sessionId.length === 0)
        return;
    if (Object.keys(headers).some((name) => name.toLowerCase() === "commandcode-session-id"))
        return;
    headers["CommandCode-Session-Id"] = sessionId;
}
function toolList(pi) {
    const active = new Set(pi.getActiveTools?.() ?? []);
    return (pi.getAllTools?.() ?? []).map((tool) => ({
        name: tool.name,
        label: tool.label ?? tool.name,
        description: tool.description ?? "",
        active: active.has(tool.name),
        parameters: tool.parameters ?? { type: "object", properties: {} },
        exposure: tool.exposure,
        namespace: tool.namespace,
        annotations: tool.annotations,
        sourceInfo: tool.sourceInfo,
    }));
}
function parseArgs(args) {
    const start = args.indexOf("{");
    if (start < 0)
        throw new Error("Expected a JSON request");
    return JSON.parse(args.slice(start));
}
/**
 * The tools a preset picks from. A tool selection replaces these; every other
 * active tool is carried, because it belongs to the session rather than to a
 * branch's coding loadout.
 */
const CODING_TOOL_NAMES = new Set(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"]);
/**
 * The built-in subagent tools. `registerSubagentTools()` registers them only
 * while the Agents setting is on, so finding one registered is that setting's
 * own gate: a preset cannot switch the subagent off.
 */
const SUBAGENT_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent", "stop_subagent"];
/**
 * The active tools a preset resolves to. The selection replaces the coding
 * tools; a tool pi activated on registration (`codemode`, `tool_search`, an MCP
 * tool a server switched on) stays active, and so does a registered subagent
 * tool. Carrying them first keeps the provider's prompt cache for the same set
 * of tools, as the `pi` CLI declares them. An empty selection is Chat only, and
 * `carry: false` (a subagent's profile grant) adds nothing back.
 */
export function resolveActiveTools(pi, requested, carry = true) {
    if (requested.length === 0)
        return [];
    const registered = new Set((pi.getAllTools?.() ?? []).map((tool) => tool.name));
    const carried = carry
        ? (pi.getActiveTools?.() ?? []).filter((name) => !CODING_TOOL_NAMES.has(name) && registered.has(name))
        : [];
    if (carry) {
        for (const name of SUBAGENT_TOOL_NAMES) {
            if (registered.has(name) && !carried.includes(name))
                carried.push(name);
        }
    }
    const selected = requested.filter((name) => CODING_TOOL_NAMES.has(name));
    const other = requested.filter((name) => !CODING_TOOL_NAMES.has(name));
    return [...new Set([...carried, ...other.filter((name) => registered.has(name)), ...selected])];
}
export default function piStarHost(pi) {
    connect();
    registerSubagentTools(pi);
    pi.on("before_provider_headers", (event, ctx) => {
        addCommandCodeSessionHeader(event?.headers, ctx?.model, ctx?.sessionManager?.getSessionId?.());
    });
    let compacting = false;
    pi.on("session_before_compact", () => { compacting = true; });
    pi.on("session_compact", () => { compacting = false; });
    pi.on("session_compact_failed", () => { compacting = false; });
    pi.registerCommand("pi-star-host", {
        description: "Internal: pi-star host control bridge",
        handler: async (args, ctx) => {
            let request;
            try {
                request = parseArgs(args);
            }
            catch (error) {
                return;
            }
            const id = String(request.id ?? "");
            const method = String(request.method ?? "");
            const params = request.params ?? {};
            try {
                let data = {};
                switch (method) {
                    case "get_tools":
                        data = toolList(pi);
                        break;
                    case "get_system_prompt":
                        data = { systemPrompt: String(ctx.getSystemPrompt?.() ?? "") };
                        break;
                    case "get_context_usage":
                        // pi's RPC get_state omits this (pi-web reads it from the
                        // in-process SDK), so the session toolbar asks here.
                        data = { contextUsage: ctx.getContextUsage?.() ?? null };
                        break;
                    case "set_tools": {
                        const requested = Array.isArray(params.toolNames)
                            ? params.toolNames.filter((name) => typeof name === "string")
                            : [];
                        pi.setActiveTools(resolveActiveTools(pi, requested, params.carry !== false));
                        data = toolList(pi);
                        break;
                    }
                    case "navigate_tree":
                        data = await ctx.navigateTree(String(params.targetId), {
                            ...(params.summarize === undefined ? {} : { summarize: params.summarize }),
                            ...(params.customInstructions === undefined ? {} : { customInstructions: params.customInstructions }),
                            ...(params.replaceInstructions === undefined ? {} : { replaceInstructions: params.replaceInstructions }),
                            ...(params.label === undefined ? {} : { label: params.label }),
                        });
                        break;
                    case "fork_branch":
                        data = await ctx.fork(String(params.entryId), params.position === "before" || params.position === "at"
                            ? { position: params.position }
                            : {});
                        break;
                    case "reload":
                        respond(id, true, {});
                        await ctx.reload();
                        return;
                    case "abort_compaction":
                        // The SDK exposes abortCompaction() to its own TUI, but not to
                        // extensions. Abort only while a compaction is actually running;
                        // otherwise leave the current agent run alone.
                        if (compacting)
                            ctx.abort();
                        data = {};
                        break;
                    default:
                        throw new Error(`Unknown pi-star host method: ${method}`);
                }
                respond(id, true, data);
            }
            catch (error) {
                respond(id, false, undefined, error instanceof Error ? error.message : String(error));
            }
        },
    });
}
