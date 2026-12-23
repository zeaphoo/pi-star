/**
 * Project-scoped preview workspaces: the tabs a project keeps open, which one
 * is showing, and the web targets it visited.
 *
 * A preview tab names one thing to look at, and its kind decides what that
 * thing is. Web is the only kind the app opens today; the other three are in
 * the model now so an HTTP request, a SQLite database or a test report is another tab
 * beside the page rather than another panel with its own lifecycle — and the
 * server already registers web targets per origin, so several tabs pointing at
 * one dev server share one proxy listener and one set of cookies.
 *
 * Like the code workspace this is keyed by the project (and the checkout it
 * belongs to), not by a session: switching between sessions of one project
 * keeps the preview tabs on screen, switching projects restores that project's
 * own.
 */

import { isRecord } from "./is-record";
import { canonicalPreviewUrl } from "./preview-urls";

export type PreviewDeviceId = "fit" | "phone" | "tablet" | "desktop";

/**
 * How a web tab is loaded. `auto` lets the server's probe decide: a page that
 * refuses to be framed (or one whose cookies would be third-party) goes through
 * the proxy; everything else keeps its own origin. `direct` and `proxy` are the
 * user overruling that, for a page the probe cannot judge.
 */
export type PreviewMode = "auto" | "direct" | "proxy";

export const PREVIEW_MODES: readonly PreviewMode[] = ["auto", "direct", "proxy"];

export interface PreviewDevice {
  id: PreviewDeviceId;
  /** `null` means "whatever the pane is": the page lays itself out. */
  width: number | null;
  height: number | null;
}

/**
 * A few sizes that answer real questions: a phone's single column, a tablet's
 * split layout, a laptop's full width. Not a device database — a resize handle
 * covers everything in between.
 */
export const PREVIEW_DEVICES: readonly PreviewDevice[] = [
  { id: "fit", width: null, height: null },
  { id: "phone", width: 390, height: 844 },
  { id: "tablet", width: 768, height: 1024 },
  { id: "desktop", width: 1280, height: 800 },
];

export function previewDevice(id: PreviewDeviceId): PreviewDevice {
  return PREVIEW_DEVICES.find((device) => device.id === id) ?? PREVIEW_DEVICES[0];
}

/** What a preview tab is looking at. One kind per tab, never a mix. */
export type PreviewTabKind = "web" | "sqlite" | "http" | "report" | "dataset" | "log";

export const PREVIEW_TAB_KINDS: readonly PreviewTabKind[] = ["web", "sqlite", "http", "report", "dataset", "log"];

interface PreviewTabBase {
  id: string;
  kind: PreviewTabKind;
  /** The strip's label; the page title once the probe knows it. */
  title: string;
}

export interface WebPreviewTab extends PreviewTabBase {
  kind: "web";
  url: string;
  device: PreviewDeviceId;
  mode: PreviewMode;
}

/** One request in a project's `.http` file. */
export interface HttpPreviewTab extends PreviewTabBase {
  kind: "http";
  file: string;
  request: string;
}

/** One read-only SQLite file. */
export interface SqlitePreviewTab extends PreviewTabBase {
  kind: "sqlite";
  /** Absolute file path once chosen; empty while the tab still shows the picker. */
  source: string;
  view: "data" | "schema" | "query";
  /** The object the Data/Schema pages show. */
  table?: string;
  /** The last statement run on the Query page, so it survives a reload. */
  query?: string;
}

/** One JUnit/TAP/JSON report file. */
export interface ReportPreviewTab extends PreviewTabBase {
  kind: "report";
  path: string;
}

/** One read-only data file (CSV/TSV/JSON/JSONL/JSONC/JSON5). */
export interface DatasetPreviewTab extends PreviewTabBase {
  kind: "dataset";
  source: string;
  header?: boolean;
  view?: "table" | "tree" | "column" | "source";
  path?: string;
}

/** One read-only log source: a project log file or a task run's output ring. */
export interface LogPreviewTab extends PreviewTabBase {
  kind: "log";
  /** Empty means the picker (sources list and manual path input). */
  source: "" | "file" | "task";
  /** Relative to the project root when `source === "file"`. */
  path?: string;
  /** Task run id when `source === "task"`. */
  runId?: string;
}

export type PreviewTab =
  | WebPreviewTab
  | HttpPreviewTab
  | SqlitePreviewTab
  | ReportPreviewTab
  | DatasetPreviewTab
  | LogPreviewTab;

export type LogSourceSelection =
  | { source: "file"; path: string; title?: string }
  | { source: "task"; runId: string; title?: string };

/** What `POST /api/previews` reports about one target. */
export interface PreviewTargetInfo {
  id: string;
  project: string;
  /** The dev server's own origin. */
  origin: string;
  /** The loopback origin of the listener that proxies it. */
  proxyOrigin: string;
  probe: {
    reach: "ready" | "unreachable";
    framing: "ok" | "denied" | "unknown";
    status: number | null;
    title: string | null;
    probedAt: number;
  };
}

export interface PreviewWorkspaceState {
  projectKey: string;
  root: string;
  tabs: PreviewTab[];
  activeTabId: string | null;
  /** Web targets opened in this project, newest last; the empty state's list. */
  history: string[];
}

const WORKSPACES_KEY = "pi-star:preview-workspaces:v1";
const MAX_WORKSPACES = 20;
export const MAX_PREVIEW_HISTORY = 8;
/** Beyond this a strip is unreadable and a project is showing something else. */
export const MAX_PREVIEW_TABS = 12;

export function makePreviewWorkspaceKey(
  projectKey: string | null | undefined,
  root: string,
): string {
  return `${projectKey ?? root}::${root}`;
}

export function emptyPreviewWorkspace(projectKey: string, root: string): PreviewWorkspaceState {
  return { projectKey, root, tabs: [], activeTabId: null, history: [] };
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The strip's label for a URL before the page names itself: the host, plus the
 * path when it is not the root.
 */
export function webPreviewTitle(url: string): string {
  const canonical = canonicalPreviewUrl(url);
  if (!canonical) return url;
  const parsed = new URL(canonical);
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  return `${parsed.host}${path}`;
}

/** The origin a web tab points at, for sharing one proxy listener. */
export function webOrigin(url: string): string | null {
  const canonical = canonicalPreviewUrl(url);
  if (!canonical) return null;
  return new URL(canonical).origin;
}

function uniqueTabId(tabs: readonly PreviewTab[], base: string): string {
  let id = base;
  let index = 2;
  while (tabs.some((tab) => tab.id === id)) id = `${base}~${index++}`;
  return id;
}

function withHistory(state: PreviewWorkspaceState, url: string): string[] {
  return [...state.history.filter((entry) => entry !== url), url].slice(-MAX_PREVIEW_HISTORY);
}

/**
 * Focus the tab already showing this URL, or add one. The empty state's
 * suggestions and the terminal's detected links go through here: a link to a
 * page that is already open belongs in that page's tab, not a second copy.
 */
export function openWebPreviewTab(
  state: PreviewWorkspaceState,
  raw: string,
): PreviewWorkspaceState {
  const url = canonicalPreviewUrl(raw);
  if (!url) return state;
  // Re-opening the newest target changes nothing, so the caller's state object
  // (and its storage write) stays put; an older target moves to the end.
  const history = state.history.at(-1) === url ? state.history : withHistory(state, url);
  const existing = state.tabs.find(
    (tab): tab is WebPreviewTab => tab.kind === "web" && tab.url === url,
  );
  if (existing) {
    if (state.activeTabId === existing.id && state.history === history) return state;
    return { ...state, activeTabId: existing.id, history };
  }
  const tab: WebPreviewTab = {
    id: uniqueTabId(state.tabs, `web:${url}`),
    kind: "web",
    title: webPreviewTitle(url),
    url,
    device: "fit",
    mode: "auto",
  };
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id, history };
}

/** A new, empty web tab; the toolbar's `+`. An empty URL is a fresh composer. */
export function newWebPreviewTab(
  state: PreviewWorkspaceState,
  raw = "",
): PreviewWorkspaceState {
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const url = raw ? canonicalPreviewUrl(raw) : null;
  const tab: WebPreviewTab = {
    id: uniqueTabId(state.tabs, url ? `web:${url}` : "web:new"),
    kind: "web",
    title: url ? webPreviewTitle(url) : "",
    url: url ?? "",
    device: "fit",
    mode: "auto",
  };
  return {
    ...state,
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
    history: url ? withHistory(state, url) : state.history,
  };
}

/** A SQLite tab with no file yet: its body is the picker. */
export function newSqlitePreviewTab(state: PreviewWorkspaceState): PreviewWorkspaceState {
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const tab: SqlitePreviewTab = {
    id: uniqueTabId(state.tabs, "sqlite:new"),
    kind: "sqlite",
    title: "",
    source: "",
    view: "data",
  };
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
}

/** A data file tab with no file yet: its body is the picker. */
export function newDatasetPreviewTab(state: PreviewWorkspaceState): PreviewWorkspaceState {
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const tab: DatasetPreviewTab = {
    id: uniqueTabId(state.tabs, "dataset:new"),
    kind: "dataset",
    title: "",
    source: "",
    header: true,
    view: "table",
  };
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
}

function logFileTitle(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}

function logSourceMatches(
  tab: PreviewTab,
  selection: LogSourceSelection,
): boolean {
  if (tab.kind !== "log") return false;
  if (selection.source === "file") {
    return tab.source === "file" && tab.path === selection.path.trim();
  }
  return tab.source === "task" && tab.runId === selection.runId.trim();
}

function logTabFor(selection: LogSourceSelection, id: string): LogPreviewTab {
  if (selection.source === "file") {
    const path = selection.path.trim();
    return {
      id,
      kind: "log",
      title: selection.title?.trim() || logFileTitle(path),
      source: "file",
      path,
    };
  }
  const runId = selection.runId.trim();
  return {
    id,
    kind: "log",
    title: selection.title?.trim() || runId,
    source: "task",
    runId,
  };
}

/** A log tab with no source yet: its body is the picker. */
export function newLogPreviewTab(state: PreviewWorkspaceState): PreviewWorkspaceState {
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const tab: LogPreviewTab = {
    id: uniqueTabId(state.tabs, "log:new"),
    kind: "log",
    title: "",
    source: "",
  };
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
}

/** Open a log file, focusing an existing tab for the same path. */
export function openLogFilePreviewTab(
  state: PreviewWorkspaceState,
  path: string,
  title?: string,
): PreviewWorkspaceState {
  const selection: LogSourceSelection = { source: "file", path, title };
  if (!selection.path.trim()) return state;
  const existing = state.tabs.find((tab) => logSourceMatches(tab, selection));
  if (existing) {
    return state.activeTabId === existing.id ? state : { ...state, activeTabId: existing.id };
  }
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const id = uniqueTabId(state.tabs, `log:file:${selection.path.trim()}`);
  const tab = logTabFor(selection, id);
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
}

/** Open a task run's log, focusing an existing tab for the same run. */
export function openLogTaskPreviewTab(
  state: PreviewWorkspaceState,
  runId: string,
  title?: string,
): PreviewWorkspaceState {
  const selection: LogSourceSelection = { source: "task", runId, title };
  if (!selection.runId.trim()) return state;
  const existing = state.tabs.find((tab) => logSourceMatches(tab, selection));
  if (existing) {
    return state.activeTabId === existing.id ? state : { ...state, activeTabId: existing.id };
  }
  if (state.tabs.length >= MAX_PREVIEW_TABS) return state;
  const id = uniqueTabId(state.tabs, `log:task:${selection.runId.trim()}`);
  const tab = logTabFor(selection, id);
  return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
}

/**
 * Change one log tab's source. A duplicate already open elsewhere is focused
 * instead; a blank picker tab is folded into the duplicate so no empty tab is
 * left behind. The tab id follows the stable `log:file:` / `log:task:` form.
 */
export function setLogPreviewSource(
  state: PreviewWorkspaceState,
  tabId: string,
  selection: LogSourceSelection,
): PreviewWorkspaceState {
  if (selection.source === "file" && !selection.path.trim()) return state;
  if (selection.source === "task" && !selection.runId.trim()) return state;
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const current = state.tabs[index];
  if (current.kind !== "log") return state;
  const duplicate = state.tabs.find(
    (tab) => tab.id !== tabId && logSourceMatches(tab, selection),
  );
  if (duplicate) {
    if (current.source === "") {
      const tabs = state.tabs.filter((tab) => tab.id !== tabId);
      return { ...state, tabs, activeTabId: duplicate.id };
    }
    return { ...state, activeTabId: duplicate.id };
  }
  const others = state.tabs.filter((tab) => tab.id !== tabId);
  const base = selection.source === "file"
    ? `log:file:${selection.path.trim()}`
    : `log:task:${selection.runId.trim()}`;
  const id = uniqueTabId(others, base);
  const next = logTabFor(selection, id);
  const tabs = state.tabs.slice();
  tabs[index] = next;
  return { ...state, tabs, activeTabId: id };
}

export function updatePreviewTab(
  state: PreviewWorkspaceState,
  id: string,
  update: (tab: PreviewTab) => PreviewTab,
): PreviewWorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const next = update(state.tabs[index]);
  if (next === state.tabs[index]) return state;
  const tabs = state.tabs.slice();
  tabs[index] = next;
  return { ...state, tabs };
}

/** Close a tab; the neighbour on its right (else its left) takes over. */
export function closePreviewTab(
  state: PreviewWorkspaceState,
  id: string,
): PreviewWorkspaceState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const activeTabId = state.activeTabId === id
    ? tabs[Math.min(index, tabs.length - 1)]?.id ?? null
    : state.activeTabId;
  return { ...state, tabs, activeTabId };
}

export function setActivePreviewTab(
  state: PreviewWorkspaceState,
  id: string,
): PreviewWorkspaceState {
  if (state.activeTabId === id || !state.tabs.some((tab) => tab.id === id)) return state;
  return { ...state, activeTabId: id };
}

export function activePreviewTab(state: PreviewWorkspaceState): PreviewTab | null {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null;
}

/** Origins still shown by an open web tab (all tabs, or all but one). */
export function webOriginsInUse(
  tabs: readonly PreviewTab[],
  exceptTabId?: string,
): Set<string> {
  const origins = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind !== "web" || tab.id === exceptTabId) continue;
    const origin = webOrigin(tab.url);
    if (origin) origins.add(origin);
  }
  return origins;
}

export function setPreviewMode(
  state: PreviewWorkspaceState,
  id: string,
  mode: PreviewMode,
): PreviewWorkspaceState {
  return updatePreviewTab(state, id, (tab) =>
    tab.kind === "web" && tab.mode !== mode ? { ...tab, mode } : tab);
}

export function setPreviewDevice(
  state: PreviewWorkspaceState,
  id: string,
  device: PreviewDeviceId,
): PreviewWorkspaceState {
  return updatePreviewTab(state, id, (tab) =>
    tab.kind === "web" && tab.device !== device ? { ...tab, device } : tab);
}

// ── Storage ─────────────────────────────────────────────────────────────────

function sanitizeTab(value: unknown): PreviewTab | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  const title = typeof value.title === "string" ? value.title : "";
  // Tabs stored before the rename have `kind: "data"`; they are SQLite tabs.
  const kind = value.kind === "data" ? "sqlite" : value.kind;
  switch (kind) {
    case "web": {
      const url = typeof value.url === "string" ? canonicalPreviewUrl(value.url) : null;
      if (!url) return null;
      return {
        id,
        kind: "web",
        title: title || webPreviewTitle(url),
        url,
        device: PREVIEW_DEVICES.some((entry) => entry.id === value.device)
          ? (value.device as PreviewDeviceId)
          : "fit",
        mode: PREVIEW_MODES.includes(value.mode as PreviewMode)
          ? (value.mode as PreviewMode)
          : "auto",
      };
    }
    case "http": {
      const file = typeof value.file === "string" ? value.file : "";
      const request = typeof value.request === "string" ? value.request : "";
      if (!file || !request) return null;
      return { id, kind: "http", title: title || request, file, request };
    }
    case "sqlite": {
      // An empty source is a tab that still shows its picker; it is a valid tab.
      const source = typeof value.source === "string" ? value.source : "";
      const view = value.view === "schema" || value.view === "query" ? value.view : "data";
      const tab: SqlitePreviewTab = { id, kind: "sqlite", title: title || source, source, view };
      if (typeof value.table === "string" && value.table) tab.table = value.table;
      if (typeof value.query === "string" && value.query) tab.query = value.query;
      return tab;
    }
    case "report": {
      const path = typeof value.path === "string" ? value.path : "";
      if (!path) return null;
      return { id, kind: "report", title: title || path, path };
    }
    case "dataset": {
      const source = typeof value.source === "string" ? value.source : "";
      const tab: DatasetPreviewTab = {
        id,
        kind: "dataset",
        title: title || source,
        source,
        header: value.header !== false,
        view: value.view === "tree" || value.view === "column" || value.view === "source" ? value.view : "table",
      };
      if (typeof value.path === "string" && value.path) tab.path = value.path;
      return tab;
    }
    case "log": {
      const source = value.source;
      if (source === "") {
        return { id, kind: "log", title, source: "" };
      }
      if (source === "file") {
        const path = typeof value.path === "string" ? value.path.trim() : "";
        if (!path) return null;
        return {
          id,
          kind: "log",
          title: title || logFileTitle(path),
          source: "file",
          path,
        };
      }
      if (source === "task") {
        const runId = typeof value.runId === "string" ? value.runId.trim() : "";
        if (!runId) return null;
        return {
          id,
          kind: "log",
          title: title || runId,
          source: "task",
          runId,
        };
      }
      return null;
    }
    default:
      return null;
  }
}

export function sanitizePreviewWorkspace(value: unknown): PreviewWorkspaceState | null {
  if (!isRecord(value)) return null;
  const projectKey = typeof value.projectKey === "string" ? value.projectKey : "";
  const root = typeof value.root === "string" ? value.root : "";
  if (!root) return null;
  const history = Array.isArray(value.history)
    ? [...new Set(
        value.history
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => canonicalPreviewUrl(entry))
          .filter((entry): entry is string => entry !== null),
      )].slice(-MAX_PREVIEW_HISTORY)
    : [];
  const parsedTabs = Array.isArray(value.tabs)
    ? value.tabs.map(sanitizeTab).filter((tab): tab is PreviewTab => tab !== null)
    : [];
  // Before tabs existed a workspace held one URL; keep it as one web tab.
  const legacyUrl = typeof value.url === "string" ? canonicalPreviewUrl(value.url) : null;
  const tabs = parsedTabs.length > 0
    ? parsedTabs
    : legacyUrl
      ? [{
          id: `web:${legacyUrl}`,
          kind: "web" as const,
          title: webPreviewTitle(legacyUrl),
          url: legacyUrl,
          device: PREVIEW_DEVICES.some((entry) => entry.id === value.device)
            ? (value.device as PreviewDeviceId)
            : "fit",
          mode: PREVIEW_MODES.includes(value.mode as PreviewMode)
            ? (value.mode as PreviewMode)
            : "auto",
        }]
      : [];
  const unique: PreviewTab[] = [];
  for (const tab of tabs) {
    if (unique.some((entry) => entry.id === tab.id)) continue;
    unique.push(tab);
    if (unique.length >= MAX_PREVIEW_TABS) break;
  }
  const activeTabId = typeof value.activeTabId === "string" && unique.some((tab) => tab.id === value.activeTabId)
    ? value.activeTabId
    : unique.at(-1)?.id ?? null;
  return { projectKey: projectKey || root, root, tabs: unique, activeTabId, history };
}

export function loadPreviewWorkspaces(): Record<string, PreviewWorkspaceState> {
  try {
    const raw = storage()?.getItem(WORKSPACES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, PreviewWorkspaceState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const state = sanitizePreviewWorkspace(value);
      if (state) out[key] = state;
    }
    return out;
  } catch {
    return {};
  }
}

function trimWorkspaces(
  states: Record<string, PreviewWorkspaceState>,
): Record<string, PreviewWorkspaceState> {
  const keys = Object.keys(states);
  if (keys.length <= MAX_WORKSPACES) return states;
  const out: Record<string, PreviewWorkspaceState> = {};
  for (const key of keys.slice(-MAX_WORKSPACES)) out[key] = states[key];
  return out;
}

/** Write the whole browser cache; the server state is the source of truth. */
export function savePreviewWorkspacesCache(states: Record<string, PreviewWorkspaceState>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(WORKSPACES_KEY, JSON.stringify(trimWorkspaces(states)));
  } catch {
    // A full or unavailable storage must not break the pane.
  }
}

export function savePreviewWorkspace(key: string, state: PreviewWorkspaceState): void {
  const store = storage();
  if (!store) return;
  try {
    const current = loadPreviewWorkspaces();
    // Delete first so the updated workspace becomes the most recent entry.
    delete current[key];
    current[key] = state;
    store.setItem(WORKSPACES_KEY, JSON.stringify(trimWorkspaces(current)));
  } catch {
    // A full or unavailable storage must not break the pane.
  }
}
