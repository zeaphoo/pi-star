/**
 * Project tasks for the RPC backend.
 *
 * The list is the server's scan of the manifests the project already has
 * (`package.json`, Makefile, justfile, `.vscode/tasks.json`, Cargo, Deno,
 * Taskfile) — the same list the terminal's Run button shows. The tool is a thin
 * client of the server's task API, so a task the agent starts is the same kind
 * of run the UI starts: server-owned, tail-able, and restarted by starting it
 * again. Runs keep going after the turn ends.
 *
 * The environment carries the address and the cookie the server's own pi child
 * may use (`PI_STAR_SERVER_URL`, `PI_STAR_SERVER_TOKEN`). Without them the tool
 * is not registered at all.
 *
 * `index.js` does not call `registerTaskTools` at the moment: the tool is parked,
 * with this client kept and its tests still run, so putting it back is one call.
 * The built-in harness registers its own `task` tool either way.
 */
const DEFAULT_WAIT_SECONDS = 120;
const DEFAULT_TAIL_LINES = 200;

export function serverConfig(env = process.env) {
    const url = String(env.PI_STAR_SERVER_URL || "").trim().replace(/\/+$/, "");
    const token = String(env.PI_STAR_SERVER_TOKEN || "").trim();
    return url ? { url, token } : null;
}

export async function taskApi(config, path, init = {}) {
    const response = await fetch(`${config.url}${path}`, {
        method: init.method || "GET",
        headers: {
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
            ...(config.token ? { Cookie: `pi-star-auth=${config.token}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    });
    const text = await response.text();
    let data = null;
    try {
        data = text ? JSON.parse(text) : null;
    }
    catch {
        data = null;
    }
    if (!response.ok) {
        throw new Error(data?.error || `Task request failed (HTTP ${response.status})`);
    }
    return data;
}

function normalizePath(path) {
    return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Resolve a project name (a checkout's folder name) or path to a checkout. */
export function findRepo(scan, needle) {
    const wanted = String(needle || "").trim();
    if (!wanted) throw new Error("task: pass a project name or path");
    const normalized = normalizePath(wanted);
    const repos = Array.isArray(scan?.repos) ? scan.repos : [];
    const exact = repos.filter((repo) => normalizePath(repo.root) === normalized || normalizePath(repo.name) === normalized);
    if (exact.length === 1) return exact[0].root;
    if (exact.length > 1) {
        throw new Error(`task: \`${wanted}\` matches more than one project (${exact.map((repo) => repo.root).join(", ")}); use the full path`);
    }
    const suffix = repos.filter((repo) => normalizePath(repo.root).endsWith(`/${normalized}`));
    if (suffix.length === 1) return suffix[0].root;
    if (suffix.length > 1) {
        throw new Error(`task: \`${wanted}\` matches more than one project (${suffix.map((repo) => repo.root).join(", ")}); use the full path`);
    }
    const names = repos.map((repo) => repo.name).join(", ");
    throw new Error(`task: no project \`${wanted}\`. Available: ${names || "(none)"}`);
}

/** The scan an action works on: the project root, or one named checkout. */
async function loadScan(config, cwd, project) {
    const base = `/api/tasks?cwd=${encodeURIComponent(cwd)}`;
    if (!project) return { scan: await taskApi(config, base), repo: null };
    const all = await taskApi(config, base);
    const repo = findRepo(all, project);
    return { scan: await taskApi(config, `${base}&repo=${encodeURIComponent(repo)}`), repo };
}

export function isInside(root, path) {
    const prefix = normalizePath(root);
    const target = normalizePath(path);
    return target === prefix || target.startsWith(`${prefix}/`);
}

/** The checkout the project is in, or the whole scan when asked for it. */
export function visibleTasks(scan, scope) {
    const tasks = Array.isArray(scan?.tasks) ? scan.tasks : [];
    if (scope === "workspace" || !scan?.repoRoot) return tasks;
    return tasks.filter((task) => isInside(scan.repoRoot, task.cwd));
}

export function formatList(scan, running = new Map(), scope = "repo", project = "") {
    const tasks = visibleTasks(scan, scope);
    const all = Array.isArray(scan?.tasks) ? scan.tasks : [];
    const effective = tasks.length === all.length && all.length > 0 ? "workspace" : "repo";
    const lines = [project
        ? `Tasks for project \`${project}\` in ${process.cwd()}`
        : `Tasks for ${process.cwd()} (scope: ${effective})`];
    if (tasks.length === 0) {
        lines.push("No tasks found. Projects declare them in package.json scripts, a Makefile or justfile, .vscode/tasks.json, Cargo.toml, deno.json or a Taskfile.");
        return lines.join("\n");
    }
    let currentDir = null;
    for (const task of tasks) {
        const dir = typeof task.dir === "string" ? task.dir : "";
        if (dir !== currentDir) {
            currentDir = dir;
            lines.push(dir ? `${dir}/` : ".");
        }
        const state = running.has(task.id)
            ? `  [running ${running.get(task.id).id}, pid ${running.get(task.id).pid}]`
            : "";
        lines.push(`- ${task.label}: \`${task.command}\`${state}`);
    }
    lines.push('Run one with action="run" and task=<label> (or "dir/label" when the label repeats). Use background=true for a server; starting it again restarts it.');
    if (effective === "repo" && all.length > tasks.length) {
        lines.push(`${all.length - tasks.length} more task(s) are outside this checkout; pass scope="workspace" to see them.`);
    }
    return lines.join("\n");
}

export function formatRun(run, waitedSeconds = null) {
    if (!run || typeof run !== "object") return "No run.";
    const where = run.dir ? `${run.dir} (${run.cwd})` : String(run.cwd ?? "");
    const waited = waitedSeconds === null ? "" : ` after ${waitedSeconds.toFixed(1)}s`;
    let header = run.running
        ? `\`${run.label}\` is running in ${where} (run ${run.id}, pid ${run.pid})`
        : `\`${run.label}\` exited with code ${run.exitCode ?? -1} in ${where} (run ${run.id})`;
    if (waitedSeconds !== null) header += waited;
    if (run.running && waitedSeconds !== null) {
        header += `\nIt is still running; read it with action="output" (run "${run.id}") and end it with action="stop".`;
    }
    const output = String(run.output ?? "").trimEnd();
    return output ? `${header}\n\n${output}` : header;
}

function findTask(scan, needle) {
    const tasks = Array.isArray(scan?.tasks) ? scan.tasks : [];
    const wanted = String(needle ?? "").trim();
    if (!wanted) throw new Error("task: pass the task's label or id");
    const byId = tasks.find((task) => task.id === wanted);
    if (byId) return byId;
    const lower = wanted.toLowerCase();
    // `dir/label` is how a person names one of two same-named tasks.
    const slash = wanted.lastIndexOf("/");
    if (slash > 0) {
        const dir = normalizePath(wanted.slice(0, slash).replace(/^\.\//, ""));
        const label = wanted.slice(slash + 1).toLowerCase();
        const qualified = tasks.filter((task) => normalizePath(String(task.dir ?? "")) === dir && String(task.label).toLowerCase() === label);
        if (qualified.length === 1) return qualified[0];
    }
    const matches = tasks.filter((task) => String(task.label).toLowerCase() === lower);
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) {
        const available = tasks.map((task) => task.dir ? `${task.dir}/${task.label}` : task.label).join(", ");
        throw new Error(`task: no task named \`${wanted}\`. Available: ${available || "(none)"}`);
    }
    throw new Error(`task: \`${wanted}\` matches more than one task (${matches.map((task) => task.id).join(", ")}); use the id instead`);
}

export async function executeTaskAction(config, cwd, params) {
    const action = String(params.action || "").trim().toLowerCase();
    const project = typeof params.project === "string" ? params.project.trim() : "";
    if (action === "list") {
        const { scan } = await loadScan(config, cwd, project);
        const runs = await taskApi(config, `/api/tasks/runs?cwd=${encodeURIComponent(cwd)}&tail=0`).catch(() => ({ runs: [] }));
        const running = new Map();
        for (const run of runs?.runs ?? []) {
            if (run.running) running.set(run.taskId, run);
        }
        return formatList(scan, running, typeof params.scope === "string" ? params.scope : "repo", project);
    }
    if (action === "run") {
        const { scan, repo } = await loadScan(config, cwd, project);
        const task = findTask(scan, params.task);
        const background = params.background === true;
        const timeout = Number.isFinite(params.timeout) && params.timeout > 0
            ? Math.min(Math.max(params.timeout, 1), 600)
            : DEFAULT_WAIT_SECONDS;
        const data = await taskApi(config, "/api/tasks/run", {
            method: "POST",
            body: { cwd, task: task.id, background, timeout, tail: DEFAULT_TAIL_LINES, ...(repo ? { repo } : {}) },
            // A foreground run is waited for by the server; leave room for it.
            timeoutMs: background ? 15_000 : (timeout + 20) * 1000,
        });
        return formatRun(data?.run, background ? null : data?.run?.running ? timeout : null);
    }
    if (action === "output") {
        const tail = Number.isFinite(params.tail) && params.tail > 0 ? Math.min(params.tail, 5000) : DEFAULT_TAIL_LINES;
        const runId = typeof params.run === "string" ? params.run.trim() : "";
        if (runId) {
            const data = await taskApi(config, `/api/tasks/runs/${encodeURIComponent(runId)}?tail=${tail}`);
            return formatRun(data?.run);
        }
        const { scan } = await loadScan(config, cwd, project);
        const task = findTask(scan, params.task);
        const list = await taskApi(config, `/api/tasks/runs?cwd=${encodeURIComponent(cwd)}&tail=0`);
        const runs = (list?.runs ?? []).filter((run) => run.taskId === task.id);
        const latest = runs[runs.length - 1];
        if (!latest) throw new Error(`task: "${task.label}" has no runs; start one with action="run"`);
        const data = await taskApi(config, `/api/tasks/runs/${encodeURIComponent(latest.id)}?tail=${tail}`);
        return formatRun(data?.run);
    }
    if (action === "stop") {
        const runId = typeof params.run === "string" ? params.run.trim() : "";
        let target = runId;
        if (!target) {
            const { scan } = await loadScan(config, cwd, project);
            const task = findTask(scan, params.task);
            const list = await taskApi(config, `/api/tasks/runs?cwd=${encodeURIComponent(cwd)}&tail=0`);
            const live = (list?.runs ?? []).filter((run) => run.taskId === task.id && run.running);
            target = live[live.length - 1]?.id;
            if (!target) return "Nothing to stop: that task is not running in this project.";
        }
        await taskApi(config, `/api/tasks/runs/${encodeURIComponent(target)}/stop`, { method: "POST" });
        return "Stopped.";
    }
    throw new Error(`task: unknown action \`${action}\` (use list, run, output or stop)`);
}

export function registerTaskTools(pi, env = process.env) {
    const config = serverConfig(env);
    if (!config) return;
    pi.registerTool({
        name: "task",
        label: "Task",
        description: "Run a command this project declares, instead of guessing it: `list` shows the tasks from package.json scripts, the Makefile or justfile, .vscode/tasks.json, Cargo, Deno or a Taskfile; `run` starts one in the project — with background=true for servers and watchers, which keep running after the turn and are restarted by running them again; `output` reads a run's recent log; `stop` ends it. Prefer this over `bash` for anything the project already declares.",
        parameters: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["list", "run", "output", "stop"], description: "What to do." },
                task: { type: "string", description: "A task's label (or id) from `list`." },
                run: { type: "string", description: "A run id from `list`, when a task has run more than once." },
                background: { type: "boolean", description: "Keep the task running and return at once: use it for servers and watchers." },
                timeout: { type: "number", description: `For a foreground run, seconds to wait (default ${DEFAULT_WAIT_SECONDS}); the run keeps going when the wait gives up.` },
                tail: { type: "number", description: `For "output", trailing lines to return (default ${DEFAULT_TAIL_LINES}).` },
                scope: { type: "string", enum: ["repo", "workspace"], description: 'For "list": the checkout the project is in (default) or every scanned folder. Ignored when `project` names one.' },
                project: { type: "string", description: "A checkout to work in, by folder name or path (e.g. `api`): the same list the terminal's project picker shows. Narrows the scan itself, so a large workspace cannot bury this project's tasks." },
            },
            required: ["action"],
        },
        async execute(_toolCallId, params) {
            try {
                const text = await executeTaskAction(config, process.cwd(), params || {});
                return { content: [{ type: "text", text }], details: undefined };
            }
            catch (error) {
                return {
                    content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
                    details: undefined,
                    isError: true,
                };
            }
        },
    });
}
