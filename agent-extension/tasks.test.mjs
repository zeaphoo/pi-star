import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";

import {
    executeTaskAction,
    formatList,
    formatRun,
    registerTaskTools,
    serverConfig,
    visibleTasks,
} from "./tasks.js";

const scan = {
    repoRoot: "/repo",
    manifests: ["/repo/package.json", "/repo/apps/api/package.json"],
    truncated: false,
    tasks: [
        { id: "package:#dev", label: "dev", command: "npm run dev", cwd: "/repo", dir: "", source: "package" },
        { id: "package:apps/api#dev", label: "dev", command: "npm run dev", cwd: "/repo/apps/api", dir: "apps/api", source: "package" },
        { id: "just:outside#build", label: "build", command: "just build", cwd: "/elsewhere", dir: "../elsewhere", source: "just" },
    ],
};

test("the tool is only registered when the server address is in the environment", () => {
    assert.equal(serverConfig({}), null);
    assert.deepEqual(serverConfig({ PI_STAR_SERVER_URL: "http://127.0.0.1:30151/" }), {
        url: "http://127.0.0.1:30151",
        token: "",
    });
    const tools = [];
    registerTaskTools({ registerTool: (tool) => tools.push(tool) }, {});
    assert.equal(tools.length, 0);
    registerTaskTools({ registerTool: (tool) => tools.push(tool) }, { PI_STAR_SERVER_URL: "http://127.0.0.1:30151" });
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "task");
});

test("the repo scope keeps the checkout and drops another folder", () => {
    assert.deepEqual(visibleTasks(scan, "repo").map((task) => task.id), ["package:#dev", "package:apps/api#dev"]);
    assert.equal(visibleTasks(scan, "workspace").length, 3);
});

test("the list shows the manifest folders and marks running tasks", () => {
    const text = formatList(scan, new Map([["package:#dev", { id: "abc", pid: 42 }]]), "repo");
    assert.match(text, /^Tasks for /);
    assert.match(text, /\.\n- dev: `npm run dev`  \[running abc, pid 42\]/);
    assert.match(text, /apps\/api\/\n- dev: `npm run dev`/);
    assert.match(text, /pass scope="workspace"/);
});

test("a run's header names the folder, the exit code and the log", () => {
    const text = formatRun({
        id: "r1", label: "dev", pid: 7, cwd: "/repo/apps/api", dir: "apps/api",
        running: false, exitCode: 2, output: "boom\n",
    });
    assert.match(text, /`dev` exited with code 2 in apps\/api \(\/repo\/apps\/api\) \(run r1\)/);
    assert.match(text, /boom$/);
});

test("the actions are requests to the server's task API", async () => {
    const requests = [];
    const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
            requests.push({ method: request.method, url: request.url, body, cookie: request.headers.cookie });
            const url = new URL(request.url, "http://127.0.0.1");
            response.setHeader("Content-Type", "application/json");
            if (url.pathname === "/api/tasks") {
                response.end(JSON.stringify(scan));
            } else if (url.pathname === "/api/tasks/runs") {
                response.end(JSON.stringify({ runs: [
                    { id: "live-1", taskId: "package:apps/api#dev", label: "dev", running: true, pid: 9, cwd: "/repo/apps/api", dir: "apps/api" },
                ] }));
            } else if (url.pathname === "/api/tasks/run") {
                response.end(JSON.stringify({ run: {
                    id: "run-2", label: "dev", pid: 10, cwd: "/repo/apps/api", dir: "apps/api",
                    running: true, exitCode: null, output: "listening",
                } }));
            } else if (url.pathname === "/api/tasks/runs/live-1") {
                response.end(JSON.stringify({ run: {
                    id: "live-1", label: "dev", pid: 9, cwd: "/repo/apps/api", dir: "apps/api",
                    running: true, exitCode: null, output: "ready",
                } }));
            } else if (url.pathname.endsWith("/stop")) {
                response.end(JSON.stringify({ stopped: true }));
            } else {
                response.statusCode = 404;
                response.end(JSON.stringify({ error: "Not found" }));
            }
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const config = { url: `http://127.0.0.1:${server.address().port}`, token: "secret" };
    try {
        const list = await executeTaskAction(config, "/repo", { action: "list" });
        assert.match(list, /apps\/api/);
        assert.equal(requests[0].cookie, "pi-star-auth=secret");

        const run = await executeTaskAction(config, "/repo", { action: "run", task: "apps/api/dev", background: true });
        assert.match(run, /is running in apps\/api/);
        const runRequest = requests.find((request) => request.url === "/api/tasks/run");
        assert.deepEqual(JSON.parse(runRequest.body), {
            cwd: "/repo", task: "package:apps/api#dev", background: true, timeout: 120, tail: 200,
        });

        const output = await executeTaskAction(config, "/repo", { action: "output", task: "apps/api/dev" });
        assert.match(output, /ready/);

        const stopped = await executeTaskAction(config, "/repo", { action: "stop", task: "apps/api/dev" });
        assert.equal(stopped, "Stopped.");
        assert.ok(requests.some((request) => request.url === "/api/tasks/runs/live-1/stop" && request.method === "POST"));

        await assert.rejects(
            executeTaskAction(config, "/repo", { action: "run", task: "nope" }),
            /no task named `nope`. Available: dev, apps\/api\/dev, \.\.\/elsewhere\/build/,
        );
        await assert.rejects(
            executeTaskAction(config, "/repo", { action: "run", task: "dev" }),
            /matches more than one task/,
        );
    }
    finally {
        server.close();
    }
});

test("a project name narrows the scan and travels with the run", async () => {
    const scan = {
        root: "/work",
        repoRoot: null,
        manifests: [],
        truncated: false,
        repos: [{ root: "/work/api", name: "api" }, { root: "/work/web", name: "web" }],
        tasks: [
            { id: "package:api#dev", label: "dev", command: "npm run dev", cwd: "/work/api", dir: "api", repo: "/work/api", source: "package" },
            { id: "package:web#dev", label: "dev", command: "npm run dev", cwd: "/work/web", dir: "web", repo: "/work/web", source: "package" },
        ],
    };
    const requests = [];
    const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
            requests.push({ url: request.url, body });
            const url = new URL(request.url, "http://127.0.0.1");
            response.setHeader("Content-Type", "application/json");
            if (url.pathname === "/api/tasks") {
                const repo = url.searchParams.get("repo");
                response.end(JSON.stringify({
                    ...scan,
                    tasks: repo ? scan.tasks.filter((task) => task.repo === repo) : scan.tasks,
                }));
            } else if (url.pathname === "/api/tasks/runs") {
                response.end(JSON.stringify({ runs: [] }));
            } else if (url.pathname === "/api/tasks/run") {
                response.end(JSON.stringify({ run: {
                    id: "run-api", label: "dev", pid: 11, cwd: "/work/api", dir: "api",
                    running: true, exitCode: null, output: "",
                } }));
            } else {
                response.statusCode = 404;
                response.end(JSON.stringify({ error: "Not found" }));
            }
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const config = { url: `http://127.0.0.1:${server.address().port}`, token: "" };
    try {
        const list = await executeTaskAction(config, "/work", { action: "list", project: "api" });
        assert.match(list, /Tasks for project `api` in \//);
        assert.match(list, /- dev: `npm run dev`/);
        assert.doesNotMatch(list, /web/);
        assert.ok(requests.some((request) => request.url.includes(`repo=${encodeURIComponent("/work/api")}`)));

        const run = await executeTaskAction(config, "/work", { action: "run", project: "api", task: "dev", background: true });
        assert.match(run, /is running in api/);
        const runRequest = requests.find((request) => request.url === "/api/tasks/run");
        assert.equal(JSON.parse(runRequest.body).repo, "/work/api");

        await assert.rejects(
            executeTaskAction(config, "/work", { action: "list", project: "nope" }),
            /no project `nope`. Available: api, web/,
        );
        await assert.rejects(
            executeTaskAction(config, "/work", { action: "run", task: "dev" }),
            /matches more than one task/,
        );
    }
    finally {
        server.close();
    }
});
