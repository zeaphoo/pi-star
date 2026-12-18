import { isRecord } from "./is-record";
/**
 * Project-scoped Git browser state.
 *
 * The Git tab follows the selected project, not a session: switching sessions
 * inside one project keeps the chosen repository, sub-tab and selection.
 */

export type GitTab = "changes" | "history";

export interface GitWorkspaceState {
  projectKey: string;
  selectedRepoPath: string | null;
  tab: GitTab;
  selectedFilePath: string | null;
  selectedFileScope: "staged" | "unstaged" | "all";
  /**
   * The commits selected in History, newest first. One entry is a commit; a
   * longer run is a Shift-clicked range, read as its net diff.
   */
  selectedCommitShas: string[];
  selectedCommitFilePath: string | null;
}

/**
 * A history selection as one string: the commit's sha, or `oldest..newest` for
 * a run. It names the pane's tabs and the request that reads the range.
 */
export function historySelectionKey(shas: readonly string[]): string {
  if (shas.length === 0) return "";
  return shas.length === 1 ? shas[0] : `${shas[shas.length - 1]}..${shas[0]}`;
}

/**
 * The commits between a Shift-click and its anchor, inclusive and newest
 * first. An anchor that is no longer listed falls back to the clicked commit.
 */
export function commitSelectionRange(
  commits: readonly { sha: string }[],
  anchor: string | null,
  sha: string,
): string[] {
  const to = commits.findIndex((commit) => commit.sha === sha);
  const from = anchor ? commits.findIndex((commit) => commit.sha === anchor) : -1;
  if (to < 0 || from < 0) return [sha];
  const [start, end] = from <= to ? [from, to] : [to, from];
  return commits.slice(start, end + 1).map((commit) => commit.sha);
}

const STORAGE_KEY = "pi-star:git-workspaces:v1";
const MAX_WORKSPACES = 20;

export function emptyGitWorkspace(projectKey: string): GitWorkspaceState {
  return {
    projectKey,
    selectedRepoPath: null,
    tab: "changes",
    selectedFilePath: null,
    selectedFileScope: "all",
    selectedCommitShas: [],
    selectedCommitFilePath: null,
  };
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Read one stored workspace; exported for the right dock's per-leaf copies. */
export function sanitizeGitWorkspace(value: unknown, projectKey: string): GitWorkspaceState | null {
  if (!isRecord(value)) return null;
  const tab: GitTab = value.tab === "history" ? "history" : "changes";
  const scope = value.selectedFileScope;
  // Older builds stored one sha; read it as a one-commit selection so a saved
  // workspace survives the upgrade.
  const stored = Array.isArray(value.selectedCommitShas)
    ? value.selectedCommitShas.filter((sha): sha is string => typeof sha === "string")
    : typeof value.selectedCommitSha === "string"
      ? [value.selectedCommitSha]
      : [];
  const selectedCommitShas = [...new Set(stored)].slice(0, 200);
  return {
    projectKey,
    selectedRepoPath: typeof value.selectedRepoPath === "string" ? value.selectedRepoPath : null,
    tab,
    selectedFilePath: typeof value.selectedFilePath === "string" ? value.selectedFilePath : null,
    selectedFileScope: scope === "staged" || scope === "unstaged" ? scope : "all",
    selectedCommitShas,
    selectedCommitFilePath: typeof value.selectedCommitFilePath === "string"
      ? value.selectedCommitFilePath
      : null,
  };
}

export function loadGitWorkspaces(): Record<string, GitWorkspaceState> {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, GitWorkspaceState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const state = sanitizeGitWorkspace(value, key);
      if (state) out[key] = state;
    }
    return out;
  } catch {
    return {};
  }
}

/** Write the whole browser cache; the server state is the source of truth. */
export function saveGitWorkspacesCache(states: Record<string, GitWorkspaceState>): void {
  const store = storage();
  if (!store) return;
  try {
    const keys = Object.keys(states);
    const kept = keys.length <= MAX_WORKSPACES ? keys : keys.slice(-MAX_WORKSPACES);
    const out: Record<string, GitWorkspaceState> = {};
    for (const key of kept) out[key] = states[key];
    store.setItem(STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Git browsing must keep working when storage is unavailable.
  }
}

export function saveGitWorkspace(key: string, state: GitWorkspaceState): void {
  const store = storage();
  if (!store) return;
  try {
    const current = loadGitWorkspaces();
    delete current[key];
    current[key] = state;
    const keys = Object.keys(current);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_WORKSPACES))) {
      delete current[stale];
    }
    store.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Git browsing must keep working when storage is unavailable.
  }
}
