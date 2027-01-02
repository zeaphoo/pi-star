import { isRecord } from "./is-record";
/**
 * Project-scoped multi-tab, split-pane terminal layout.
 *
 * A tab is a recursive split tree. Leaves hold the server-side terminal id;
 * layout and ids survive a page reload, while the PTYs themselves are owned by
 * the Rust terminal manager.
 */

import {
  removeTreeNode,
  resizeTreeSplit,
  splitTreeLeaf,
  type SplitDirection,
  type TreeOps,
} from "./split-tree";

export type TerminalSplitDirection = SplitDirection;

export interface TerminalPaneState {
  kind: "pane";
  id: string;
  terminalId: string;
  cwd: string;
  /** A pane loaded from storage may still have a live PTY behind its id. */
  restored?: boolean;
  /**
   * The project task this pane runs. It stays on the pane for good: the label
   * says what the shell is for, and a restart runs the task again.
   */
  task?: TerminalTaskStart;
  /** The task's command has not reached this shell yet. */
  pending?: boolean;
}

export interface TerminalTaskStart {
  label: string;
  command: string;
  /** Absolute directory the command starts in. */
  cwd: string;
}

/**
 * Where the next task pane goes. A wide window reads two terminals best side
 * by side; a narrow one (a phone, a slim dock) has no width to give, so it
 * stacks. After the first split the axes alternate, which keeps a full-height
 * shell beside a column of task logs instead of halving the same direction
 * over and over.
 */
export function taskSplitDirection(paneCount: number, isMobile: boolean): TerminalSplitDirection {
  if (isMobile) return "column";
  return paneCount % 2 === 1 ? "row" : "column";
}

export interface TerminalSplitState {
  kind: "split";
  id: string;
  direction: TerminalSplitDirection;
  children: TerminalTreeNode[];
  sizes: number[];
}

export type TerminalTreeNode = TerminalPaneState | TerminalSplitState;

export interface TerminalWorkspaceTab {
  id: string;
  title?: string;
  cwd: string;
  root: TerminalTreeNode;
  activePaneId: string | null;
}

export interface TerminalWorkspaceState {
  projectKey: string;
  tabs: TerminalWorkspaceTab[];
  activeTabId: string | null;
}

const STORAGE_KEY = "pi-star:terminal-workspaces:v1";
const MAX_WORKSPACES = 20;
const MAX_TABS = 6;
const MAX_PANES = 4;

export function maxTerminalPanes(): number {
  return MAX_PANES;
}

export function maxTerminalTabs(): number {
  return MAX_TABS;
}

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function newTerminalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

export function newTerminalPane(cwd: string, restored = false): TerminalPaneState {
  return {
    kind: "pane",
    id: randomId(),
    terminalId: newTerminalId(),
    cwd,
    ...(restored ? { restored: true } : {}),
  };
}

export function newTerminalWorkspaceTab(cwd: string): TerminalWorkspaceTab {
  const pane = newTerminalPane(cwd);
  return {
    id: randomId(),
    cwd,
    root: pane,
    activePaneId: pane.id,
  };
}

/**
 * A tab whose only shell starts with a task. Running the first task of a
 * project gets its own tab — titled after the task — because there is no
 * window to split yet.
 */
export function newTaskWorkspaceTab(task: TerminalTaskStart): TerminalWorkspaceTab {
  const pane: TerminalPaneState = {
    ...newTerminalPane(task.cwd),
    task,
    pending: true,
  };
  return {
    id: randomId(),
    title: task.label,
    cwd: task.cwd,
    root: pane,
    activePaneId: pane.id,
  };
}

export function emptyTerminalWorkspace(projectKey: string): TerminalWorkspaceState {
  return { projectKey, tabs: [], activeTabId: null };
}

export function findTerminalPane(node: TerminalTreeNode, paneId: string): TerminalPaneState | null {
  if (node.kind === "pane") return node.id === paneId ? node : null;
  for (const child of node.children) {
    const found = findTerminalPane(child, paneId);
    if (found) return found;
  }
  return null;
}

export function firstTerminalPane(node: TerminalTreeNode): TerminalPaneState {
  if (node.kind === "pane") return node;
  for (const child of node.children) {
    const found = firstTerminalPane(child);
    if (found) return found;
  }
  return node as unknown as TerminalPaneState;
}

export function countTerminalPanes(node: TerminalTreeNode): number {
  if (node.kind === "pane") return 1;
  return node.children.reduce((total, child) => total + countTerminalPanes(child), 0);
}

export function collectTerminalPanes(node: TerminalTreeNode): TerminalPaneState[] {
  if (node.kind === "pane") return [node];
  return node.children.flatMap(collectTerminalPanes);
}

export function collectTerminalIds(node: TerminalTreeNode): string[] {
  if (node.kind === "pane") return [node.terminalId];
  return node.children.flatMap(collectTerminalIds);
}

export const TERMINAL_TREE_OPS: TreeOps<TerminalTreeNode> = {
  isLeaf: (node) => node.kind === "pane",
  id: (node) => node.id,
  children: (node) => node.kind === "split" ? node.children : [],
  sizes: (node) => node.kind === "split" ? node.sizes : [],
  direction: (node) => node.kind === "split" ? node.direction : "row",
  makeSplit: (children, direction, sizes) => ({ kind: "split", id: randomId(), direction, children, sizes }),
  withChildren: (node, children, sizes) => node.kind === "split" ? { ...node, children, sizes } : node,
};

/** Replace one leaf with a split holding the old and a new pane. */
export function splitTerminalPane(
  tab: TerminalWorkspaceTab,
  paneId: string,
  direction: TerminalSplitDirection,
): TerminalWorkspaceTab {
  if (countTerminalPanes(tab.root) >= MAX_PANES) return tab;
  const target = findTerminalPane(tab.root, paneId);
  if (!target) return tab;
  const added = newTerminalPane(target.cwd);
  return {
    ...tab,
    root: splitTreeLeaf(tab.root, paneId, direction, added, TERMINAL_TREE_OPS),
    activePaneId: added.id,
  };
}

/**
 * Run a task beside the pane the user is in instead of in a tab of its own:
 * a task is a shell, and several shells belong in one window's splits. The
 * new pane's directory is the task's, not the neighbour's.
 */
export function runTaskInPane(
  tab: TerminalWorkspaceTab,
  paneId: string,
  direction: TerminalSplitDirection,
  task: TerminalTaskStart,
  options: { mergeSameDirection?: boolean } = {},
): TerminalWorkspaceTab {
  if (countTerminalPanes(tab.root) >= MAX_PANES) return tab;
  const target = findTerminalPane(tab.root, paneId);
  if (!target) return tab;
  const added: TerminalPaneState = {
    ...newTerminalPane(task.cwd || target.cwd),
    task,
    pending: true,
  };
  return {
    ...tab,
    root: splitTreeLeaf(tab.root, paneId, direction, added, TERMINAL_TREE_OPS, {
      mergeSameDirection: options.mergeSameDirection === true,
    }),
    activePaneId: added.id,
  };
}

/** Remove a pane, collapse a single-child split, and pick a new active pane. */
export function closeTerminalPane(
  tab: TerminalWorkspaceTab,
  paneId: string,
): TerminalWorkspaceTab | null {
  const result = removeTreeNode(tab.root, paneId, TERMINAL_TREE_OPS);
  if (!result.node) return null;
  const activePaneId = tab.activePaneId === paneId
    ? firstTerminalPane(result.node).id
    : tab.activePaneId;
  return { ...tab, root: result.node, activePaneId };
}

export function setTerminalActivePane(
  tab: TerminalWorkspaceTab,
  paneId: string,
): TerminalWorkspaceTab {
  if (!findTerminalPane(tab.root, paneId)) return tab;
  return { ...tab, activePaneId: paneId };
}

/** Mark a pane as owning a live PTY, so a remount reattaches instead of creating. */
export function setTerminalPaneRestored(
  tab: TerminalWorkspaceTab,
  paneId: string,
  restored: boolean,
): TerminalWorkspaceTab {
  const pane = findTerminalPane(tab.root, paneId);
  if (!pane || Boolean(pane.restored) === restored) return tab;
  const next = (node: TerminalTreeNode): TerminalTreeNode => {
    if (node.kind === "pane") return node.id === paneId ? { ...node, restored } : node;
    return { ...node, children: node.children.map(next) };
  };
  return { ...tab, root: next(tab.root) };
}

/**
 * The shell has the task's command; a reload must not type it again. The task
 * itself stays: a restart is exactly "run it again".
 */
export function markTerminalPaneCommandSent(
  tab: TerminalWorkspaceTab,
  paneId: string,
): TerminalWorkspaceTab {
  const pane = findTerminalPane(tab.root, paneId);
  if (!pane?.pending) return tab;
  const next = (node: TerminalTreeNode): TerminalTreeNode => {
    if (node.kind === "pane") {
      return node.id === paneId ? { ...node, pending: false } : node;
    }
    return { ...node, children: node.children.map(next) };
  };
  return { ...tab, root: next(tab.root) };
}

/** Persist the directory a live shell has moved to. */
export function setTerminalPaneCwd(
  tab: TerminalWorkspaceTab,
  paneId: string,
  cwd: string,
): TerminalWorkspaceTab {
  const pane = findTerminalPane(tab.root, paneId);
  if (!pane || !cwd || pane.cwd === cwd) return tab;
  const next = (node: TerminalTreeNode): TerminalTreeNode => {
    if (node.kind === "pane") return node.id === paneId ? { ...node, cwd } : node;
    return { ...node, children: node.children.map(next) };
  };
  return {
    ...tab,
    cwd: tab.activePaneId === paneId ? cwd : tab.cwd,
    root: next(tab.root),
  };
}

/** Give a pane a fresh terminal id after its PTY was restarted. */
export function replaceTerminalPaneId(
  tab: TerminalWorkspaceTab,
  paneId: string,
): TerminalWorkspaceTab {
  const next = (node: TerminalTreeNode): TerminalTreeNode => {
    if (node.kind === "pane") {
      // A fresh shell for a task pane runs the task again; that is what
      // restarting a dev server means.
      return node.id === paneId
        ? { ...node, terminalId: newTerminalId(), restored: false, ...(node.task ? { pending: true } : {}) }
        : node;
    }
    return { ...node, children: node.children.map(next) };
  };
  return { ...tab, root: next(tab.root) };
}

export function resizeTerminalSplit(
  node: TerminalTreeNode,
  splitId: string,
  sizes: number[],
): TerminalTreeNode {
  return resizeTreeSplit(node, splitId, sizes, TERMINAL_TREE_OPS);
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizeNode(value: unknown, remaining: { count: number }): TerminalTreeNode | null {
  if (!isRecord(value) || remaining.count >= MAX_PANES) return null;
  if (value.kind === "pane") {
    const id = typeof value.id === "string" ? value.id : "";
    const terminalId = typeof value.terminalId === "string" ? value.terminalId : "";
    const cwd = typeof value.cwd === "string" ? value.cwd : "";
    if (!id || !/^[a-f0-9]{32}$/.test(terminalId) || !cwd) return null;
    remaining.count += 1;
    const task = isRecord(value.task)
      && typeof value.task.label === "string" && value.task.label
      && typeof value.task.command === "string" && value.task.command
      ? {
        label: value.task.label,
        command: value.task.command,
        cwd: typeof value.task.cwd === "string" && value.task.cwd ? value.task.cwd : cwd,
      }
      : undefined;
    return {
      kind: "pane",
      id,
      terminalId,
      cwd,
      restored: true,
      ...(task ? { task, pending: value.pending === true } : {}),
    };
  }
  if (value.kind === "split") {
    const id = typeof value.id === "string" ? value.id : "";
    const direction: TerminalSplitDirection = value.direction === "column" ? "column" : "row";
    if (!id || !Array.isArray(value.children)) return null;
    const children: TerminalTreeNode[] = [];
    for (const child of value.children) {
      const node = sanitizeNode(child, remaining);
      if (node) children.push(node);
      if (children.length >= 4) break;
    }
    if (children.length < 2) return children[0] ?? null;
    const rawSizes = Array.isArray(value.sizes) ? value.sizes : [];
    const sizes = children.map((_, index) => {
      const size = Number(rawSizes[index]);
      return Number.isFinite(size) && size > 0 ? size : 1 / children.length;
    });
    const total = sizes.reduce((sum, size) => sum + size, 0) || 1;
    return {
      kind: "split",
      id,
      direction,
      children,
      sizes: sizes.map((size) => size / total),
    };
  }
  return null;
}

function sanitizeTab(value: unknown): TerminalWorkspaceTab | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const cwd = typeof value.cwd === "string" ? value.cwd : "";
  if (!id || !cwd) return null;
  const root = sanitizeNode(value.root, { count: 0 });
  if (!root) return null;
  const activePaneId = typeof value.activePaneId === "string" && findTerminalPane(root, value.activePaneId)
    ? value.activePaneId
    : firstTerminalPane(root).id;
  return {
    id,
    ...(typeof value.title === "string" && value.title ? { title: value.title } : {}),
    cwd,
    root,
    activePaneId,
  };
}

/** Read one stored workspace; exported for the right dock's per-leaf copies. */
export function sanitizeTerminalWorkspace(value: unknown, projectKey: string): TerminalWorkspaceState | null {
  if (!isRecord(value)) return null;
  const tabs = (Array.isArray(value.tabs) ? value.tabs : [])
    .map(sanitizeTab)
    .filter((tab): tab is TerminalWorkspaceTab => tab !== null)
    .slice(0, MAX_TABS);
  const activeTabId = typeof value.activeTabId === "string" && tabs.some((tab) => tab.id === value.activeTabId)
    ? value.activeTabId
    : tabs[0]?.id ?? null;
  return { projectKey, tabs, activeTabId };
}

export function loadTerminalWorkspaces(): Record<string, TerminalWorkspaceState> {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, TerminalWorkspaceState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const workspace = sanitizeTerminalWorkspace(value, key);
      if (workspace) out[key] = workspace;
    }
    return out;
  } catch {
    return {};
  }
}

/** Write the whole browser cache; the server state is the source of truth. */
export function saveTerminalWorkspacesCache(states: Record<string, TerminalWorkspaceState>): void {
  const store = storage();
  if (!store) return;
  try {
    const entries = Object.entries(states).filter(([, state]) => state.tabs.length > 0 || state.activeTabId !== null);
    store.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_WORKSPACES))));
  } catch {
    // Terminal browsing must keep working when storage is unavailable.
  }
}

export function saveTerminalWorkspace(key: string, state: TerminalWorkspaceState): void {
  const store = storage();
  if (!store) return;
  try {
    const current = loadTerminalWorkspaces();
    delete current[key];
    current[key] = state;
    const keys = Object.keys(current);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_WORKSPACES))) {
      delete current[stale];
    }
    store.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Terminal browsing must keep working when storage is unavailable.
  }
}
