import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  commitSelectionRange,
  emptyGitWorkspace,
  historySelectionKey,
  loadGitWorkspaces,
  saveGitWorkspace,
} = await jiti.import("./git-workspace.ts");

function installStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  globalThis.window = {
    localStorage: {
      getItem(key) {
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        values.set(key, value);
      },
      removeItem(key) {
        values.delete(key);
      },
    },
  };
  return values;
}

test("an empty store has no workspace", () => {
  installStorage();
  assert.deepEqual(loadGitWorkspaces(), {});
});

test("a workspace round-trips by project key", () => {
  installStorage();
  const state = {
    ...emptyGitWorkspace("/repo"),
    selectedRepoPath: "/repo",
    tab: "history",
    selectedFilePath: "src/app.ts",
    selectedFileScope: "staged",
    selectedCommitShas: ["def5678", "abc1234"],
    selectedCommitFilePath: "src/app.ts",
  };
  saveGitWorkspace("/repo", state);
  assert.deepEqual(loadGitWorkspaces()["/repo"], state);
});

test("malformed tab and scope values fall back to the defaults", () => {
  installStorage({
    "pi-star:git-workspaces:v1": JSON.stringify({
      "/repo": {
        selectedRepoPath: "/repo",
        tab: "unknown",
        selectedFileScope: "unknown",
      },
    }),
  });
  assert.deepEqual(loadGitWorkspaces()["/repo"], {
    projectKey: "/repo",
    selectedRepoPath: "/repo",
    tab: "changes",
    selectedFilePath: null,
    selectedFileScope: "all",
    selectedCommitShas: [],
    selectedCommitFilePath: null,
  });
});

test("an older workspace's single commit becomes a one-commit selection", () => {
  installStorage({
    "pi-star:git-workspaces:v1": JSON.stringify({
      "/repo": { selectedCommitSha: "abc1234", selectedCommitFilePath: "src/app.ts" },
    }),
  });
  const state = loadGitWorkspaces()["/repo"];
  assert.deepEqual(state.selectedCommitShas, ["abc1234"]);
  assert.equal(state.selectedCommitFilePath, "src/app.ts");
});

test("a history selection is one sha, or the run's two ends", () => {
  assert.equal(historySelectionKey([]), "");
  assert.equal(historySelectionKey(["a1"]), "a1");
  assert.equal(historySelectionKey(["new", "mid", "old"]), "old..new");
});

test("a Shift-click selects the commits between its anchor and the click", () => {
  const commits = ["a", "b", "c", "d"].map((sha) => ({ sha }));
  assert.deepEqual(commitSelectionRange(commits, "a", "c"), ["a", "b", "c"]);
  assert.deepEqual(commitSelectionRange(commits, "c", "a"), ["a", "b", "c"], "either direction");
  assert.deepEqual(commitSelectionRange(commits, null, "b"), ["b"]);
  assert.deepEqual(commitSelectionRange(commits, "gone", "b"), ["b"]);
});
