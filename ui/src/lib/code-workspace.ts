import { normalizeFilePathSlashes } from "./file-paths";
import { isRecord } from "./is-record";
import type { Tab } from "@/components/TabBar";
import { openFileTab, rewriteFileTabPaths } from "@/components/file-tab-state";
import type { FileLineRange } from "@/lib/file-links";

/**
 * Project-scoped code browser state.
 *
 * Unlike the right-hand file panel, a code workspace is keyed by the project
 * (and the worktree it is browsing), never by a session id. Switching between
 * sessions of the same project therefore keeps the open tabs, while switching
 * projects restores that project's previous workspace.
 */

export type MainView = "chat" | "trace" | "code" | "git" | "terminal" | "preview";

const MAIN_VIEWS: readonly MainView[] = ["chat", "trace", "code", "git", "terminal", "preview"];

function isMainView(value: unknown): value is MainView {
  return typeof value === "string" && (MAIN_VIEWS as readonly string[]).includes(value);
}

export interface CodeWorkspaceState {
  projectKey: string;
  root: string;
  tabs: Tab[];
  activeTabId: string | null;
}

const WORKSPACES_KEY = "pi-star:code-workspaces:v1";
const SESSION_VIEWS_KEY = "pi-star:session-views:v1";
const MAX_WORKSPACES = 20;
const MAX_TABS = 20;
const MAX_SESSION_VIEWS = 200;

/** Stable key for a worktree-scoped code workspace. */
export function makeCodeWorkspaceKey(projectKey: string | null | undefined, root: string): string {
  return `${projectKey ?? root}::${root}`;
}

export function emptyCodeWorkspace(projectKey: string, root: string): CodeWorkspaceState {
  return { projectKey, root, tabs: [], activeTabId: null };
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizeSessionViews(value: unknown): Record<string, MainView> {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value)
    .filter((entry): entry is [string, MainView] => entry[0].length > 0 && isMainView(entry[1]));
  return Object.fromEntries(entries.slice(-MAX_SESSION_VIEWS));
}

/** Per-session main-view memory. A session's view never leaks into another. */
export function loadSessionViews(): Record<string, MainView> {
  try {
    const stored = storage()?.getItem(SESSION_VIEWS_KEY);
    if (!stored) return {};
    return sanitizeSessionViews(JSON.parse(stored));
  } catch {
    return {};
  }
}

export function loadSessionView(sessionId: string | null | undefined): MainView {
  if (!sessionId) return "chat";
  return loadSessionViews()[sessionId] ?? "chat";
}

export function saveSessionView(sessionId: string, view: MainView): void {
  if (!sessionId || !isMainView(view)) return;
  try {
    const views = loadSessionViews();
    // Re-insert the active session last so pruning drops the oldest entries.
    delete views[sessionId];
    views[sessionId] = view;
    const entries = Object.entries(views);
    const kept = entries.length > MAX_SESSION_VIEWS
      ? Object.fromEntries(entries.slice(entries.length - MAX_SESSION_VIEWS))
      : views;
    storage()?.setItem(SESSION_VIEWS_KEY, JSON.stringify(kept));
  } catch {
    // Storage is best-effort.
  }
}

export function forgetSessionView(sessionId: string): void {
  try {
    const views = loadSessionViews();
    if (!(sessionId in views)) return;
    delete views[sessionId];
    storage()?.setItem(SESSION_VIEWS_KEY, JSON.stringify(views));
  } catch {
    // Storage is best-effort.
  }
}

/**
 * An explicit `?view=` link opens that view once, for the session it names or
 * for the first session that resolves. Regular view choices are remembered per
 * session instead of in one browser-wide value.
 */
export function loadMainViewOverride(): MainView | null {
  if (typeof window !== "undefined") {
    try {
      const view = new URL(window.location.href).searchParams.get("view");
      if (isMainView(view)) return view;
    } catch {
      // Ignore malformed locations.
    }
  }
  return null;
}

export function loadMainView(): MainView {
  return loadMainViewOverride() ?? "chat";
}

function sanitizeTab(value: unknown): Tab | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id : "";
  const label = typeof value.label === "string" ? value.label : "";
  const filePath = typeof value.filePath === "string" ? value.filePath : "";
  if (!id || !filePath) return null;
  const tab: Tab = {
    id,
    label: label || filePath.replace(/\\/g, "/").split("/").pop() || filePath,
    filePath,
    sourceSessionId: null,
  };
  if (typeof value.page === "number" && Number.isFinite(value.page)) tab.page = value.page;
  if (typeof value.viewerRevision === "number" && Number.isFinite(value.viewerRevision)) {
    tab.viewerRevision = value.viewerRevision;
  }
  if (isRecord(value.viewerState)) {
    const mode = value.viewerState.displayMode;
    if (mode === "source" || mode === "preview" || mode === "diff") {
      tab.viewerState = {
        displayMode: mode,
        ...(typeof value.viewerState.wrapLines === "boolean" ? { wrapLines: value.viewerState.wrapLines } : {}),
        scrollTop: typeof value.viewerState.scrollTop === "number" ? value.viewerState.scrollTop : 0,
        scrollLeft: typeof value.viewerState.scrollLeft === "number" ? value.viewerState.scrollLeft : 0,
      };
    }
  }
  return tab;
}

/** Read one stored workspace; exported for the right dock's per-leaf copies. */
export function sanitizeCodeWorkspace(value: unknown): CodeWorkspaceState | null {
  if (!isRecord(value)) return null;
  const projectKey = typeof value.projectKey === "string" ? value.projectKey : "";
  const root = typeof value.root === "string" ? value.root : "";
  if (!root) return null;
  const tabs = Array.isArray(value.tabs)
    ? value.tabs.map(sanitizeTab).filter((tab): tab is Tab => tab !== null).slice(-MAX_TABS)
    : [];
  const activeTabId = typeof value.activeTabId === "string" ? value.activeTabId : null;
  return {
    projectKey: projectKey || root,
    root,
    tabs,
    activeTabId: activeTabId && tabs.some((tab) => tab.id === activeTabId)
      ? activeTabId
      : tabs.at(-1)?.id ?? null,
  };
}

export function loadCodeWorkspaces(): Record<string, CodeWorkspaceState> {
  try {
    const raw = storage()?.getItem(WORKSPACES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, CodeWorkspaceState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const state = sanitizeCodeWorkspace(value);
      if (state) out[key] = state;
    }
    return out;
  } catch {
    return {};
  }
}

function trimWorkspaces(states: Record<string, CodeWorkspaceState>): Record<string, CodeWorkspaceState> {
  const keys = Object.keys(states);
  if (keys.length <= MAX_WORKSPACES) return states;
  const out: Record<string, CodeWorkspaceState> = {};
  for (const key of keys.slice(-MAX_WORKSPACES)) out[key] = states[key];
  return out;
}

export function saveCodeWorkspace(key: string, state: CodeWorkspaceState): void {
  const store = storage();
  if (!store) return;
  try {
    const current = loadCodeWorkspaces();
    // Delete first so the updated workspace becomes the most recent entry.
    delete current[key];
    current[key] = state;
    store.setItem(WORKSPACES_KEY, JSON.stringify(trimWorkspaces(current)));
  } catch {
    // A full or unavailable storage must not break browsing.
  }
}

/** Write the whole browser cache; the server state is the source of truth. */
export function saveCodeWorkspacesCache(states: Record<string, CodeWorkspaceState>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(WORKSPACES_KEY, JSON.stringify(trimWorkspaces(states)));
  } catch {
    // A full or unavailable storage must not break browsing.
  }
}

/** Open a file in the code workspace, reusing an existing tab when present. */
export function openCodeFileTab(
  state: CodeWorkspaceState,
  filePath: string,
  fileName: string,
  target: { page?: number; lines?: FileLineRange; modeHint?: "diff" } = {},
): CodeWorkspaceState {
  const tabId = `code:${normalizeFilePathSlashes(filePath)}`;
  const tabs = openFileTab(state.tabs, {
    fileName,
    filePath,
    tabId,
    page: target.page,
    lines: target.lines,
    modeHint: target.modeHint,
    sourceSessionId: null,
  });
  return { ...state, tabs, activeTabId: tabId };
}

/** Close a tab and pick a sensible neighbour when the active one closes. */
export function closeCodeTab(state: CodeWorkspaceState, tabId: string): CodeWorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  const activeTabId = state.activeTabId === tabId
    ? tabs[Math.min(index, tabs.length - 1)]?.id ?? null
    : state.activeTabId;
  return { ...state, tabs, activeTabId };
}

/** Close every open file tab; the caller's empty state shows the tree again. */
export function closeAllCodeTabs(state: CodeWorkspaceState): CodeWorkspaceState {
  if (state.tabs.length === 0) return state;
  return { ...state, tabs: [], activeTabId: null };
}

/** Keep one tab and drop every other open file tab. */
export function closeOtherCodeTabs(state: CodeWorkspaceState, keepId: string): CodeWorkspaceState {
  if (!state.tabs.some((tab) => tab.id === keepId)) return state;
  if (state.tabs.length === 1) return state;
  return {
    ...state,
    tabs: state.tabs.filter((tab) => tab.id === keepId),
    activeTabId: keepId,
  };
}

/** Drop the tabs after the active one, keeping the active tab. */
export function closeCodeTabsToRight(state: CodeWorkspaceState, activeId: string): CodeWorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === activeId);
  if (index === -1 || index === state.tabs.length - 1) return state;
  return {
    ...state,
    tabs: state.tabs.slice(0, index + 1),
    activeTabId: activeId,
  };
}

/** A move or rename on disk: every open tab of that entry (or inside it) follows. */
export function rewriteCodeWorkspacePaths(
  state: CodeWorkspaceState,
  from: string,
  to: string,
): CodeWorkspaceState {
  const tabs = state.tabs.map((tab) => {
    const [rewritten] = rewriteFileTabPaths([tab], from, to);
    return { ...rewritten, id: rewritten.id.replace(/^file:/, "code:") };
  });
  const activeTabId = tabs.find((tab) => tab.id === state.activeTabId)?.id ?? state.activeTabId;
  const changed = tabs.some((tab, index) => tab !== state.tabs[index]) || activeTabId !== state.activeTabId;
  return changed ? { ...state, tabs, activeTabId } : state;
}
