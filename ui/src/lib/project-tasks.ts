/**
 * Project tasks: what a project says it can run.
 *
 * The list is read by the server (`/api/tasks`) from `.pi-star/tasks.json`,
 * `package.json` scripts, Makefile targets and justfile recipes, and the same
 * list is what the agent's `task` tool sees. This module keeps only what the
 * menu adds on top: fuzzy search, grouping, and the tasks this browser ran
 * last.
 */

import { isRecord } from "./is-record";

export type ProjectTaskSource =
  | "package"
  | "make"
  | "just"
  | "vscode"
  | "cargo"
  | "deno"
  | "taskfile";

export interface ProjectTask {
  /** `source:dir#key`, stable for a given manifest. */
  id: string;
  label: string;
  /** The exact line written to the shell. */
  command: string;
  /** Absolute directory the command starts in. */
  cwd: string;
  /** The checkout the manifest belongs to; absent outside any repository. */
  repo?: string;
  /** The manifest's directory, relative to the project root ("" is the root). */
  dir: string;
  source: ProjectTaskSource;
  /** The script body, or the Makefile/just comment: the menu's second line. */
  detail?: string;
}

export const PROJECT_TASK_SOURCES: readonly ProjectTaskSource[] = [
  "package",
  "make",
  "just",
  "vscode",
  "cargo",
  "deno",
  "taskfile",
];

/** One checkout the scan found, for the project picker. */
export interface RepoSummary {
  root: string;
  name: string;
}

/** One scan of a project: the tasks, and the checkouts they live in. */
export interface TaskScan {
  /** The project root the scan started from. */
  root: string;
  /** Every checkout the scan walked, whether or not it produced tasks. */
  repos: RepoSummary[];
  tasks: ProjectTask[];
  /** The checkout the project root belongs to, when it belongs to one. */
  repoRoot: string | null;
  manifests: string[];
  truncated: boolean;
}

export const EMPTY_SCAN: TaskScan = {
  root: "",
  repos: [],
  tasks: [],
  repoRoot: null,
  manifests: [],
  truncated: false,
};

export function isProjectTask(value: unknown): value is ProjectTask {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.label === "string"
    && typeof value.command === "string"
    && typeof value.cwd === "string"
    && typeof value.dir === "string"
    && typeof value.source === "string"
    && PROJECT_TASK_SOURCES.includes(value.source as ProjectTaskSource);
}

/** The server's answer, with anything malformed dropped rather than rendered. */
export function parseTaskScan(value: unknown): TaskScan {
  if (!isRecord(value) || !Array.isArray(value.tasks)) return EMPTY_SCAN;
  return {
    root: typeof value.root === "string" ? value.root : "",
    repos: Array.isArray(value.repos)
      ? value.repos.filter((repo): repo is RepoSummary =>
        isRecord(repo) && typeof repo.root === "string" && typeof repo.name === "string")
      : [],
    tasks: value.tasks.filter(isProjectTask),
    repoRoot: typeof value.repoRoot === "string" && value.repoRoot ? value.repoRoot : null,
    manifests: Array.isArray(value.manifests)
      ? value.manifests.filter((path): path is string => typeof path === "string")
      : [],
    truncated: value.truncated === true,
  };
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Whether `path` is `root` or inside it. */
export function isInside(root: string, path: string): boolean {
  const prefix = normalizePath(root);
  const target = normalizePath(path);
  return target === prefix || target.startsWith(`${prefix}/`);
}

/**
 * The tasks inside the checkout the project belongs to. A workspace of ten
 * repositories should not present one list of two hundred tasks; the caller
 * offers the whole scan as a second scope.
 */
export function inRepoScope(scan: TaskScan): ProjectTask[] {
  if (!scan.repoRoot) return scan.tasks;
  return scan.tasks.filter((task) =>
    task.repo ? isInside(scan.repoRoot!, task.repo) && normalizePath(task.repo) === normalizePath(scan.repoRoot!)
      : isInside(scan.repoRoot!, task.cwd));
}

/** How many distinct manifest directories the tasks come from. */
export function taskDirCount(tasks: readonly ProjectTask[]): number {
  return new Set(tasks.map((task) => task.dir)).size;
}

const discovered = new Map<string, { at: number; scan: TaskScan }>();
const DISCOVERY_TTL_MS = 5000;

/**
 * Read the project's task list from the server, which scans its manifests.
 * `repo` narrows the scan to one checkout: in a workspace of ten repositories
 * one project's tasks must not push another's past the scan cap.
 */
export async function discoverProjectTasks(
  root: string | null,
  options: { refresh?: boolean; repo?: string | null } = {},
): Promise<TaskScan> {
  if (!root) return EMPTY_SCAN;
  const repo = options.repo ?? null;
  const key = `${root}\u0000${repo ?? ""}`;
  const cached = discovered.get(key);
  if (!options.refresh && cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.scan;
  try {
    const query = new URLSearchParams({ cwd: root });
    if (repo) query.set("repo", repo);
    const response = await fetch(`/api/tasks?${query.toString()}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return EMPTY_SCAN;
    const scan = parseTaskScan(await response.json());
    discovered.set(key, { at: Date.now(), scan });
    return scan;
  } catch {
    return EMPTY_SCAN;
  }
}

/**
 * A task's directory as it should read inside one checkout: the checkout's own
 * prefix is dropped, so `repo-a/apps/web` becomes `apps/web` once repo-a is the
 * selected project.
 */
export function dirInRepo(scan: TaskScan, repo: string | null, dir: string): string {
  if (!repo || !scan.root) return dir;
  const prefix = relativePath(scan.root, repo);
  if (!prefix) return dir;
  if (dir === prefix) return "";
  if (dir.startsWith(`${prefix}/`)) return dir.slice(prefix.length + 1);
  return dir;
}

function relativePath(root: string, path: string): string {
  const base = normalizePath(root);
  const target = normalizePath(path);
  if (target === base) return "";
  if (target.startsWith(`${base}/`)) return target.slice(base.length + 1);
  return "";
}

/** Fuzzy: every query character appears in order, label first, then command. */
export function filterProjectTasks(tasks: readonly ProjectTask[], query: string): ProjectTask[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...tasks];
  const score = (task: ProjectTask): number => {
    const label = task.label.toLowerCase();
    const haystack = `${label} ${task.command.toLowerCase()}`;
    let index = 0;
    let span = 0;
    let first = -1;
    for (const ch of needle) {
      const found = haystack.indexOf(ch, index);
      if (found === -1) return -1;
      if (first === -1) first = found;
      span = found - first;
      index = found + 1;
    }
    // A prefix match on the label is what people mean by typing "dev".
    const prefix = label.startsWith(needle) ? 0 : 1;
    return prefix * 1000 + span;
  };
  return tasks
    .map((task) => ({ task, rank: score(task) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.task);
}

export interface ProjectTaskGroup {
  /** "recent", `dir:<path>` or `source:<source>`. */
  id: string;
  kind: "recent" | "dir" | "source";
  dir?: string;
  source?: ProjectTaskSource;
  tasks: ProjectTask[];
}

/** Directories first, root before children, then alphabetically. */
function compareDirs(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "") return -1;
  if (b === "") return 1;
  const depth = a.split("/").length - b.split("/").length;
  return depth || a.localeCompare(b);
}

/**
 * The menu's groups: recent tasks first while the query is empty, then either
 * the manifest directories (a workspace, or a repository with several
 * packages) or the manifest kinds (a single folder). A task is never listed
 * twice.
 */
export function groupProjectTasks(
  tasks: readonly ProjectTask[],
  recent: readonly ProjectTask[],
  query: string,
  mode: "dir" | "source" = "source",
): ProjectTaskGroup[] {
  const seen = new Set<string>();
  const groups: ProjectTaskGroup[] = [];
  if (!query.trim()) {
    const recentTasks = recent.filter((task) => {
      if (seen.has(task.id)) return false;
      seen.add(task.id);
      return true;
    });
    if (recentTasks.length > 0) {
      groups.push({ id: "recent", kind: "recent", tasks: recentTasks });
    }
  }
  const matches = filterProjectTasks(tasks, query).filter((task) => {
    if (seen.has(task.id)) return false;
    seen.add(task.id);
    return true;
  });
  if (mode === "dir") {
    const dirs = [...new Set(matches.map((task) => task.dir))].sort(compareDirs);
    for (const dir of dirs) {
      groups.push({
        id: `dir:${dir}`,
        kind: "dir",
        dir,
        tasks: matches.filter((task) => task.dir === dir),
      });
    }
    return groups;
  }
  for (const source of PROJECT_TASK_SOURCES) {
    const items = matches.filter((task) => task.source === source);
    if (items.length > 0) groups.push({ id: `source:${source}`, kind: "source", source, tasks: items });
  }
  return groups;
}

const RECENT_KEY = "pi-star:recent-project-tasks:v1";
const RECENT_LIMIT = 6;

function recentsStore(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The tasks this project ran last, newest first; the "can't remember" half. */
export function loadRecentTasks(projectKey: string): ProjectTask[] {
  const store = recentsStore();
  if (!store || !projectKey) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(RECENT_KEY) ?? "{}");
    if (!isRecord(parsed) || !Array.isArray(parsed[projectKey])) return [];
    return parsed[projectKey].filter(isProjectTask).slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}

export function rememberRecentTask(projectKey: string, task: ProjectTask): void {
  const store = recentsStore();
  if (!store || !projectKey) return;
  try {
    const parsed: unknown = JSON.parse(store.getItem(RECENT_KEY) ?? "{}");
    const current = isRecord(parsed) ? parsed : {};
    const previous = Array.isArray(current[projectKey])
      ? current[projectKey].filter(isProjectTask)
      : [];
    const next = [task, ...previous.filter((item) => item.id !== task.id)].slice(0, RECENT_LIMIT);
    store.setItem(RECENT_KEY, JSON.stringify({ ...current, [projectKey]: next }));
  } catch {
    // A full or disabled storage must not stop a command from running.
  }
}

/** Replace one project's cached recent tasks (used when server state hydrates). */
export function saveRecentTasks(projectKey: string, tasks: readonly ProjectTask[]): void {
  const store = recentsStore();
  if (!store || !projectKey) return;
  try {
    const parsed: unknown = JSON.parse(store.getItem(RECENT_KEY) ?? "{}");
    const current = isRecord(parsed) ? parsed : {};
    const next = tasks.filter(isProjectTask).slice(0, RECENT_LIMIT);
    if (next.length === 0) delete current[projectKey];
    else current[projectKey] = next;
    store.setItem(RECENT_KEY, JSON.stringify(current));
  } catch {
    // Storage is a cache; the server state remains the source of truth.
  }
}
