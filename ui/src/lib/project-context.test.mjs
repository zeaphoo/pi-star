import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { projectContextOf, relativeInside } = await jiti.import("./project-context.ts");

test("a project names its alias, or its folder, and disambiguates duplicate folders", () => {
  const projects = [
    { key: "/work/client-a/app", root: "/work/client-a/app" },
    { key: "/work/client-b/app", root: "/work/client-b/app" },
  ];
  const first = projectContextOf({ projectKey: "/work/client-a/app", projectRoot: "/work/client-a/app", cwd: "/work/client-a/app", projects });
  assert.equal(first?.displayName, "client-a/app");
  assert.equal(first?.worktreeLabel, null);
  assert.equal(first?.isMainCheckout, true);

  const aliased = projectContextOf({
    projectKey: "/work/client-a/app",
    projectRoot: "/work/client-a/app",
    cwd: "/work/client-a/app",
    projectAlias: "Storefront",
    projects,
  });
  assert.equal(aliased?.displayName, "Storefront", "the user's name wins over the folder");

  const colored = projectContextOf({
    projectKey: "/work/client-a/app",
    projectRoot: "/work/client-a/app",
    cwd: "/work/client-a/app",
    projectColor: "blue",
    projects,
  });
  assert.equal(colored?.color, "blue");
  assert.equal(projectContextOf({ projectKey: "/work/client-a/app", projectRoot: "/work/client-a/app", cwd: "/work/client-a/app" })?.color, null);
});

test("a linked worktree names its branch, and the cwd below it stays relative", () => {
  const context = projectContextOf({
    projectKey: "/work/app",
    projectRoot: "/work/app",
    cwd: "/work/app-feature/packages/web",
    worktreePath: "/work/app-feature",
    branch: "feat/login",
    worktrees: [
      { path: "/work/app", branch: "main", isMain: true },
      { path: "/work/app-feature", branch: "feat/login", isMain: false },
    ],
  });
  assert.equal(context?.isMainCheckout, false);
  assert.equal(context?.worktreeLabel, "feat/login");
  assert.equal(context?.cwdRelative, "packages/web");
  assert.equal(context?.worktreePath, "/work/app-feature");
});

test("a main checkout hides its branch, and a subdirectory keeps its relative path", () => {
  const context = projectContextOf({
    projectKey: "/work/app",
    projectRoot: "/work/app",
    cwd: "/work/app/packages/web",
    branch: "main",
    worktreePath: "/work/app",
    worktrees: [{ path: "/work/app", branch: "main", isMain: true }],
  });
  assert.equal(context?.isMainCheckout, true);
  assert.equal(context?.worktreeLabel, null);
  assert.equal(context?.branch, "main");
  assert.equal(context?.cwdRelative, "packages/web");
});

test("a worktree without a branch falls back to its folder name", () => {
  const context = projectContextOf({
    projectKey: "/work/app",
    projectRoot: "/work/app",
    cwd: "/work/app-feature",
    worktreePath: "/work/app-feature",
    branch: null,
  });
  assert.equal(context?.worktreeLabel, "app-feature");
});

test("no project root, no context; paths compare across separators and Windows drives", () => {
  assert.equal(projectContextOf({ projectKey: null, projectRoot: null, cwd: null }), null);
  assert.equal(relativeInside("C:\\work\\app", "C:/work/app/src"), "src");
  assert.equal(relativeInside("/work/app/", "/work/app"), null);
  assert.equal(relativeInside("/work/app", "/work/application"), null);
  const windows = projectContextOf({
    projectKey: "C:\\Work\\App",
    projectRoot: "C:\\Work\\App",
    cwd: "C:/work/app",
    worktreePath: "c:/work/app",
  });
  assert.equal(windows?.isMainCheckout, true);
  assert.equal(windows?.worktreeLabel, null);
});
