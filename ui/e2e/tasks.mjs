// Project tasks: the Run button's list, its project picker, and a task opening
// in a split of the current terminal tab instead of a tab of its own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { chromiumOptions, repoRoot, startServer } from "./server.mjs";

const uiRoot = fileURLToPath(new URL("../", import.meta.url));
const root = repoRoot(uiRoot);
const artifacts = mkdtempSync(join(tmpdir(), "pi-star-tasks-e2e-"));
const agentDir = join(artifacts, "agent");
const workspace = join(artifacts, "workspace");
const repoA = join(workspace, "repo-a");
const repoB = join(workspace, "repo-b");
mkdirSync(join(agentDir, "sessions", "test"), { recursive: true });
mkdirSync(join(repoA, "sub"), { recursive: true });
mkdirSync(repoB, { recursive: true });

// A run appends a line here, so "exactly once" is a fact, not a scrollback read.
const counterFile = join(workspace, "runs.txt").replace(/\\/g, "/");
const echoCommand = `sh -c 'echo run >> ${counterFile}; echo TASK_OK'`;
const runs = () => {
  try {
    return readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
};
const waitRuns = async (count) => {
  for (let i = 0; i < 100; i += 1) {
    if (runs() === count) return;
    await delay(100);
  }
  assert.equal(runs(), count, "the task did not run");
};

// Two checkouts under one folder: the project picker exists for exactly this.
// No task file of Pi Star's own — the list is scanned from the manifests.
for (const repo of [repoA, repoB]) {
  execFileSync("git", ["init", "-q", repo], { stdio: "ignore" });
}
writeFileSync(join(repoA, "package.json"), JSON.stringify({
  scripts: { "echo-task": echoCommand, demo: "printf 'PKG_OK\\n'" },
}, null, 2));
writeFileSync(join(repoA, "sub", "package.json"), JSON.stringify({
  scripts: { where: "pwd" },
}, null, 2));
writeFileSync(join(repoB, "package.json"), JSON.stringify({
  scripts: { other: "printf 'OTHER_OK\\n'" },
}, null, 2));

const timestamp = "2026-09-05T00:00:00.000Z";
const sessionId = "tasks-project";
writeFileSync(join(agentDir, "sessions", "test", `${sessionId}.jsonl`), [
  { type: "session", version: 3, id: sessionId, timestamp, cwd: workspace },
  { type: "session_info", id: "name", parentId: null, timestamp, name: "Tasks session" },
  { type: "message", id: "message", parentId: "name", timestamp, message: { role: "user", content: "Tasks session message" } },
].map((entry) => JSON.stringify(entry)).join("\n") + "\n");

const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const base = `http://127.0.0.1:${port}`;
const { child: server, exit: serverExit } = await startServer({
  root,
  uiRoot,
  agentDir,
  port,
  artifacts,
  env: {
    HISTFILE: process.platform === "win32" ? "NUL" : "/dev/null",
    BASH_SILENCE_DEPRECATION_WARNING: "1",
    SHELL: process.platform === "win32" ? process.env.SHELL : "/bin/bash",
  },
});

let browser;
try {
  for (let i = 0; ; i += 1) {
    const response = await fetch(`${base}/api/sessions`).catch(() => null);
    if (response?.ok) break;
    assert.ok(i < 120 && server.exitCode === null, "Server did not become ready");
    await delay(500);
  }
  browser = await chromium.launch(chromiumOptions());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const openTerminal = () => page.getByRole("tab", { name: "Terminal", exact: true }).click();
  const ready = () => page.waitForFunction(() => {
    const panels = [...document.querySelectorAll(".terminal-panel")]
      .filter((element) => element.getBoundingClientRect().width > 0);
    return panels.length > 0 && panels.every((panel) => panel.dataset.status === "ready");
  });
  const openRunMenu = async () => {
    await page.getByRole("button", { name: "Run a project task", exact: true }).click();
    await page.locator(".terminal-task-menu").waitFor();
  };
  const groupNames = () => page.locator(".terminal-task-menu .terminal-task-group").allTextContents();
  /** The rows only settle once the fetched list has arrived. */
  const waitTasks = async (expected) => {
    const want = [...expected].sort();
    for (let i = 0; i < 100; i += 1) {
      const labels = await taskNames().catch(() => []);
      if (JSON.stringify([...labels].sort()) === JSON.stringify(want)) return;
      await delay(100);
    }
    assert.deepEqual([...(await taskNames())].sort(), want);
  };
  /** The menu's headers only settle once the filtered scan has arrived. */
  const waitGroups = async (expected) => {
    for (let i = 0; i < 100; i += 1) {
      const labels = await groupNames().catch(() => []);
      if (JSON.stringify(labels) === JSON.stringify(expected)) return;
      await delay(100);
    }
    assert.deepEqual(await groupNames(), expected);
  };
  const taskNames = () => page.locator(".terminal-task-menu .terminal-task-name").allTextContents();
  const pickProject = (name) => page
    .locator(".terminal-task-menu")
    .getByRole("combobox", { name: "Project" })
    .selectOption({ label: name });
  const paneCount = () => page.locator(".terminal-panel:visible").count();
  const savedWorkspace = () => page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("pi-star:terminal-workspaces:v1") || "{}");
    const panes = [];
    let tabs = 0;
    const walk = (node) => {
      if (node.kind === "pane") panes.push(node);
      else for (const child of node.children) walk(child);
    };
    for (const workspace of Object.values(all)) {
      tabs += workspace.tabs.length;
      for (const tab of workspace.tabs) walk(tab.root);
    }
    return { tabs, panes };
  });
  /** The tab's split tree, as the workspace remembers it. */
  const tabTree = () => page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("pi-star:terminal-workspaces:v1") || "{}");
    for (const workspace of Object.values(all)) {
      if (workspace.tabs?.[0]) return workspace.tabs[0].root;
    }
    return null;
  });
  const parentDirection = (node, label) => {
    if (!node || node.kind !== "split") return null;
    for (const child of node.children) {
      if (child.kind === "pane" && child.task?.label === label) return node.direction;
      const found = parentDirection(child, label);
      if (found) return found;
    }
    return null;
  };
  /** A pane's directory, as the workspace remembers it. */
  const waitPaneCwd = async (cwd) => {
    for (let i = 0; i < 100; i += 1) {
      const { panes } = await savedWorkspace();
      if (panes.some((pane) => pane.cwd === cwd)) return;
      await delay(100);
    }
    assert.fail(`no terminal pane runs in ${cwd}`);
  };

  await page.goto(`${base}/?session=${sessionId}`);
  await page.getByText("Tasks session message", { exact: true }).waitFor();
  await openTerminal();
  await ready();
  assert.equal(await paneCount(), 1);

  // Both checkouts are offered; "All projects" is the default because the
  // folder that holds them is not itself a repository.
  await openRunMenu();
  const menu = page.locator(".terminal-task-menu");
  assert.deepEqual(await groupNames(), ["repo-a", "repo-b", "repo-a/sub"]);
  assert.deepEqual(await taskNames(), ["echo-task", "demo", "other", "where"]);
  const picker = menu.getByRole("combobox", { name: "Project" });
  assert.equal(await picker.inputValue(), "");
  assert.deepEqual(await picker.locator("option").allTextContents(), ["All projects", "repo-a", "repo-b"]);

  // Picking a project keeps only its tasks, with folders read from its root.
  await pickProject("repo-a");
  await waitGroups(["Project root", "sub"]);
  assert.deepEqual(await taskNames(), ["echo-task", "demo", "where"]);
  assert.match(await menu.locator(".terminal-task-detail").first().textContent(), /^sh -c 'echo run >> /);

  // The search field is the "can't remember the name" half.
  await menu.getByRole("textbox", { name: "Search tasks" }).fill("where");
  assert.deepEqual(await taskNames(), ["where"]);

  // The manifest's own directory is the pane's directory, and the cwd follows
  // the picked project, not the workspace above it.
  await menu.locator(".terminal-task-item").first().click();
  await menu.waitFor({ state: "detached" });
  assert.equal(await paneCount(), 2, "a task splits the current terminal tab");
  // A wide window reads two terminals side by side first.
  assert.equal((await tabTree()).direction, "row");
  await waitPaneCwd(join(repoA, "sub"));

  // A task runs in a split of the current tab, not in a tab of its own.
  await openRunMenu();
  await menu.getByRole("textbox", { name: "Search tasks" }).fill("echo");
  await menu.locator(".terminal-task-item").first().click();
  await waitRuns(1);
  const afterRun = await savedWorkspace();
  assert.equal(afterRun.panes.length, 3);
  assert.equal(afterRun.tabs, 1, "still one tab");
  assert.equal(afterRun.panes.filter((pane) => pane.pending).length, 0, "the command is written once");
  assert.deepEqual(afterRun.panes.map((pane) => pane.task?.label).filter(Boolean), ["where", "echo-task"]);
  // The second split turns the corner: the task column is divided downward.
  assert.equal(parentDirection(await tabTree(), "echo-task"), "column");
  assert.equal(await page.locator(".terminal-pane-task").nth(1).textContent(), "echo-task");

  // A reload reattaches; the task is not typed a second time.
  await page.reload();
  await openTerminal();
  await ready();
  assert.equal(await paneCount(), 3, "the splits survive a reload");
  assert.equal(runs(), 1, "a reload must not run the task again");

  // Restarting a task pane runs the task again: that is what restarting a dev
  // server means, and the label is still there to say so.
  await page
    .locator(".terminal-panel", { hasText: "echo-task" })
    .getByRole("button", { name: "Restart terminal", exact: true })
    .click();
  await page.waitForFunction(() => {
    const panel = [...document.querySelectorAll(".terminal-panel")]
      .filter((element) => element.getBoundingClientRect().width > 0)
      .find((element) => (element.textContent ?? "").includes("echo-task"));
    return panel?.dataset.status === "ready";
  });
  await waitRuns(2);
  assert.equal(runs(), 2, "a restart runs the task again");

  // Switching the picker to another checkout shows that one's tasks only.
  await openRunMenu();
  await pickProject("repo-b");
  // One folder: the menu groups by manifest kind instead of by directory.
  await waitGroups(["package.json scripts"]);
  assert.deepEqual(await taskNames(), ["other"]);

  // "All projects" brings every checkout back.
  await pickProject("All projects");
  // The tasks that ran are listed under "Recently run" now, so compare the set.
  await waitTasks(["demo", "echo-task", "other", "where"]);
  assert.deepEqual([...(await taskNames())].sort(), ["demo", "echo-task", "other", "where"]);

  assert.deepEqual(errors, []);
  console.log("tasks e2e: ok");
} finally {
  await browser?.close().catch(() => {});
  server.kill("SIGTERM");
  await Promise.race([serverExit, delay(5000)]);
}
