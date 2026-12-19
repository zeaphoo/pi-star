/**
 * The project a view belongs to, for the small context rows the chat, the
 * workbench views and the right dock show. Pure and client-safe: the caller
 * hands in the sidebar's project report and the selected session's own
 * checkout data; nothing here reads the DOM or opens a connection.
 */

import { describeProjectChoices, type ProjectChoice, type WorktreeChoice } from "./new-session-context";
import { projectNameOf } from "./session-tree";
import type { ProjectColorId } from "./project-settings";

export interface ProjectContext {
  projectKey: string;
  /** The project root (the main repository root for a git project). */
  projectRoot: string;
  /** The project's display name: a user alias, else its folder name, disambiguated when two projects share one. */
  displayName: string;
  /** The project's identity color, or null for the theme default. */
  color: ProjectColorId | null;
  /** The directory the current view works in (a worktree, or a project subdirectory). */
  cwd: string | null;
  /** `cwd` below the current checkout, when it is a subdirectory; null at its root. */
  cwdRelative: string | null;
  /** The checkout holding `cwd` (the main checkout, a linked worktree, or null for a non-git project). */
  worktreePath: string | null;
  /** A linked worktree's branch (or folder name); null in the main checkout. */
  worktreeLabel: string | null;
  isMainCheckout: boolean;
  branch: string | null;
  /** The project's checkouts, when the sidebar listed them. */
  worktrees: readonly WorktreeChoice[];
}

export interface ProjectContextInput {
  projectKey: string | null;
  projectRoot: string | null;
  cwd: string | null;
  /** The sidebar's alias for the project, when it has one. */
  projectAlias?: string | null;
  /** The project's identity color, when it has one. */
  projectColor?: ProjectColorId | null;
  /** Every project the sidebar knows: names are disambiguated against these. */
  projects?: readonly ProjectChoice[];
  /** The checkout of `cwd`, server-resolved. */
  worktreePath?: string | null;
  /** `cwd` is a linked checkout (the session's own report). */
  isWorktree?: boolean;
  branch?: string | null;
  worktrees?: readonly WorktreeChoice[] | null;
}

/** `/a/b/` and `\a\b` read alike; a Windows drive root keeps its slash. */
function normalizePath(path: string): string {
  let value = path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (value === "") value = "/";
  if (/^[a-zA-Z]:$/.test(value)) value += "/";
  return value;
}

/** A path comparison for display only: Windows drives compare case-insensitively. */
function samePath(left: string, right: string): boolean {
  const a = normalizePath(left);
  const b = normalizePath(right);
  return /^[a-zA-Z]:\//.test(a) && /^[a-zA-Z]:\//.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The part of `path` below `root`, or null when it is not inside it. */
export function relativeInside(root: string | null, path: string | null): string | null {
  if (!root || !path) return null;
  const base = normalizePath(root);
  const target = normalizePath(path);
  const prefix = base.endsWith("/") ? base : `${base}/`;
  if (target === base || !target.startsWith(prefix)) return null;
  return target.slice(prefix.length) || null;
}

/**
 * The view's project. Null without a project root: a fresh page or a folder
 * the server could not identify shows no context row.
 */
export function projectContextOf(input: ProjectContextInput): ProjectContext | null {
  const projectRoot = input.projectRoot?.trim() || null;
  if (!projectRoot) return null;
  const projectKey = input.projectKey ?? projectRoot;
  // A user's alias wins; otherwise the sidebar's disambiguated name (a
  // duplicate folder name gets its parent as a note) is what people see there.
  const described = describeProjectChoices(input.projects ?? []).find(
    (entry) => entry.choice.key === projectKey || samePath(entry.choice.root, projectRoot),
  );
  const fallbackName = input.projectAlias?.trim() || projectNameOf(projectRoot);
  const displayName = input.projectAlias?.trim()
    ? input.projectAlias.trim()
    : described?.note
      ? `${described.note}/${described.name}`
      : described?.name ?? fallbackName;

  const worktreePath = input.worktreePath ?? (input.isWorktree ? input.cwd : null);
  const isMainCheckout = worktreePath === null || samePath(worktreePath, projectRoot);
  const worktrees = input.worktrees ?? [];
  const branch = input.branch
    ?? worktrees.find((worktree) => worktreePath !== null && samePath(worktree.path, worktreePath))?.branch
    ?? null;
  const worktreeLabel = isMainCheckout
    ? null
    : branch || projectNameOf(worktreePath ?? input.cwd ?? "") || null;

  return {
    projectKey,
    projectRoot,
    displayName,
    color: input.projectColor ?? described?.choice.color ?? null,
    cwd: input.cwd,
    cwdRelative: relativeInside(worktreePath ?? projectRoot, input.cwd),
    worktreePath: isMainCheckout ? null : worktreePath,
    worktreeLabel,
    isMainCheckout,
    branch,
    worktrees,
  };
}
