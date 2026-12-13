import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  dirInRepo,
  filterProjectTasks,
  groupProjectTasks,
  inRepoScope,
  isInside,
  parseTaskScan,
  taskDirCount,
} = await jiti.import("./project-tasks.ts");

const web = { id: "package:apps/web#dev", label: "dev", command: "npm run dev", cwd: "/repo/apps/web", dir: "apps/web", repo: "/repo", source: "package" };
const api = { id: "just:apps/api#dev", label: "dev", command: "just dev", cwd: "/repo/apps/api", dir: "apps/api", repo: "/repo", source: "just" };
const root = { id: "make:#build", label: "build", command: "make build", cwd: "/repo", dir: "", repo: "/repo", source: "make" };

test("the server's scan is read, and malformed entries are dropped", () => {
  const scan = parseTaskScan({
    root: "/repo",
    repos: [{ root: "/repo", name: "repo" }, { root: "/other", name: "other" }, { nope: true }],
    tasks: [
      web,
      { id: "broken", label: "no command", cwd: "/repo", dir: "", source: "package" },
      { id: "weird", label: "x", command: "y", cwd: "/repo", dir: "", source: "somewhere" },
    ],
    repoRoot: "/repo",
    manifests: ["/repo/package.json", 7],
    truncated: false,
  });
  assert.deepEqual(scan.tasks.map((task) => task.label), ["dev"]);
  assert.equal(scan.root, "/repo");
  assert.deepEqual(scan.repos.map((repo) => repo.name), ["repo", "other"]);
  assert.equal(scan.repoRoot, "/repo");
  assert.deepEqual(scan.manifests, ["/repo/package.json"]);
  assert.equal(parseTaskScan(null).tasks.length, 0);
});

test("the repo scope keeps the checkout and drops a sibling project", () => {
  const scan = {
    root: "/repo",
    repos: [{ root: "/repo", name: "repo" }],
    tasks: [root, web, { ...api, cwd: "/elsewhere/api", repo: "/elsewhere" }],
    repoRoot: "/repo",
    manifests: [],
    truncated: false,
  };
  assert.deepEqual(inRepoScope(scan).map((task) => task.id), [root.id, web.id]);
  assert.deepEqual(inRepoScope({ ...scan, repoRoot: null }).length, 3);
  assert.equal(isInside("/repo", "/repo"), true);
  assert.equal(isInside("/repo", "/repo/apps/web"), true);
  assert.equal(isInside("/repo", "/repository"), false);
  assert.equal(isInside("C:\\Repo", "c:/repo/apps"), true);
});

test("filtering ranks a label prefix above a match buried in the command", () => {
  const tasks = [
    { ...root, label: "build", command: "cargo build" },
    { ...root, id: "x", label: "dev", command: "cargo build --watch" },
  ];
  assert.deepEqual(filterProjectTasks(tasks, "dev").map((task) => task.label), ["dev"]);
  assert.deepEqual(filterProjectTasks(tasks, "cargo").map((task) => task.label), ["build", "dev"]);
  assert.deepEqual(filterProjectTasks(tasks, "zzz"), []);
  assert.equal(filterProjectTasks(tasks, "").length, 2);
});

test("one folder groups by manifest, several folders group by directory", () => {
  const single = groupProjectTasks([root, web], [], "", "source");
  assert.deepEqual(single.map((group) => group.source), ["package", "make"]);

  const multi = groupProjectTasks([web, api, root], [], "", "dir");
  assert.deepEqual(multi.map((group) => group.dir), ["", "apps/api", "apps/web"]);
  assert.equal(taskDirCount([web, api, root]), 3);
});

test("the menu lists a recent task once, then the rest of the groups", () => {
  const groups = groupProjectTasks([web, api, root], [web], "", "dir");
  assert.deepEqual(groups.map((group) => group.id), ["recent", "dir:", "dir:apps/api"]);
  assert.deepEqual(groups[1].tasks.map((task) => task.label), ["build"]);

  const filtered = groupProjectTasks([web, api, root], [web], "dev", "dir");
  assert.deepEqual(filtered.map((group) => group.id), ["dir:apps/api", "dir:apps/web"]);
});

test("a directory reads from the picked checkout's root", () => {
  const scan = {
    root: "/work",
    repos: [{ root: "/work/repo-a", name: "repo-a" }],
    tasks: [],
    repoRoot: null,
    manifests: [],
    truncated: false,
  };
  assert.equal(dirInRepo(scan, "/work/repo-a", "repo-a/apps/web"), "apps/web");
  assert.equal(dirInRepo(scan, "/work/repo-a", "repo-a"), "");
  assert.equal(dirInRepo(scan, "/work/repo-a", ""), "");
  assert.equal(dirInRepo(scan, null, "repo-a/apps/web"), "repo-a/apps/web");
});
