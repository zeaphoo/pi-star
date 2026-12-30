"use client";

import type { MessageKey } from "@/lib/i18n/types";
import { useEffect, useImperativeHandle, useLayoutEffect, useState, useCallback, useMemo, useRef, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref, type RefObject } from "react";
import type { SessionInfo } from "@/lib/types";
import { isHiddenRelation, listSessionFamilies, type SessionFamily } from "@/lib/session-family";
import {
  PROJECT_COLOR_IDS,
  type ProjectAppearancePatch,
  type ProjectColorId,
  type ProjectSettingsEntry,
} from "@/lib/project-settings";
import { dispatchSessionRowContextMenu } from "@/lib/session-row-context-menu";
import { getProjectActivity, getRecentProjects } from "@/lib/project-groups";
import { workspaceKeyOf } from "@/lib/workspace-memory";
import {
  adjacentProjectMove,
  archivedFamilyIds,
  buildArchiveRows,
  buildSessionTree,
  effectiveGroupExpansion,
  familiesToArchive,
  familiesToDelete,
  familyIds,
  forgetKeptOpenGroups,
  forgetShownMoreOfFolded,
  isFamilyArchived,
  isGroupExpanded,
  keepOutgoingGroupOpen,
  nextProjectKeysToRecord,
  PINNED_MORE_KEY,
  showLessFamilies,
  showMoreFamilies,
  projectNameOf,
  type SidebarProject,
  type SidebarRow,
} from "@/lib/session-tree";
import {
  forgetRetiredSidebarKeys,
  loadArchiveCollapsed,
  loadGroupExpansion,
  loadPinnedCollapsed,
  saveArchiveCollapsed,
  saveGroupExpansion,
  savePinnedCollapsed,
  loadSidebarMode,
  saveSidebarMode,
  type SidebarMode,
} from "@/lib/sidebar-prefs";
import {
  deleteProjectSessions,
  forkFailureMessage,
  projectNameMenuEntries,
  sessionMenuEntries,
  type SessionMenuActionId,
  worktreeCreateFailure,
} from "@/lib/sidebar-actions";
import { shortenPath } from "@/lib/display-path";
import { splitBeforeForkSuffix } from "@/lib/session-fork-name";
import {
  mergeProjectChoices,
  newSessionContextKey,
  newSessionTargetForProject,
  projectForCwd,
  withProjectAlias,
  type NewSessionContext,
  type NewSessionOptions,
  type NewSessionTarget,
  type ProjectChoice,
  type WorktreeChoice,
} from "@/lib/new-session-context";
import {
  chunkForSessionUiRequests,
  MAX_PROJECT_ORDER_KEYS,
  MAX_SESSION_UI_IDS_PER_REQUEST,
  type ProjectMovePosition,
  type SessionUiStateRequest,
} from "@/lib/session-ui-state-shared";
import { countFaviconUnread, syncFaviconBadge } from "@/lib/favicon-badge";
import { focusIfLost } from "@/lib/stacked-dialog";
import { noteRunningPoll } from "@/lib/page-debug";
import { subscribe as subscribeBus } from "@/lib/stream-bus";
import { subscribeFontPreferences } from "@/hooks/useFontPreferences";
import { useI18n } from "@/hooks/useI18n";
import { useShortcuts, shortcutTitle } from "@/hooks/shortcuts-context";
import { ShortcutBadge } from "./ShortcutHint";
import { useIsMobile, useTouchRows } from "@/hooks/useIsMobile";
import { useSessionUiState } from "@/hooks/useSessionUiState";
import { archiveViewState, useSidebarMotion } from "@/hooks/useSidebarMotion";
import { DirectoryPicker } from "./DirectoryPicker";
import { PiWebTitle } from "./PiWebTitle";
import { SessionSearch } from "./SessionSearch";
import { ActivitySummary, SessionTree, sessionRowTitle, type SessionTreeReveal } from "./SessionTree";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import { SidebarToast, type SidebarToastAction, type SidebarToastData } from "./SidebarToast";
import {
  ArchiveIcon,
  ChevronIcon,
  DotIcon,
  DotOutlineIcon,
  FolderIcon,
  FolderPlusIcon,
  MoreIcon,
  ForkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RestoreIcon,
  SearchIcon,
  TrashIcon,
  ClockIcon,
} from "./SidebarIcons";

declare global {
  interface Window {
    piDesktop?: {
      selectDirectory: () => Promise<string | null>;
    };
  }
}

function sessionListUrl(summary: boolean): string {
  return summary ? "/api/sessions?summary=1" : "/api/sessions?details=1";
}

/** How a pick in the sidebar opens a session. */
export interface SelectSessionOptions {
  /** Leave a phone's drawer open: the sidebar has more to show (a fork's revealed row and its toast). */
  keepSidebarOpen?: boolean;
}

interface Props {
  selectedSessionId: string | null;
  onSelectSession: (session: SessionInfo, isRestore?: boolean, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => void;
  /** projectKey: the target's project identity when it is known (a group's "+", the composer's bar). */
  onNewSession?: (sessionId: string, cwd: string, projectKey?: string | null, options?: NewSessionOptions) => void;
  /** What the bar above a fresh composer moves through (`SessionSidebarControl`). */
  controlRef?: Ref<SessionSidebarControl>;
  /** The sidebar's cwd as the bar above a fresh composer shows it; reported when that changes. */
  onNewSessionContextChange?: (context: NewSessionContext | null) => void;
  initialSessionId?: string | null;
  /** `initialSessionId` is the URL's `?session=`: a toast says so when it is gone. */
  initialSessionLinked?: boolean;
  skipInitialProjectSelection?: boolean;
  onInitialRestoreDone?: () => void;
  refreshKey?: number;
  onSessionDeleted?: (sessionId: string) => void;
  selectedCwd?: string | null;
  onCwdChange?: (
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => void;
  /** Fired when a session that is not currently selected finishes running.
   *  Lets the app play a cross-workspace completion tone. */
  onBackgroundTaskDone?: () => void;
  /**
   * Sessions that finished while the tab was hidden (#1484): usually the
   * selected one, which `unreadSessionIds` excludes. Counted by the favicon
   * until the tab is opened again; never persisted, never dotted.
   */
  hiddenFinishedSessionIds?: Set<string>;
  onRunningSessionIdsChange?: (ids: Set<string>) => void;
  onSessionsChange?: (sessions: SessionInfo[]) => void;
  /** Per-project names and colors from `/api/project-settings`. */
  projectSettings?: Readonly<Record<string, ProjectSettingsEntry>>;
  onPatchProjectSettings?: (
    projectKey: string,
    patch: { appearance?: ProjectAppearancePatch },
  ) => Promise<boolean>;
  onOpenProjectSettings?: (project: { key: string; root: string; name: string }) => void;
  /**
   * Whether the sidebar is on screen (`sidebarOpen` in AppShell). A closed one
   * still mounts everything, but its trees stop their clocks and CSS stops
   * rendering the panel once it has finished closing (`sidebar-settled`).
   */
  visible?: boolean;
}

/**
 * How the bar above a fresh composer (components/NewSessionContextBar.tsx)
 * moves it: the sidebar keeps the cwd and the project identity, so every
 * move goes through here, as the sidebar's own "+" buttons do.
 */
export interface SessionSidebarControl {
  /** Identity, then the sidebar's cwd, then `onNewSession`, as any new session. */
  startNewSessionIn(target: NewSessionTarget): void;
  /**
   * Opens the folder picker; the validated folder goes to `onPicked`, which
   * decides whether to start there. Focus goes back to `returnFocusTo` when
   * the picker closes without moving the composer.
   */
  openFolderForNewSession(onPicked: (target: NewSessionTarget) => void, returnFocusTo: HTMLElement | null): void;
  /** Lists the worktrees of the sidebar's cwd again (the composer's worktree menu opening). */
  refreshWorktrees(): void;
  /** Open the sidebar on the current project's group (or the selected chat when sorted by date). */
  revealCurrentProject(): void;
  /** Creates a worktree of `project` and lists it at once; the caller starts the session in it. */
  createWorktree(project: ProjectChoice, branch: string): Promise<{ path: string } | { error: string }>;
}

type WorktreeEntry = WorktreeChoice;

interface WorktreeState {
  /** The cwd this data was fetched for — guards against stale responses */
  forCwd: string;
  projectRoot: string;
  /** Stable server-computed identity; never derive OS path semantics here. */
  projectKey: string;
  isGit: boolean;
  /** False when forCwd is a repo subdirectory — the switcher is hidden there
   *  because subdir sessions keep their own project identity */
  isTopLevel: boolean;
  /** Canonical path of the checkout containing forCwd, resolved server-side. */
  currentWorktreePath: string | null;
  worktrees: WorktreeEntry[];
}

interface ProjectSelection {
  root: string;
  key: string;
}

interface ValidatedProject {
  cwd: string;
  root: string;
  key: string;
}

type SessionRow = Extract<SidebarRow, { kind: "session" }>;

/**
 * The one popup menu of the sidebar; kept here, above the virtualized rows.
 * `askDelete`: a menu turned into its delete question (a group's "Delete all
 * sessions", an archive header's "Delete all", the archive bar's two).
 */
type SidebarMenuState =
  | { kind: "row"; row: SessionRow; anchor: SidebarMenuAnchor; opener: HTMLElement | null; focusOnOpen?: boolean }
  | { kind: "group"; project: SidebarProject; olderCount: number; allCount: number; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: boolean; askColor?: boolean; focusOnOpen?: boolean }
  | { kind: "archive-group"; project: SidebarProject; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: boolean; focusOnOpen?: boolean }
  | { kind: "archive"; anchor: SidebarMenuAnchor; opener: HTMLElement; askDelete?: ArchiveDeleteScope; focusOnOpen?: boolean };

/** The archive bar's deletes: every archived session, or those archived over 30 days ago. */
type ArchiveDeleteScope = "all" | "old";

const UNREAD_SESSIONS_STORAGE_KEY = "pi-star:unread-session-ids";
const LAST_CUSTOM_CWD_STORAGE_KEY = "pi-star:last-custom-cwd";
const RUNNING_SESSIONS_POLL_MS = 2500;
const SESSION_LIST_RELOAD_THROTTLE_MS = 2500;
const SESSION_DETAILS_HYDRATION_DELAY_MS = 750;
/** "Archive sessions older than 7 days" in a project's menu. */
const ARCHIVE_OLDER_THAN_MS = 7 * 24 * 60 * 60 * 1000;
/** The archive bar's "Delete archived over 30 days ago", by archive time. */
const ARCHIVED_DELETE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const TOAST_TITLE_MAX = 28;

interface SessionsStatusSnapshot {
  sessionListVersion: number;
  runningSessionIds: string[];
  awaitingInputSessionIds: string[];
  completionNotificationSuppressedSessionIds?: string[];
  subagentsActiveSessionIds?: string[];
  sessionUiStateRevision?: number | null;
  /** Rows changed since the previous scan, merged without a full list fetch. */
  updatedSessions?: SessionInfo[];
  removedSessionIds?: string[];
  /** The list version the delta applies to; a resync snapshot has none. */
  sessionListDeltaFrom?: number | null;
  /** A full/resync snapshot: its list version is authoritative. */
  sessionListSnapshot?: boolean;
}

function isSessionsStatusSnapshot(data: unknown): data is SessionsStatusSnapshot {
  if (!data || typeof data !== "object") return false;
  const snapshot = data as Partial<SessionsStatusSnapshot>;
  return typeof snapshot.sessionListVersion === "number"
    && Array.isArray(snapshot.runningSessionIds)
    && Array.isArray(snapshot.awaitingInputSessionIds);
}

const SESSION_ACTION_LABEL_KEYS: Record<SessionMenuActionId, MessageKey> = {
  pin: "sidebar.pin",
  unpin: "sidebar.unpin",
  rename: "sidebar.rename",
  fork: "sidebar.fork",
  "mark-read": "sidebar.markRead",
  "mark-unread": "sidebar.markUnread",
  archive: "sidebar.archive",
  unarchive: "sidebar.unarchive",
  delete: "sidebar.delete",
};

function sessionActionIcon(id: SessionMenuActionId): ReactNode {
  switch (id) {
    case "pin": return <PinIcon />;
    case "unpin": return <PinOffIcon />;
    case "rename": return <PencilIcon />;
    case "fork": return <ForkIcon />;
    case "mark-read": return <DotOutlineIcon />;
    case "mark-unread": return <DotIcon />;
    case "archive": return <ArchiveIcon />;
    case "unarchive": return <RestoreIcon />;
    case "delete": return <TrashIcon />;
  }
}

function loadLastCustomCwd(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(LAST_CUSTOM_CWD_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveLastCustomCwd(cwd: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_CUSTOM_CWD_STORAGE_KEY, cwd);
  } catch {
    // Persistence is best-effort.
  }
}

function parseUnreadSessionIds(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return new Set(parsed.filter((id): id is string => typeof id === "string"));
  } catch {
    // A malformed value (an interrupted write, another client) means no markers.
  }
  return new Set();
}

function loadUnreadSessionIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    return parseUnreadSessionIds(window.localStorage.getItem(UNREAD_SESSIONS_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

function saveUnreadSessionIds(ids: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    if (ids.size === 0) window.localStorage.removeItem(UNREAD_SESSIONS_STORAGE_KEY);
    else window.localStorage.setItem(UNREAD_SESSIONS_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore storage quota / privacy-mode errors
  }
}

/**
 * The running set for a polled id list: `previous` itself while it holds the
 * same ids. A new Set every 2.5 s poll would rebuild every tree row (memoized
 * by identity) and re-run everything that watches the set, for nothing.
 */
export function sameIdsOr(previous: Set<string>, ids: readonly string[]): Set<string> {
  const next = new Set(ids);
  if (next.size !== previous.size) return next;
  for (const id of next) {
    if (!previous.has(id)) return next;
  }
  return previous;
}

/** Merge pushed row deltas into the loaded catalog without refetching it. */
export function mergeSessionDelta(
  previous: readonly SessionInfo[],
  updatedSessions: readonly SessionInfo[],
  removedSessionIds: readonly string[],
): SessionInfo[] {
  if (updatedSessions.length === 0 && removedSessionIds.length === 0) return previous as SessionInfo[];
  const removed = new Set(removedSessionIds);
  const updates = new Map(updatedSessions.map((session) => [session.id, session]));
  let changed = false;
  const next: SessionInfo[] = [];
  for (const session of previous) {
    if (removed.has(session.id)) {
      changed = true;
      continue;
    }
    const update = updates.get(session.id);
    if (update) {
      changed = true;
      updates.delete(session.id);
      next.push(update);
    } else {
      next.push(session);
    }
  }
  for (const session of updates.values()) {
    changed = true;
    next.push(session);
  }
  if (!changed) return previous as SessionInfo[];
  next.sort((a, b) => (a.modified === b.modified ? 0 : a.modified < b.modified ? 1 : -1));
  return next;
}

/** Temporary id for a session that does not exist yet: pi is spawned lazily
 *  when the user sends the first message, so no backend call is needed. */
function createTempSessionId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** `title` cut to `max` code points and an ellipsis: an emoji is never cut in half. */
function shortTitle(title: string, max: number): string {
  const points = Array.from(title);
  return points.length > max ? `${points.slice(0, max).join("")}…` : title;
}

/**
 * focusIfLost, also when focus is still on an element that is no longer
 * rendered (in a view just hidden) or inert (in a view sliding away, or
 * covered by one sliding in): browsers move it to <body> only at their next
 * rendering update, so it does not count as lost yet.
 */
function focusIfHidden(target: HTMLElement | null): void {
  const active = document.activeElement;
  if (target && active instanceof HTMLElement && active !== document.body && (active.getClientRects().length === 0 || active.closest("[inert]") !== null)) {
    target.focus({ preventScroll: true });
    return;
  }
  focusIfLost(document, target);
}

/**
 * How much of the toolbar row fits (`data-fit`, app/sidebar.css): everything
 * (0), the brand in its meta type (1), the brand's text gone with its logo
 * left (2), then New's + alone (3). The action's label outlasts the brand's
 * text: the cells beside it are what a person reaches for.
 *
 * Measured, not a fixed width, since the labels' widths change with the
 * language and the fonts. Measured on the row itself before paint, and again
 * whenever it resizes, `labels` change, a font finishes loading or the font
 * preference changes: a label that grew after mount would otherwise keep the
 * level measured for the fallback font across a refresh.
 */
function useHeaderFit(ref: RefObject<HTMLElement | null>, labels: string): void {
  const fit = useCallback(() => {
    const header = ref.current;
    if (!header) return;
    for (const level of ["0", "1", "2", "3"]) {
      header.dataset.fit = level;
      if (header.scrollWidth <= header.clientWidth) return;
    }
  }, [ref]);
  useLayoutEffect(() => {
    const header = ref.current;
    if (!header) return;
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(header);
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    fonts?.addEventListener("loadingdone", fit);
    void fonts?.ready.then(fit).catch(() => {});
    const unsubscribeFonts = subscribeFontPreferences(fit);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", fit);
      unsubscribeFonts();
    };
  }, [ref, fit, labels]);
}

/** A menu placed below (or above) a button, lined up with one of its edges. */
function buttonAnchor(element: HTMLElement, align: "start" | "end"): SidebarMenuAnchor {
  const rect = element.getBoundingClientRect();
  return { kind: "rect", rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }, align };
}

export function SessionSidebar({ selectedSessionId, onSelectSession, onNewSession, controlRef, onNewSessionContextChange, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onInitialRestoreDone, refreshKey, onSessionDeleted, selectedCwd: selectedCwdProp, onCwdChange, onBackgroundTaskDone, hiddenFinishedSessionIds, onRunningSessionIdsChange, onSessionsChange, projectSettings = {}, onPatchProjectSettings, onOpenProjectSettings, visible = true }: Props) {
  const { t } = useI18n();
  const shortcuts = useShortcuts();
  const isMobile = useIsMobile();
  // The session list's row heights follow a finger, not only a phone's width:
  // the CSS row-size switch, so a tablet's two lists never mix sizes.
  const touchRows = useTouchRows();
  const [allSessions, setAllSessions] = useState<SessionInfo[]>([]);
  // Tracked in a ref only: the version is compared against the polled value to
  // decide whether the list needs reloading, and no render reads it.
  const sessionListVersionRef = useRef<number | null>(null);
  const sessionLoadIdRef = useRef(0);
  const sessionLoadCountRef = useRef(0);
  const sessionReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionReloadAtRef = useRef(0);
  const requestSessionListReloadRef = useRef<() => void>(() => {});
  const sessionsDeltaPendingRef = useRef(false);
  const [loading, setLoading] = useState(true);
  // The first paint lists summary rows (their time is the file's mtime); the
  // project order is first saved from the full details.
  const [sessionDetailsLoaded, setSessionDetailsLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  // Open for the composer's bar, or for the header's New menu: the folder
  // picker starts a session in the folder it returns.
  const [customPathOpen, setCustomPathOpen] = useState(false);
  const [customPathValue, setCustomPathValue] = useState(loadLastCustomCwd);
  const [customPathError, setCustomPathError] = useState<string | null>(null);
  const [customPathValidating, setCustomPathValidating] = useState(false);
  const [validatedProject, setValidatedProject] = useState<ValidatedProject | null>(null);
  const [worktreeState, setWorktreeState] = useState<WorktreeState | null>(null);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState("");
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const [awaitingInputSessionIds, setAwaitingInputSessionIds] = useState<Set<string>>(() => new Set());
  // Sessions whose subagents can still report back with a run there: not done yet (#1434).
  const [subagentsActiveSessionIds, setSubagentsActiveSessionIds] = useState<Set<string>>(() => new Set());
  const [sessionsPushLive, setSessionsPushLive] = useState(false);
  const [unreadSessionIds, setUnreadSessionIds] = useState<Set<string>>(() => loadUnreadSessionIds());
  const previousRunningSessionIdsRef = useRef<Set<string>>(new Set());
  const previousActiveSessionIdsRef = useRef<Set<string>>(new Set());
  const currentSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  const previousSuppressedCompletionSessionIdsRef = useRef<Set<string>>(new Set());
  // Once a pushed or fallback-polled snapshot arrived it is the source of truth
  // for running state; late /api/sessions responses must not overwrite it.
  const runningStatusAuthoritativeRef = useRef(false);
  const detailsHydrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionsPanelRef = useRef<HTMLDivElement>(null);
  // Project groups: explicit expand/collapse choices (saved), the groups kept
  // open for the page after they stopped being current (keepOutgoingGroupOpen;
  // never saved), how many families "show more" has revealed per group
  // (SHOW_MORE_STEP a click), the pinned section, the archive view.
  const [groupExpansion, setGroupExpansion] = useState<Readonly<Record<string, boolean>>>({});
  const [keptOpenGroups, setKeptOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [moreShown, setMoreShown] = useState<Readonly<Record<string, number>>>({});
  const [pinnedCollapsed, setPinnedCollapsed] = useState(false);
  // By project, or one list by date; the choice is this browser's.
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>(() => loadSidebarMode());
  // The archive view's folded projects, per browser (lib/sidebar-prefs.ts).
  const [archiveCollapsed, setArchiveCollapsed] = useState<readonly string[]>([]);
  const [archiveView, setArchiveViewState] = useState(false);
  // The archive view moves (hooks/useSidebarMotion.ts): only when the user
  // goes in or out, never on a restore, a drag, keys, a resize or a layout
  // switch, and not at all under reduced motion. The current values tell a
  // change from a repeat, which starts nothing.
  const { phase: archivePhase, start: startArchiveMotion, end: endArchiveMotion } = useSidebarMotion();
  const setArchiveView = useCallback((open: boolean) => {
    if (open !== archiveView) startArchiveMotion(open ? "in" : "out");
    setArchiveViewState(open);
  }, [archiveView, startArchiveMotion]);
  const archiveMotion = archiveViewState(archiveView, archivePhase);
  // Row states that must survive virtualization live here, not in the rows.
  const [renamingRootId, setRenamingRootId] = useState<string | null>(null);
  const [renamingProjectKey, setRenamingProjectKey] = useState<string | null>(null);
  const [confirmDeleteRootId, setConfirmDeleteRootId] = useState<string | null>(null);
  const [menu, setMenu] = useState<SidebarMenuState | null>(null);
  // The header's New menu: a session in the current project, or a project to
  // start one in. Its own state, apart from the rows' and groups' menus.
  const [newMenu, setNewMenu] = useState<{ anchor: SidebarMenuAnchor; opener: HTMLElement } | null>(null);
  // A row the main tree should scroll to (a fork's new row); see
  // SessionTreeReveal. Held until the tree says it is done with it.
  const [treeReveal, setTreeReveal] = useState<SessionTreeReveal | null>(null);
  const treeRevealIdRef = useRef(0);
  const handleRevealHandled = useCallback((id: number) => {
    setTreeReveal((current) => (current?.id === id ? null : current));
  }, []);
  // The archive view's own: a project's "View archived" puts its header on top.
  const [archiveReveal, setArchiveReveal] = useState<SessionTreeReveal | null>(null);
  const handleArchiveRevealHandled = useCallback((id: number) => {
    setArchiveReveal((current) => (current?.id === id ? null : current));
  }, []);
  const selectedSessionIdRef = useRef(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const [toast, setToast] = useState<SidebarToastData | null>(null);
  const toastIdRef = useRef(0);
  const showToast = useCallback((message: string, actions: SidebarToastAction[] = [], tail?: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, ...(tail ? { tail } : {}), actions });
  }, []);
  const [uiWriteFailures, setUiWriteFailures] = useState(0);
  const shownUiWriteFailuresRef = useRef(0);
  const contextMenuFocusRef = useRef<HTMLElement | null>(null);
  // The composer's "Open another project…": where the validated folder goes,
  // and the control focus returns to when the composer does not move.
  const folderPickRef = useRef<((target: NewSessionTarget) => void) | null>(null);
  const folderReturnFocusRef = useRef<HTMLElement | null>(null);

  // Focus to settle once a change is on the page, after the control that had
  // it went away with that change (a toast's button, a delete confirmation's
  // Cancel, the folder picker). Only focus that fell to <body> moves
  // (focusIfLost): focus the user put elsewhere stays.
  const focusAfterCommitRef = useRef<(() => HTMLElement | null) | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const focusAfterCommit = useCallback((target: () => HTMLElement | null) => {
    focusAfterCommitRef.current = target;
    setFocusRequest((count) => count + 1);
  }, []);
  useEffect(() => {
    const target = focusAfterCommitRef.current;
    focusAfterCommitRef.current = null;
    if (target) focusIfLost(document, target());
  }, [focusRequest]);

  // Pins, archive and project order: pi-web's own state, kept on the server for every window.
  const {
    state: uiState,
    loaded: uiStateLoaded,
    synced: uiStateSynced,
    error: uiStateError,
    apply: applyUiStateRequest,
    snapshot: snapshotUiState,
    noteRevision: noteUiRevision,
  } = useSessionUiState();

  const headerRef = useRef<HTMLDivElement>(null);
  // The toolbar row's search button: always there and enabled, so focus has
  // somewhere to go when the control it was on is gone.
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);

  // Browser storage is unavailable during server rendering. Restore the
  // sidebar preferences after hydration: read in a state initializer, a saved
  // choice would make the first client render differ from the server's HTML
  // (a hydration error, and the server markup thrown away). The group choices
  // load before the retired keys go: the old ones move to v2 then.
  useEffect(() => {
    const groups = loadGroupExpansion();
    if (Object.keys(groups).length > 0) setGroupExpansion(groups);
    if (loadPinnedCollapsed()) setPinnedCollapsed(true);
    const archiveFolds = loadArchiveCollapsed();
    if (archiveFolds.length > 0) setArchiveCollapsed(archiveFolds);
    forgetRetiredSidebarKeys();
  }, []);

  const loadSessions = useCallback(async (showLoading = false, summary = false) => {
    const loadId = ++sessionLoadIdRef.current;
    sessionLoadCountRef.current += 1;
    try {
      if (showLoading) setLoading(true);
      const res = await fetch(sessionListUrl(summary), {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as {
        sessions: SessionInfo[];
        sessionListVersion: number;
        runningSessionIds?: string[];
        awaitingInputSessionIds?: string[];
        completionNotificationSuppressedSessionIds?: string[];
        subagentsActiveSessionIds?: string[];
      };
      if (loadId !== sessionLoadIdRef.current) return;
      sessionListVersionRef.current = data.sessionListVersion;
      setAllSessions(data.sessions);
      if (sessionsDeltaPendingRef.current) {
        sessionsDeltaPendingRef.current = false;
        requestSessionListReloadRef.current();
      }
      if (!summary) setSessionDetailsLoaded(true);
      // Treat the fetched running set as an initial fallback only. Once the
      // lightweight poll is live, a slow session-list fetch cannot overwrite it.
      if (!runningStatusAuthoritativeRef.current) {
        currentSuppressedCompletionSessionIdsRef.current = new Set(
          data.completionNotificationSuppressedSessionIds ?? [],
        );
        setRunningSessionIds((previous) => sameIdsOr(previous, data.runningSessionIds ?? []));
        setAwaitingInputSessionIds((previous) => sameIdsOr(previous, data.awaitingInputSessionIds ?? []));
        setSubagentsActiveSessionIds((previous) => sameIdsOr(previous, data.subagentsActiveSessionIds ?? []));
      }
      // Drop markers for deleted sessions and for hidden family members
      // (subagents, side chats), whose completion is intentionally silent
      // even if an older client marked them unread.
      const unreadEligibleIds = new Set(
        data.sessions
          .filter((session) => !isHiddenRelation(session.relation))
          .map((session) => session.id),
      );
      setUnreadSessionIds((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set([...prev].filter((id) => unreadEligibleIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
      setError(null);
    } catch (e) {
      if (loadId === sessionLoadIdRef.current) setError(String(e));
    } finally {
      sessionLoadCountRef.current -= 1;
      if (loadId === sessionLoadIdRef.current) setLoading(false);
    }
  }, []);

  // A list-version change can arrive from both the running poll and the push
  // channel, and an active transcript grows on every turn. Coalesce those into
  // one background reload, never overlapping an in-flight list read: starting
  // a new load cancels the previous one by id, so a fast series of changes
  // would leave the sidebar on "Loading..." forever.
  const requestSessionListReload = useCallback(() => {
    if (sessionListVersionRef.current === null || sessionReloadTimerRef.current !== null) return;
    const attempt = () => {
      sessionReloadTimerRef.current = null;
      if (sessionLoadCountRef.current > 0) {
        sessionReloadTimerRef.current = setTimeout(attempt, 250);
        return;
      }
      sessionReloadAtRef.current = Date.now();
      void loadSessions();
    };
    const wait = Math.max(0, SESSION_LIST_RELOAD_THROTTLE_MS - (Date.now() - sessionReloadAtRef.current));
    sessionReloadTimerRef.current = setTimeout(attempt, wait);
  }, [loadSessions]);
  requestSessionListReloadRef.current = requestSessionListReload;

  useEffect(() => () => {
    if (sessionReloadTimerRef.current !== null) {
      clearTimeout(sessionReloadTimerRef.current);
      sessionReloadTimerRef.current = null;
    }
  }, []);

  // One snapshot shape feeds both the push channel and the HTTP fallback.
  const applySessionsStatus = useCallback((
    snapshot: SessionsStatusSnapshot,
    options: { polled?: boolean } = {},
  ) => {
    runningStatusAuthoritativeRef.current = true;
    currentSuppressedCompletionSessionIdsRef.current = new Set(
      snapshot.completionNotificationSuppressedSessionIds ?? [],
    );
    setRunningSessionIds((previous) => sameIdsOr(previous, snapshot.runningSessionIds));
    setAwaitingInputSessionIds((previous) => sameIdsOr(previous, snapshot.awaitingInputSessionIds));
    setSubagentsActiveSessionIds((previous) => sameIdsOr(previous, snapshot.subagentsActiveSessionIds ?? []));
    // Pins and archive changed in another window: reload them.
    noteUiRevision(snapshot.sessionUiStateRevision);

    const updatedSessions = snapshot.updatedSessions ?? [];
    const removedSessionIds = snapshot.removedSessionIds ?? [];
    const hasDelta = updatedSessions.length > 0 || removedSessionIds.length > 0;
    if (hasDelta) {
      if (sessionListVersionRef.current === null) {
        // The catalog is still loading; refetch once it settles so the delta
        // is not merged into a partial/empty list.
        sessionsDeltaPendingRef.current = true;
        return;
      }
      // A running transcript changes one row at a time: merge the pushed rows
      // instead of polling /api/sessions?details=1 to fetch the whole catalog.
      if (sessionReloadTimerRef.current !== null) {
        clearTimeout(sessionReloadTimerRef.current);
        sessionReloadTimerRef.current = null;
      }
      sessionListVersionRef.current = snapshot.sessionListVersion;
      setAllSessions((previous) => mergeSessionDelta(previous, updatedSessions, removedSessionIds));
      if (removedSessionIds.length > 0) {
        const removed = new Set(removedSessionIds);
        setUnreadSessionIds((previous) => {
          if (previous.size === 0) return previous;
          let changed = false;
          const next = new Set<string>();
          for (const id of previous) {
            if (removed.has(id)) changed = true;
            else next.add(id);
          }
          return changed ? next : previous;
        });
      }
      return;
    }
    // Version-only status pushes deliberately carry the last advertised list
    // version; only a polled response or an explicit full/resync snapshot can
    // ask for a catalog reload.
    if (
      (options.polled || snapshot.sessionListSnapshot)
      && snapshot.sessionListVersion !== sessionListVersionRef.current
    ) {
      // Reuse the invalidated cache; forcing a scan would change the version again.
      requestSessionListReload();
    }
  }, [noteUiRevision, requestSessionListReload]);

  // The first load is one shared promise: React StrictMode runs this effect
  // twice on mount, and the second run used to see the "first load done" ref
  // and fire a full details request beside the still-in-flight summary one.
  const initialLoadRef = useRef<{
    refreshKey: number | undefined;
    promise: Promise<void>;
    hydrated: boolean;
  } | null>(null);
  useEffect(() => {
    let active = true;
    let entry = initialLoadRef.current;
    if (!entry) {
      // Header/stat metadata is enough to select the URL session and paint the
      // sidebar. Hydrate exact counts, names, and first messages once the
      // selected chat has had a chance to start loading.
      entry = { refreshKey, promise: loadSessions(true, true), hydrated: false };
      initialLoadRef.current = entry;
    } else if (entry.refreshKey !== refreshKey) {
      // Every refreshKey bump follows a change the server already invalidated
      // the list for (a run's agent_end, a fork, a delete, a name, a new
      // session). The details read is incremental: unchanged transcripts reuse
      // the index, so this does not re-parse their contents.
      entry.refreshKey = refreshKey;
      entry.hydrated = true;
      void loadSessions();
    }
    if (!entry.hydrated) {
      const current = entry;
      void current.promise.then(() => {
        if (!active || current.hydrated) return;
        detailsHydrationTimerRef.current = setTimeout(() => {
          detailsHydrationTimerRef.current = null;
          current.hydrated = true;
          if (active) void loadSessions();
        }, SESSION_DETAILS_HYDRATION_DELAY_MS);
      });
    }

    return () => {
      active = false;
      if (detailsHydrationTimerRef.current) {
        clearTimeout(detailsHydrationTimerRef.current);
        detailsHydrationTimerRef.current = null;
      }
    };
  }, [loadSessions, refreshKey]);

  // Persist unread markers so they survive a browser refresh before the user
  // has actually opened the completed session.
  useEffect(() => {
    saveUnreadSessionIds(unreadSessionIds);
  }, [unreadSessionIds]);

  // Another tab's read or mark-unread of the same session: its localStorage
  // write is the only cross-tab notice there is, and the browser fires the
  // storage event only in the tabs that did not write. Without adopting the
  // written set here, a session read in the other tab keeps its dot in this
  // one, and this tab's next local write would persist the stale marker
  // again, resurrecting it everywhere after a refresh.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== UNREAD_SESSIONS_STORAGE_KEY) return;
      setUnreadSessionIds((prev) => sameIdsOr(prev, [...parseUnreadSessionIds(event.newValue)]));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // HTTP fallback only: while the push subscription is live, every tab relies
  // on `sessions:status`. The endpoint remains for legacy/offline transports and
  // while the socket is reconnecting.
  useEffect(() => {
    if (sessionsPushLive) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (stopped || document.visibilityState !== "visible") return;
      timer = setTimeout(() => void poll(), RUNNING_SESSIONS_POLL_MS);
    };

    const poll = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      const current = new AbortController();
      controller?.abort();
      controller = current;
      // The debug panel's record of this poll (noteRunningPoll() in the finally): the request
      // alone, up to its answer, without the session-list reload that may follow.
      const startedAt = Date.now();
      let answeredAt: number | null = null;
      let outcome: "ok" | "error" | "aborted" = "error";
      let httpStatus: number | null = null;
      try {
        const res = await fetch("/api/agent/running", {
          cache: "no-store",
          signal: current.signal,
        });
        httpStatus = res.status;
        if (!res.ok) return;
        outcome = "ok";
        const data = await res.json() as {
          sessionListVersion: number;
          runningSessionIds?: string[];
          awaitingInputSessionIds?: string[];
          completionNotificationSuppressedSessionIds?: string[];
          subagentsActiveSessionIds?: string[];
          sessionUiStateRevision?: number | null;
        };
        answeredAt = Date.now();
        if (stopped || controller !== current) return;
        applySessionsStatus(data as SessionsStatusSnapshot, { polled: true });
      } catch {
        // Keep the last known state; the next visible-tab poll retries.
        outcome = current.signal.aborted ? "aborted" : "error";
      } finally {
        if (controller === current) controller = null;
        schedule();
        // Assignments only, after the next poll is scheduled: it cannot change how polling goes on.
        noteRunningPoll(startedAt, outcome, httpStatus, answeredAt);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void poll();
        return;
      }
      clearTimer();
      controller?.abort();
      controller = null;
    };

    // The initial /api/sessions load covers state while push is connecting;
    // only poll at once when we already had a live status that just dropped.
    if (runningStatusAuthoritativeRef.current) void poll();
    else schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [sessionsPushLive, applySessionsStatus]);

  // The server pushes the cross-session snapshot on `sessions:status`. Keep
  // the HTTP effect above as a fallback for legacy transports and dropped
  // connections; a push that repeats the same ids never rebuilds a row.
  useEffect(() => {
    const unsubscribe = subscribeBus("sessions:status", (data) => {
      if (!isSessionsStatusSnapshot(data)) return;
      applySessionsStatus(data);
    }, {
      onOpen: () => setSessionsPushLive(true),
      onClose: () => setSessionsPushLive(false),
      onError: () => {
        // Without a bus (legacy fallback), the HTTP poll remains the source.
        setSessionsPushLive(false);
      },
    });
    return unsubscribe;
  }, [applySessionsStatus]);

  useEffect(() => {
    onRunningSessionIdsChange?.(runningSessionIds);
  }, [onRunningSessionIdsChange, runningSessionIds]);

  useEffect(() => {
    onSessionsChange?.(allSessions);
  }, [allSessions, onSessionsChange]);

  // The tab strip's favicon mirrors what the rows show (#1483): a persistent
  // badge after the completion sound fades, cleared the same way the blue dot is.
  // Sessions that finished while the tab was hidden count too (#1484): the rows
  // exclude the selected session ("already looking"), which is false while hidden.
  useEffect(() => {
    syncFaviconBadge({
      awaiting: awaitingInputSessionIds.size,
      unread: countFaviconUnread(unreadSessionIds, hiddenFinishedSessionIds),
    });
  }, [awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds]);

  useEffect(() => {
    const previous = previousRunningSessionIdsRef.current;
    const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id) && id !== selectedSessionId);
    // A session is done once it neither runs nor waits for a subagent's report, which starts
    // another run there: its first run's end is not the task's (#1434). Leaving that set is the
    // completion, so a last run too short for any poll to see still counts.
    const active = new Set([...runningSessionIds, ...subagentsActiveSessionIds]);
    const finishedInBackground = [...previousActiveSessionIdsRef.current].filter((id) => !active.has(id) && id !== selectedSessionId);
    // Subagent runs finish silently.
    const knownSubagentIds = new Set(
      allSessions
        .filter((session) => isHiddenRelation(session.relation))
        .map((session) => session.id),
    );
    const completedWithNotifications = finishedInBackground.filter(
      (id) => !previousSuppressedCompletionSessionIdsRef.current.has(id) && !knownSubagentIds.has(id),
    );
    const newlyRunning = [...runningSessionIds].filter((id) => !previous.has(id));

    if (completedWithNotifications.length > 0 || newlyRunning.length > 0) {
      setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        runningSessionIds.forEach((id) => next.delete(id));
        completedWithNotifications.forEach((id) => next.add(id));
        return next;
      });
    }
    const hasUnlistedRunningSession = newlyRunning.some(
      (id) => !allSessions.some((session) => session.id === id),
    );
    // Not forced: a run's agent_end has already invalidated the server's list,
    // and a forced rescan here, in every tab not showing that session, bumped
    // the version again and made all the others reload once more.
    if (completedInBackground.length > 0 || hasUnlistedRunningSession) {
      void loadSessions();
    }
    if (completedWithNotifications.length > 0) {
      onBackgroundTaskDone?.();
    }

    previousRunningSessionIdsRef.current = runningSessionIds;
    previousActiveSessionIdsRef.current = active;
    const previousSuppressed = previousSuppressedCompletionSessionIdsRef.current;
    previousSuppressedCompletionSessionIdsRef.current = new Set(
      [...active].filter(
        (id) => currentSuppressedCompletionSessionIdsRef.current.has(id) || knownSubagentIds.has(id)
          // A subagent waiting for its own subagents is no longer listed as suppressed.
          || (previousSuppressed.has(id) && !runningSessionIds.has(id)),
      ),
    );
  }, [runningSessionIds, subagentsActiveSessionIds, selectedSessionId, allSessions, loadSessions, onBackgroundTaskDone]);

  useEffect(() => {
    if (!selectedSessionId) return;
    setUnreadSessionIds((prev) => {
      if (!prev.has(selectedSessionId)) return prev;
      const next = new Set(prev);
      next.delete(selectedSessionId);
      return next;
    });
  }, [selectedSessionId]);

  const restoredRef = useRef(false);

  /** Resolve both display root and stable identity from server-provided data. */
  const projectFor = useCallback((cwd: string | null): ProjectSelection | null => (
    cwd ? projectForCwd(cwd, { validated: validatedProject, listing: worktreeState, sessions: allSessions }) : null
  ), [validatedProject, worktreeState, allSessions]);

  // The project of the sidebar's cwd: the Code view and the composer's bar
  // show it, and its group in the sessions exists even before it has a session.
  const selectedProject = useMemo(() => projectFor(selectedCwd), [projectFor, selectedCwd]);

  // A worktree/session refresh can hydrate the stable key without changing
  // cwd, so notify when either changes. The parent treats same-cwd key changes
  // as identity hydration rather than a workspace switch.
  const lastNotifiedProjectRef = useRef<{ cwd: string | null; key: string | null } | null>(null);
  useEffect(() => {
    const project = projectFor(selectedCwd);
    const previous = lastNotifiedProjectRef.current;
    if (previous?.cwd === selectedCwd && previous.key === (project?.key ?? null)) return;
    lastNotifiedProjectRef.current = { cwd: selectedCwd, key: project?.key ?? null };
    onCwdChange?.(
      selectedCwd,
      project?.root ?? null,
      project?.key ?? null,
    );
  }, [selectedCwd, onCwdChange, projectFor]);

  // Sync the worktree switcher to the selected session's cwd. Sessions of all
  // worktrees in a project share one group, so clicking a session from another
  // worktree should move the effective cwd there. Only fires when the prop
  // value changes, so a manual switcher change is not snapped back; the prop
  // goes null when the shell switches project from here, and the next non-null
  // prop moves the cwd again (showing the checkout the chat uses).
  useEffect(() => {
    if (selectedCwdProp) setSelectedCwd(selectedCwdProp);
  }, [selectedCwdProp]);

  // The selected cwd's server-resolved project identity from the session list.
  // A directory rename or symlink change keeps the same session cwd while its
  // project key moves; this value changes with the list and invalidates the
  // cached project identity below.
  const selectedCwdSessionKey = useMemo(() => {
    if (!selectedCwd) return null;
    const match = allSessions.find((session) => (
      session.cwd === selectedCwd
      && (session.projectKey != null || session.projectRoot != null)
    ));
    return match ? workspaceKeyOf(match) : null;
  }, [allSessions, selectedCwd]);

  // A validated move only bridges the gap before the server answers for that
  // cwd. Once the session list names a different identity for the same cwd,
  // the old validated key is stale and must not keep an empty old group alive.
  useEffect(() => {
    if (!validatedProject || validatedProject.cwd !== selectedCwd) return;
    if (selectedCwdSessionKey !== null && validatedProject.key !== selectedCwdSessionKey) {
      setValidatedProject(null);
    }
  }, [validatedProject, selectedCwd, selectedCwdSessionKey]);

  // Load worktrees for the current effective cwd, and again when that cwd's
  // server-resolved session identity changes (e.g. the folder was renamed
  // while the page stayed open and the cwd is a symlink).
  const [wtRefreshKey, setWtRefreshKey] = useState(0);
  useLayoutEffect(() => {
    if (!selectedCwd) {
      setWorktreeState(null);
      return;
    }
    let cancelled = false;
    setWorktreeState((prev) => (
      prev && prev.forCwd === selectedCwd
      && selectedCwdSessionKey !== null && prev.projectKey !== selectedCwdSessionKey
        ? null
        : prev
    ));
    fetch(`/api/worktrees?cwd=${encodeURIComponent(selectedCwd)}`)
      .then((r) => r.json())
      .then((d: { projectRoot?: string; projectKey?: string; isGit?: boolean; isTopLevel?: boolean; currentWorktreePath?: string | null; worktrees?: WorktreeEntry[]; error?: string }) => {
        if (cancelled) return;
        if (d.error || !d.projectRoot) {
          setWorktreeState(null);
          return;
        }
        const projectKey = d.projectKey ?? d.projectRoot;
        setWorktreeState({
          forCwd: selectedCwd,
          projectRoot: d.projectRoot,
          projectKey,
          isGit: d.isGit ?? false,
          isTopLevel: d.isTopLevel ?? false,
          currentWorktreePath: d.currentWorktreePath ?? null,
          worktrees: d.worktrees ?? [],
        });
        // The listing is now the server's answer for this cwd; a validated
        // identity that disagrees with it is stale.
        setValidatedProject((prev) => (
          prev && prev.cwd === selectedCwd
          && (prev.key !== projectKey || prev.root !== d.projectRoot)
            ? null
            : prev
        ));
      })
      .catch(() => {
        if (!cancelled) setWorktreeState(null);
      });
    return () => { cancelled = true; };
  }, [selectedCwd, selectedCwdSessionKey, wtRefreshKey, refreshKey]);

  // Auto-select cwd and restore session from URL on first load
  useEffect(() => {
    if (allSessions.length === 0 || skipInitialProjectSelection) return;

    if (selectedCwd === null) {
      // If restoring a session, set cwd to match that session
      if (initialSessionId && !restoredRef.current) {
        restoredRef.current = true;
        const target = allSessions.find((s) => s.id === initialSessionId);
        if (target) {
          setSelectedCwd(target.cwd);
          onSelectSession(target, true);
          return;
        }
        // Session not found — notify parent so it can show the placeholder
        onInitialRestoreDone?.();
        if (initialSessionLinked) showToast(t("sidebar.sessionNotFound"));
      }
      const projects = getRecentProjects(allSessions);
      if (projects.length > 0) setSelectedCwd(projects[0].root);
    }
  }, [allSessions, selectedCwd, initialSessionId, initialSessionLinked, skipInitialProjectSelection, onSelectSession, onInitialRestoreDone, showToast, t]);

  // Prefer an exact UI selection while a refetch is in flight. Once the
  // response catches up, the server-resolved path handles Windows case and
  // separator differences without teaching the browser OS path semantics.
  const currentWorktree = worktreeState
    ? worktreeState.worktrees.find((worktree) => worktree.path === selectedCwd)
      ?? (worktreeState.forCwd === selectedCwd && worktreeState.currentWorktreePath
        ? worktreeState.worktrees.find((worktree) => worktree.path === worktreeState.currentWorktreePath)
        : undefined)
      ?? worktreeState.worktrees.find((worktree) => worktree.isMain)
    : undefined;
  const currentWorktreePath = currentWorktree?.path ?? null;

  // A validated folder starts the session its picker or key asked for; the
  // shell decides whether its fresh composer moves there.
  const commitCustomPath = useCallback(async (candidate?: string, { remember = true } = {}) => {
    const path = (candidate ?? customPathValue).trim();
    if (!path || customPathValidating) return;

    setCustomPathValidating(true);
    setCustomPathError(null);
    try {
      const res = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path }),
      });
      const data = await res.json().catch(() => ({})) as {
        cwd?: string;
        projectRoot?: string;
        projectKey?: string;
        error?: string;
      };
      if (!res.ok || data.error || !data.cwd || !data.projectRoot || !data.projectKey) {
        setCustomPathError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      if (remember) {
        saveLastCustomCwd(data.cwd);
        setCustomPathValue(data.cwd);
      }
      setCustomPathOpen(false);
      const pick = folderPickRef.current;
      const opener = folderReturnFocusRef.current;
      folderPickRef.current = null;
      folderReturnFocusRef.current = null;
      pick?.({ cwd: data.cwd, projectKey: data.projectKey, projectRoot: data.projectRoot });
      // Not moved (the folder in use): the control that asked takes focus back.
      focusAfterCommit(() => (opener?.isConnected ? opener : null));
    } catch (e) {
      setCustomPathError(e instanceof Error ? e.message : String(e));
    } finally {
      setCustomPathValidating(false);
    }
  }, [customPathValue, customPathValidating, focusAfterCommit]);

  // Both pickers create through here: the worktree is listed at once, so
  // projectFor() keeps it in the project before the refetch lands, and
  // listed even when nobody moves there. The picker moves there itself.
  const createWorktree = useCallback(async (project: ProjectChoice, branch: string): Promise<{ path: string } | { error: string }> => {
    try {
      const res = await fetch("/api/worktrees", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: project.root, branch }),
      });
      const data = await res.json().catch(() => ({})) as { path?: string; error?: string; code?: string; branch?: string; worktreePath?: string };
      if (!res.ok || data.error || !data.path) {
        const failure = worktreeCreateFailure(data, res.status);
        return "key" in failure
          ? { error: t(failure.key, { ...failure.params, path: shortenPath(failure.params.path) }) }
          : failure;
      }
      const path = data.path;
      setWorktreeState((prev) => (prev && prev.projectKey === project.key && !prev.worktrees.some((worktree) => worktree.path === path)
        ? { ...prev, worktrees: [...prev.worktrees, { path, branch, isMain: false }] }
        : prev));
      setWtRefreshKey((k) => k + 1);
      return { path };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [t]);

  const refreshWorktrees = useCallback(() => setWtRefreshKey((k) => k + 1), []);

  // Clicking a session moves the effective cwd to that session's worktree.
  // Done on the click path (not via the selectedCwd prop sync) so it also
  // works when the prop value won't change — e.g. re-clicking the already
  // open session after manually switching worktrees.
  const handleSelectSessionFromList = useCallback((s: SessionInfo, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => {
    setAllSessions((current) => current.some((session) => session.id === s.id) ? current : [s, ...current]);
    if (s.cwd) setSelectedCwd(s.cwd);
    onSelectSession(s, false, entryId, blockIndex, options);
  }, [onSelectSession]);

  // Every "new session" goes through here. The cwd moves first, on the click
  // path like a session pick, and the shell gets the target's project so it
  // adopts it up front: a session in another project closes the previous
  // project's file tabs instead of being mistaken for identity hydration.
  const startNewSessionIn = useCallback(({ cwd, projectKey, projectRoot, carryComposer }: NewSessionTarget) => {
    // A worktree without sessions has no other source of identity yet.
    if (projectKey && projectRoot) setValidatedProject({ cwd, root: projectRoot, key: projectKey });
    setSelectedCwd(cwd);
    onNewSession?.(createTempSessionId(), cwd, projectKey, carryComposer ? { carryComposer: true } : undefined);
  }, [onNewSession]);
  // The handle below is made once: it calls the newest closure.
  const startNewSessionInRef = useRef(startNewSessionIn);
  startNewSessionInRef.current = startNewSessionIn;

  useImperativeHandle(controlRef, () => ({
    startNewSessionIn: (target) => startNewSessionInRef.current(target),
    openFolderForNewSession: (onPicked, returnFocusTo) => {
      folderPickRef.current = onPicked;
      folderReturnFocusRef.current = returnFocusTo;
      setCustomPathError(null);
      setCustomPathOpen(true);
    },
    refreshWorktrees,
    createWorktree,
    revealCurrentProject: () => {
      const key = selectedProject?.key;
      setArchiveView(false);
      setSessionSearchOpen(false);
      if (!key) return;
      treeRevealIdRef.current += 1;
      setTreeReveal({
        id: treeRevealIdRef.current,
        at: Date.now(),
        rowKey: sidebarMode === "grouped"
          ? `group:${key}`
          : selectedSessionIdRef.current
            ? `session:group:${selectedSessionIdRef.current}`
            : `group:${key}`,
        ...(sidebarMode === "grouped" ? { block: "start" as const } : {}),
      });
    },
  }), [createWorktree, refreshWorktrees, selectedProject?.key, setArchiveView, sidebarMode]);

  // Header "+": a new session in the sidebar's current cwd (worktree).
  const handleNewSession = useCallback(() => {
    if (!selectedCwd) return;
    startNewSessionIn({ cwd: selectedCwd });
  }, [selectedCwd, startNewSessionIn]);

  const recentProjects = useMemo(() => getRecentProjects(allSessions), [allSessions]);

  const sessionFamilies = useMemo(() => listSessionFamilies(allSessions), [allSessions]);
  const familyByRootId = useMemo(
    () => new Map(sessionFamilies.map((family) => [family.root.id, family])),
    [sessionFamilies],
  );

  // Every session id of an archived family (search tags them), and how many
  // families each project has in the archive.
  const archiveIndex = useMemo(() => {
    const ids = new Set<string>();
    const countByProject = new Map<string, number>();
    for (const family of sessionFamilies) {
      if (!isFamilyArchived(family, uiState, runningSessionIds)) continue;
      for (const id of familyIds(family)) ids.add(id);
      const key = workspaceKeyOf(family.root);
      countByProject.set(key, (countByProject.get(key) ?? 0) + 1);
    }
    return { ids, countByProject };
  }, [sessionFamilies, uiState, runningSessionIds]);

  // Per-project activity counts (running / unread) for the New menu's projects.
  // Uses the same stable server key as the project list and filtering. An
  // archived family is out of sight, so it does not count as activity.
  const projectActivity = useMemo(
    () => getProjectActivity(
      archiveIndex.ids.size === 0 ? allSessions : allSessions.filter((session) => !archiveIndex.ids.has(session.id)),
      runningSessionIds,
      unreadSessionIds,
    ),
    [allSessions, archiveIndex, runningSessionIds, unreadSessionIds],
  );

  const showWorktreeSwitcher = Boolean(
    worktreeState?.isGit
    && worktreeState.isTopLevel
    && selectedCwd
    && selectedProject?.key === worktreeState.projectKey
  );
  // The tree of every project. Its group for the current project exists even
  // without sessions (a fresh custom path, a new worktree).
  const currentProjectKey = selectedProject?.key ?? null;
  const currentProjectRoot = selectedProject?.root ?? null;
  const currentProject = useMemo(
    () => (currentProjectKey && currentProjectRoot ? { key: currentProjectKey, root: currentProjectRoot } : null),
    [currentProjectKey, currentProjectRoot],
  );
  // What the tree shows and every toggle reads: the saved choices over the
  // groups kept open for the page. Writes go to the saved choices alone
  // (saveGroupChoices).
  const shownGroupExpansion = useMemo(
    () => effectiveGroupExpansion(groupExpansion, keptOpenGroups),
    [groupExpansion, keptOpenGroups],
  );
  const model = useMemo(() => buildSessionTree({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
    currentProject,
    groupExpansion: shownGroupExpansion,
    moreShown,
    pinnedCollapsed,
    mode: sidebarMode,
    projectSettings,
  }), [allSessions, uiState, runningSessionIds, awaitingInputSessionIds, unreadSessionIds, selectedSessionId, currentProject, shownGroupExpansion, moreShown, pinnedCollapsed, sidebarMode, projectSettings]);
  // Built while the archive view is rendered, its way out included: it
  // leaves as it was, not empty.
  const archiveMounted = archiveMotion.archiveMounted;
  const archiveCollapsedSet = useMemo(() => new Set(archiveCollapsed), [archiveCollapsed]);
  const archiveRows = useMemo(() => (archiveMounted ? buildArchiveRows({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
    currentProject,
    collapsed: archiveCollapsedSet,
    projectSettings,
  }) : []), [archiveMounted, allSessions, uiState, runningSessionIds, awaitingInputSessionIds, unreadSessionIds, selectedSessionId, currentProject, archiveCollapsedSet, projectSettings]);
  // The archive's projects, top to bottom, folded or not.
  const archiveGroups = useMemo(
    () => archiveRows.flatMap((row) => (row.kind === "archive-group" ? [row] : [])),
    [archiveRows],
  );
  const projectByKey = useMemo(
    () => new Map(model.projects.map((project) => [project.key, project])),
    [model.projects],
  );

  // The project order is saved as projects turn up: a project without a place
  // renders at the top of its band, and saving it puts it at the top of the
  // list, so nothing moves on screen; from then on only a drag or Move up/down
  // moves it. The first save (an empty order) records the activity order the
  // user sees. It waits for real server state (a failed GET leaves the local
  // state empty: archived projects would count as live) and for the session
  // details (the summary rows' times are file mtimes). When more keys wait
  // than one request holds, the bottom ones go first
  // (nextProjectKeysToRecord): a batch never lands below keys still unsaved.
  // Each key is sent once per page: a refused save is not retried in a loop,
  // and keys that do not fit a full list are not sent again and again. A
  // background save fails quietly (the raw apply, no toast).
  const recordedOrderKeysRef = useRef(new Set<string>());
  const projectKeysToRecord = model.projectKeysToRecord;
  const storedOrderLength = uiState.projectOrder?.length ?? 0;
  useEffect(() => {
    if (loading || !uiStateSynced || !sessionDetailsLoaded) return;
    if (storedOrderLength >= MAX_PROJECT_ORDER_KEYS) return;
    const recorded = recordedOrderKeysRef.current;
    const keys = nextProjectKeysToRecord(projectKeysToRecord, recorded, MAX_SESSION_UI_IDS_PER_REQUEST);
    if (keys.length === 0) return;
    for (const key of keys) recorded.add(key);
    void applyUiStateRequest({ action: "add-projects", keys });
  }, [applyUiStateRequest, loading, projectKeysToRecord, sessionDetailsLoaded, storedOrderLength, uiStateSynced]);

  // Every project in the groups' order, then those with sessions but no
  // group (all of them archived, or pinned while the project is not): the
  // project menus of the New menu and of the bar above a fresh composer,
  // with the names the user gave them.
  const projectNames = useMemo(() => {
    const names: Record<string, string> = { ...(uiState.projectNames ?? {}) };
    for (const [key, entry] of Object.entries(projectSettings ?? {})) {
      const name = entry.appearance?.name;
      if (name) names[key] = name;
    }
    return names;
  }, [projectSettings, uiState.projectNames]);
  const projectColors = useMemo(() => {
    const colors: Record<string, ProjectColorId> = {};
    for (const [key, entry] of Object.entries(projectSettings ?? {})) {
      const color = entry.appearance?.color;
      if (color) colors[key] = color;
    }
    return colors;
  }, [projectSettings]);
  const projectChoiceList = useMemo(
    () => mergeProjectChoices(model.projects, recentProjects, projectNames, projectColors),
    [model.projects, recentProjects, projectNames, projectColors],
  );

  // What both pickers show for this cwd: the project, its worktrees where
  // the composer's bar offers them (the top of a git checkout), every project. The
  // tree is rebuilt on every refresh and running poll; the bar above a fresh
  // composer hears of it only when something it shows changed.
  const newSessionContext = useMemo<NewSessionContext | null>(() => {
    if (!selectedCwd || !selectedProject) return null;
    const listed = showWorktreeSwitcher && worktreeState !== null;
    return {
      cwd: selectedCwd,
      project: withProjectAlias(selectedProject, projectNames, projectColors),
      worktrees: listed ? worktreeState.worktrees.map(({ path, branch, isMain }) => ({ path, branch, isMain })) : null,
      currentWorktreePath: listed ? currentWorktreePath : null,
      projects: projectChoiceList,
    };
  }, [selectedCwd, selectedProject, showWorktreeSwitcher, worktreeState, currentWorktreePath, projectChoiceList, projectNames, projectColors]);
  const newSessionContextSignature = newSessionContextKey(newSessionContext);
  useEffect(() => {
    onNewSessionContextChange?.(newSessionContext);
    // The signature captures the context's content; this reports the render's
    // value whenever that content changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newSessionContextSignature, onNewSessionContextChange]);

  // Picking a session in another group makes its project current. The group
  // that was current keeps its look instead of folding up under the pointer
  // (keepOutgoingGroupOpen), before the browser paints the change. For the
  // page only: saved, every project visited would come back open after a reload.
  const previousCurrentProjectKeyRef = useRef(currentProjectKey);
  useLayoutEffect(() => {
    const previous = previousCurrentProjectKeyRef.current;
    previousCurrentProjectKeyRef.current = currentProjectKey;
    if (previous === null || previous === currentProjectKey) return;
    const outgoing = projectByKey.get(previous);
    setKeptOpenGroups((kept) => keepOutgoingGroupOpen(kept, groupExpansion, outgoing));
  }, [currentProjectKey, groupExpansion, projectByKey]);

  // An explicit choice for the groups `keys` (null: every group): saved, and
  // it replaces what the page kept open for them.
  // A group it folds also drops its "show more" window: opened again, it
  // shows its first rows only.
  const saveGroupChoices = useCallback((next: Readonly<Record<string, boolean>>, keys: readonly string[] | null) => {
    setGroupExpansion(next);
    saveGroupExpansion(next);
    setKeptOpenGroups((kept) => forgetKeptOpenGroups(kept, keys));
    setMoreShown((shown) => forgetShownMoreOfFolded(shown, next, keys));
  }, []);

  /**
   * Where focus goes when the control it was on is gone: the toolbar row's
   * search button, always there and enabled.
   */
  const focusFallback = useCallback(() => searchButtonRef.current, []);

  // A family's row where the tree shows it now (pinned, in its group, or in
  // the open archive view), else the selected tab.
  const familyRowButton = useCallback((rootId: string): HTMLElement | null => {
    const panel = sessionsPanelRef.current;
    for (const context of ["pinned", "group", "archive"]) {
      const key = CSS.escape(`session:${context}:${rootId}`);
      const button = panel?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-main`);
      if (button && button.getClientRects().length > 0) return button;
    }
    return focusFallback();
  }, [focusFallback]);

  // A project's group header (its toggle), else the selected tab.
  const groupHeaderButton = useCallback((projectKey: string): HTMLElement | null => {
    const key = CSS.escape(`group:${projectKey}`);
    const button = sessionsPanelRef.current?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-group-toggle`);
    return button && button.getClientRects().length > 0 ? button : focusFallback();
  }, [focusFallback]);

  // Pin and archive changes apply at once and are saved in the background; a
  // refused save rolls back (useSessionUiState) and says why in a toast.
  const applyUiState = useCallback(async (request: SessionUiStateRequest) => {
    const ok = await applyUiStateRequest(request);
    if (!ok) setUiWriteFailures((count) => count + 1);
    return ok;
  }, [applyUiStateRequest]);
  useEffect(() => {
    if (uiWriteFailures === shownUiWriteFailuresRef.current) return;
    shownUiWriteFailuresRef.current = uiWriteFailures;
    showToast(t("sidebar.uiStateFailed", { error: uiStateError ?? "" }));
  }, [uiWriteFailures, uiStateError, showToast, t]);

  // A drop, or Move up/down: the project goes next to another of its band.
  // Its band's projects without a place are saved first, top to bottom, so
  // it lands where the user saw it; past one request's worth (a full list, a
  // move before the first save), the bottom ones, which land where they
  // show. The moved group is then scrolled into view (a drop past a tall
  // group, a keyboard move); kept mounted until then, it is still there for
  // the menu to give focus back to.
  const moveProject = useCallback((projectKey: string, anchorKey: string, position: ProjectMovePosition) => {
    const project = projectByKey.get(projectKey);
    const anchor = projectByKey.get(anchorKey);
    // Pinned or unpinned in another window meanwhile: a move never crosses bands.
    if (!project || !anchor || project === anchor || project.pinned !== anchor.pinned) return;
    const add = model.unorderedKeysByBand[project.pinned ? "pinned" : "other"].slice(-MAX_SESSION_UI_IDS_PER_REQUEST);
    void applyUiState({ action: "move-project", projectKey, anchorKey, position, add });
    treeRevealIdRef.current += 1;
    setTreeReveal({ id: treeRevealIdRef.current, at: Date.now(), rowKey: `group:${projectKey}` });
  }, [applyUiState, model.unorderedKeysByBand, projectByKey]);

  // With `projectKey` (a group menu's "View archived") that project's header
  // goes to the top of the archive, unfolded if it was; the other projects
  // stay as they were.
  const openArchiveView = useCallback((projectKey?: string) => {
    setMenu(null);
    setArchiveView(true);
    // Search results would cover it.
    setSessionSearchOpen(false);
    if (projectKey === undefined) return;
    if (archiveCollapsed.includes(projectKey)) {
      const next = archiveCollapsed.filter((key) => key !== projectKey);
      setArchiveCollapsed(next);
      saveArchiveCollapsed(next);
    }
    treeRevealIdRef.current += 1;
    setArchiveReveal({ id: treeRevealIdRef.current, at: Date.now(), rowKey: `archive:${projectKey}`, block: "start" });
  }, [archiveCollapsed, setArchiveView]);

  // Opening the archive hides the tree that held focus (the footer link, a
  // menu's opener, the toast's View) and Back removes the archive's own
  // controls; while the view slides in or away, what it covers or what
  // leaves is inert first (focusIfHidden counts both). Focus that went with
  // them moves to the archive's Back button, then back to the pinned footer
  // that opened the view, or to the tab when that bar is not shown.
  const archiveBackRef = useRef<HTMLButtonElement>(null);
  const previousArchiveViewRef = useRef(archiveView);
  // Where closing the archive put focus: a fork opened from the archive
  // reveals its row and may take focus from there.
  const archiveCloseFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (previousArchiveViewRef.current === archiveView) return;
    previousArchiveViewRef.current = archiveView;
    if (archiveView) {
      focusIfHidden(archiveBackRef.current);
      return;
    }
    const footer = sessionsPanelRef.current?.querySelector<HTMLElement>(".sidebar-archive-footer-button");
    const target = footer && footer.getClientRects().length > 0 ? footer : focusFallback();
    focusIfHidden(target);
    if (target && document.activeElement === target) archiveCloseFocusRef.current = target;
  }, [archiveView, focusFallback]);

  // A session family's pin and archive flags live on its root session.
  const setFamilyPinned = useCallback((family: SessionFamily, pinned: boolean) => {
    void applyUiState({ action: "set", ids: [family.root.id], pinned });
  }, [applyUiState]);

  const markFamilyRead = useCallback((family: SessionFamily, read: boolean) => {
    setUnreadSessionIds((prev) => {
      const next = new Set(prev);
      if (read) {
        for (const id of familyIds(family)) next.delete(id);
      } else {
        // Subagents never carry the marker (loadSessions prunes them).
        next.add(family.root.id);
      }
      return next;
    });
  }, []);

  // Unread markers coming back (Undo, a refused archive), except on the
  // session that is open by now: it has been read.
  const restoreUnread = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    setUnreadSessionIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (id !== selectedSessionIdRef.current) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, []);

  const archiveFamilies = useCallback((families: readonly SessionFamily[]) => {
    const archivable = families.filter((family) => !family.root.transient);
    if (archivable.length === 0) return;
    const snapshot = snapshotUiState(archivable.map((family) => family.root.id));
    // Archived means dealt with: its unread markers go, and Undo brings them back.
    const memberIds = archivable.flatMap((family) => familyIds(family));
    const unreadBefore = memberIds.filter((id) => unreadSessionIds.has(id));
    // A request carries at most MAX_SESSION_UI_IDS_PER_REQUEST families, so a
    // big "Archive sessions older than 7 days" goes in parts; the write queue
    // of useSessionUiState keeps them, and an Undo after them, in order.
    for (const part of chunkForSessionUiRequests(archivable)) {
      const ids = part.map((family) => family.root.id);
      void applyUiState({ action: "set", ids, archived: true }).then((ok) => {
        // A refused part is back in the tree (rolled back): so are its markers.
        if (ok || unreadBefore.length === 0) return;
        const partIds = new Set(part.flatMap((family) => familyIds(family)));
        restoreUnread(unreadBefore.filter((id) => partIds.has(id)));
      });
    }
    if (unreadBefore.length > 0) {
      setUnreadSessionIds((prev) => {
        const next = new Set(prev);
        for (const id of memberIds) next.delete(id);
        return next;
      });
    }
    const message = archivable.length === 1
      ? t("sidebar.archivedToast", { title: shortTitle(sessionRowTitle(archivable[0].root), TOAST_TITLE_MAX) })
      : t("sidebar.archivedManyToast", { count: archivable.length });
    showToast(message, [
      {
        id: "undo",
        label: t("sidebar.undo"),
        onClick: () => {
          for (const entries of chunkForSessionUiRequests(snapshot)) {
            void applyUiState({ action: "restore", entries });
          }
          restoreUnread(unreadBefore);
          // The toast held focus; the first family back in the tree takes it.
          focusAfterCommit(() => familyRowButton(archivable[0].root.id));
        },
      },
      { id: "view", label: t("sidebar.viewArchive"), onClick: () => openArchiveView() },
    ]);
  }, [applyUiState, focusAfterCommit, familyRowButton, openArchiveView, restoreUnread, showToast, snapshotUiState, t, unreadSessionIds]);

  // The row's archive button. A running family would come straight back, so
  // it is not archived (the row offers no button for it either).
  const archiveFamily = useCallback((family: SessionFamily) => {
    if (familyIds(family).some((id) => runningSessionIds.has(id))) return;
    archiveFamilies([family]);
  }, [archiveFamilies, runningSessionIds]);

  // Out of the archive: one row's Restore, or an archive menu's Restore all
  // (in parts, as a bulk archive goes; Undo after them, in order).
  const restoreFamilies = useCallback((families: readonly SessionFamily[]) => {
    if (families.length === 0) return;
    const ids = families.map((family) => family.root.id);
    const snapshot = snapshotUiState(ids);
    for (const part of chunkForSessionUiRequests(ids)) {
      void applyUiState({ action: "set", ids: part, archived: false });
    }
    const message = families.length === 1
      ? t("sidebar.restoredToast", { title: shortTitle(sessionRowTitle(families[0].root), TOAST_TITLE_MAX) })
      : t("sidebar.restoredManyToast", { count: families.length });
    showToast(message, [
      {
        id: "undo",
        label: t("sidebar.undo"),
        onClick: () => {
          for (const entries of chunkForSessionUiRequests(snapshot)) {
            void applyUiState({ action: "restore", entries });
          }
          // Back in the archive view if it is open; else the tab takes focus.
          focusAfterCommit(() => familyRowButton(families[0].root.id));
        },
      },
    ]);
  }, [applyUiState, familyRowButton, focusAfterCommit, showToast, snapshotUiState, t]);

  const restoreFamily = useCallback((family: SessionFamily) => restoreFamilies([family]), [restoreFamilies]);

  const startRename = useCallback((family: SessionFamily) => {
    if (family.root.transient) return;
    setConfirmDeleteRootId(null);
    setRenamingRootId(family.root.id);
  }, []);

  const commitRename = useCallback(async (family: SessionFamily, renameValue: string) => {
    const session = family.root;
    const title = sessionRowTitle(session);
    const name = renameValue.trim();
    setRenamingRootId((current) => (current === session.id ? null : current));
    // No-op when unchanged: the fallback title (first message / id) isn't a
    // real stored name, so don't persist it as one. (The rename input seeds
    // from the same collapsed first message, so an untouched rename of a
    // skill-invoked session stays a no-op instead of persisting raw XML.)
    if (renameValue === title || name === (session.name ?? "")) return;
    try {
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      void loadSessions();
    } catch {
      // ignore
    }
  }, [loadSessions]);

  // A project's display name is pi-web's own (the UI state file): renaming
  // it never selects the project, nor moves, pins or folds its group. The
  // header's field goes as the name is saved; its toggle takes the focus.
  const startProjectRename = useCallback((project: SidebarProject) => {
    setRenamingProjectKey(project.key);
  }, []);

  const endProjectRename = useCallback((projectKey: string) => {
    setRenamingProjectKey((current) => (current === projectKey ? null : current));
    focusAfterCommit(() => groupHeaderButton(projectKey));
  }, [focusAfterCommit, groupHeaderButton]);

  const applyProjectSettingsPatch = useCallback(async (
    projectKey: string,
    patch: { appearance?: ProjectAppearancePatch },
  ): Promise<boolean> => {
    if (!onPatchProjectSettings) return false;
    const ok = await onPatchProjectSettings(projectKey, patch);
    if (!ok) showToast(t("sidebar.projectSettingsSaveFailed"));
    return ok;
  }, [onPatchProjectSettings, showToast, t]);

  const commitProjectRename = useCallback((project: SidebarProject, value: string) => {
    endProjectRename(project.key);
    const name = value.trim();
    if (name === project.name) return;
    const clear = name === "" || name === projectNameOf(project.root);
    if (clear && project.customName === null) return;
    void applyProjectSettingsPatch(project.key, { appearance: { name: clear ? null : name } });
  }, [applyProjectSettingsPatch, endProjectRename]);

  const performDelete = useCallback(async (family: SessionFamily) => {
    const session = family.root;
    if (session.transient) return;
    setConfirmDeleteRootId((current) => (current === session.id ? null : current));
    try {
      // The server deletes the family's subagent sessions with it.
      await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      onSessionDeleted?.(session.id);
      void loadSessions();
    } catch {
      // The row stays; the next refresh shows what happened.
    }
  }, [loadSessions, onSessionDeleted]);

  // Only Shift skips the confirmation (Shift+click, Shift+Enter or Shift+D in the menu).
  const requestDelete = useCallback((family: SessionFamily, shiftKey: boolean) => {
    if (shiftKey) {
      void performDelete(family);
    } else {
      setRenamingRootId(null);
      setConfirmDeleteRootId(family.root.id);
    }
  }, [performDelete]);

  // Fork (the row menu's F): the server copies the family's current branch
  // into a new session beside it (POST /api/sessions/[id]/fork) and leaves
  // the source as it is, running or not. The copy opens where its row is: the
  // archive view closes (the copy has no pin or archive flag), a group the
  // user collapsed opens, and the main tree scrolls to the row, which takes
  // focus when it is still on the source's row (or fell to the page). Called
  // after a request and from a toast, so always through openForkedRef: the
  // newest state and AppShell's newest selection handler, never a click-time
  // closure. `fromRowKey` is the row whose Fork this answers: focus may move
  // from it, and a phone's drawer stays open, since the copy looks just like
  // its source and only the sidebar (its row, the toast) tells them apart.
  // null is the toast's Open, which opens the copy as a row click does.
  const openForked = (forked: SessionInfo, fromRowKey: string | null) => {
    archiveCloseFocusRef.current = null;
    if (archiveView) setArchiveView(false);
    const groupKey = workspaceKeyOf(forked);
    if (Object.hasOwn(shownGroupExpansion, groupKey) && shownGroupExpansion[groupKey] === false) {
      const next = { ...groupExpansion };
      // Re-inserted, so the choice counts as the newest one kept.
      delete next[groupKey];
      next[groupKey] = true;
      saveGroupChoices(next, [groupKey]);
    }
    handleSelectSessionFromList(forked, undefined, undefined, { keepSidebarOpen: fromRowKey !== null });
    // The route invalidated the list: the next load has the copy.
    void loadSessions();
    const fromRow = fromRowKey ? `[data-row-key="${CSS.escape(fromRowKey)}"]` : null;
    treeRevealIdRef.current += 1;
    setTreeReveal({
      id: treeRevealIdRef.current,
      at: Date.now(),
      rowKey: `session:group:${forked.id}`,
      takeFocusFrom: (active) => (fromRow !== null && active.closest(fromRow) !== null) || active === archiveCloseFocusRef.current,
    });
  };
  const openForkedRef = useRef(openForked);
  openForkedRef.current = openForked;

  // One fork per session at a time: F again on a session whose fork is under
  // way does nothing; another session's Fork goes ahead.
  const forkingIdsRef = useRef(new Set<string>());
  const forkFamily = useCallback(async (row: SessionRow) => {
    const source = row.family.root;
    if (source.transient || forkingIdsRef.current.has(source.id)) return;
    forkingIdsRef.current.add(source.id);
    const selectedAtClick = selectedSessionIdRef.current;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(source.id)}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await res.json().catch(() => ({})) as { session?: SessionInfo; code?: string; error?: string };
      if (!res.ok || !data.session) {
        const { key, params } = forkFailureMessage(data.code, data.error ?? `HTTP ${res.status}`);
        showToast(t(key, params));
        // Deleted elsewhere (the pi CLI, another window): its row goes.
        if (data.code === "not_found") void loadSessions();
        return;
      }
      const forked = data.session;
      // The copy's name ends in the suffix that tells it from its source: the
      // toast's ellipsis cuts the name before it, never the suffix. A copy
      // left unnamed (its source had no title) is cut as other toasts are.
      const title = sessionRowTitle(forked);
      const { head: message, tail } = splitBeforeForkSuffix(t("sidebar.forkedToast", { title }), title)
        ?? { head: t("sidebar.forkedToast", { title: shortTitle(title, TOAST_TITLE_MAX) }), tail: undefined };
      if (selectedSessionIdRef.current !== selectedAtClick) {
        // Another session was opened meanwhile: the user stays there. The
        // copy waits in its group, unread (so it shows beyond the group's
        // limit), and the toast offers to open it.
        setAllSessions((current) => (current.some((session) => session.id === forked.id) ? current : [forked, ...current]));
        setUnreadSessionIds((prev) => new Set(prev).add(forked.id));
        void loadSessions();
        showToast(message, [{ id: "open", label: t("sidebar.open"), onClick: () => openForkedRef.current(forked, null) }], tail);
        return;
      }
      openForkedRef.current(forked, row.key);
      showToast(message, [], tail);
    } catch (error) {
      showToast(t("sidebar.forkFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      forkingIdsRef.current.delete(source.id);
    }
  }, [loadSessions, showToast, t]);

  const runSessionAction = (id: SessionMenuActionId, row: SessionRow, shiftKey: boolean) => {
    const { family } = row;
    switch (id) {
      case "pin": setFamilyPinned(family, true); break;
      case "unpin": setFamilyPinned(family, false); break;
      case "rename": startRename(family); break;
      case "fork": void forkFamily(row); break;
      case "mark-read": markFamilyRead(family, true); break;
      case "mark-unread": markFamilyRead(family, false); break;
      case "archive": archiveFamily(family); break;
      case "unarchive": restoreFamily(family); break;
      case "delete": requestDelete(family, shiftKey); break;
    }
  };

  const openRowMenu = useCallback((row: SessionRow, anchor: SidebarMenuAnchor, opener: HTMLElement | null, focusOnOpen = true) => {
    if (row.status.transient) return;
    setNewMenu(null);
    setMenu({ kind: "row", row, anchor, opener, focusOnOpen });
  }, []);

  // Right-click: an extension listening for the downstream event (a pi-web
  // integration) claims the row first; only an unclaimed event opens the
  // built-in menu. A transient row has nothing to offer, so the browser's own
  // menu stays.
  const handleContextMenu = useCallback((row: SessionRow, event: ReactMouseEvent) => {
    const session = row.family.root;
    if (session.id === renamingRootId || session.id === confirmDeleteRootId) return;
    if (dispatchSessionRowContextMenu({
      id: session.id,
      path: session.path,
      cwd: session.cwd,
      name: session.name,
      clientX: event.clientX,
      clientY: event.clientY,
      refresh: () => { void loadSessions(); },
    })) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (session.transient) return;
    event.preventDefault();
    const rowElement = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    // The keyboard's context-menu key reports no pointer position.
    const anchor: SidebarMenuAnchor = event.clientX === 0 && event.clientY === 0 && rowElement
      ? buttonAnchor(rowElement, "start")
      : { kind: "point", x: event.clientX, y: event.clientY };
    // Focus goes back into the row it came from (the keyboard case). An
    // element elsewhere (the composer) is not made the menu's opener, whose
    // next click the menu would take as "close"; it gets focus back after.
    const active = document.activeElement;
    const inRow = active instanceof HTMLElement && rowElement !== null && rowElement.contains(active);
    contextMenuFocusRef.current = !inRow && active instanceof HTMLElement && active !== document.body ? active : null;
    const keyboard = Boolean((event.nativeEvent as unknown as { piStarSyntheticKeyboard?: boolean }).piStarSyntheticKeyboard);
    openRowMenu(row, anchor, inRow ? active : null, keyboard);
  }, [confirmDeleteRootId, loadSessions, openRowMenu, renamingRootId]);

  const treeSelectionInput = useMemo(() => ({
    sessions: allSessions,
    uiState,
    runningIds: runningSessionIds,
    awaitingIds: awaitingInputSessionIds,
    unreadIds: unreadSessionIds,
    selectedSessionId,
  }), [allSessions, uiState, runningSessionIds, awaitingInputSessionIds, unreadSessionIds, selectedSessionId]);

  const handleGroupMenu = useCallback((project: SidebarProject, opener: HTMLElement) => {
    const now = Date.now();
    const olderCount = familiesToArchive(treeSelectionInput, project.key, ARCHIVE_OLDER_THAN_MS, now).length;
    const allCount = familiesToArchive(treeSelectionInput, project.key, "all", now).length;
    setNewMenu(null);
    setMenu({ kind: "group", project, olderCount, allCount, anchor: buttonAnchor(opener, "end"), opener });
  }, [treeSelectionInput]);

  // A group menu's two archive items: the same families, by age or all of them.
  const archiveProjectSessions = useCallback((project: SidebarProject, olderThanMs: number | "all") => {
    const ids = familiesToArchive(treeSelectionInput, project.key, olderThanMs, Date.now());
    archiveFamilies(ids.flatMap((id) => {
      const family = familyByRootId.get(id);
      return family ? [family] : [];
    }));
  }, [archiveFamilies, familyByRootId, treeSelectionInput]);

  const archiveOlderSessions = useCallback((project: SidebarProject) => {
    archiveProjectSessions(project, ARCHIVE_OLDER_THAN_MS);
  }, [archiveProjectSessions]);

  const archiveAllSessions = useCallback((project: SidebarProject) => {
    archiveProjectSessions(project, "all");
  }, [archiveProjectSessions]);

  // A project's "Delete all sessions…" (and the archive's deletes): the menu
  // turns into its question, focus on Cancel (the sheet's on a phone), so
  // Enter deletes nothing; Cancel goes back to the list. Delete closes the
  // menu and sends the families the question counts at that moment, running
  // ones kept (the server also keeps one that started since); toasts say how
  // it went. One run per project (or archive scope) at a time.
  const askProjectDelete = useCallback((projectKey: string, askDelete: boolean) => {
    setMenu((current) => (current?.kind === "group" && current.project.key === projectKey ? { ...current, askDelete } : current));
  }, []);

  const deletingRunsRef = useRef(new Set<string>());
  const deleteFamilyIds = useCallback(async (runKey: string, ids: readonly string[], focusTarget: () => HTMLElement | null) => {
    setMenu(null);
    if (ids.length === 0 || deletingRunsRef.current.has(runKey)) return;
    deletingRunsRef.current.add(runKey);
    showToast(t("sidebar.deletingSessions"));
    try {
      const outcome = await deleteProjectSessions(ids, fetch);
      for (const id of outcome.deleted) onSessionDeleted?.(id);
      // A group goes with its last session (in the tree, unless it is
      // current or pinned): focus that fell to the page with it moves on.
      void loadSessions().then(() => focusAfterCommit(focusTarget));
      if (outcome.error !== null) {
        showToast(t("sidebar.deleteFailed", { error: outcome.error }));
        return;
      }
      const count = outcome.deletedRoots.length;
      const parts = [count === 1 ? t("sidebar.deletedOneToast") : t("sidebar.deletedManyToast", { count })];
      if (outcome.running.length > 0) parts.push(t("sidebar.keptRunningToast", { count: outcome.running.length }));
      showToast(parts.join(" · "));
    } finally {
      deletingRunsRef.current.delete(runKey);
    }
  }, [focusAfterCommit, loadSessions, onSessionDeleted, showToast, t]);

  const deleteAllProjectSessions = useCallback((project: SidebarProject) => {
    const { ids } = familiesToDelete(treeSelectionInput, project.key);
    void deleteFamilyIds(`project:${project.key}`, ids, () => groupHeaderButton(project.key));
  }, [deleteFamilyIds, groupHeaderButton, treeSelectionInput]);

  // The archive's own menus: a project header's ⋯ (Restore all, Delete
  // all…) and the bar's (fold every project, Restore all, the two deletes).
  // Their counts are live; Restore and Delete take what is archived when
  // chosen. An archived family never runs, so nothing is kept back.
  // A project's archive header (its toggle), else the archive's Back, else the selected tab.
  const archiveHeaderButton = useCallback((projectKey: string | null): HTMLElement | null => {
    const key = projectKey === null ? null : CSS.escape(`archive:${projectKey}`);
    const button = key === null ? null : sessionsPanelRef.current?.querySelector<HTMLElement>(`[data-row-key="${key}"] .session-tree-group-toggle`);
    if (button && button.getClientRects().length > 0) return button;
    const back = archiveBackRef.current;
    return back && back.getClientRects().length > 0 ? back : focusFallback();
  }, [focusFallback]);

  const familiesOf = useCallback((ids: readonly string[]) => ids.flatMap((id) => {
    const family = familyByRootId.get(id);
    return family ? [family] : [];
  }), [familyByRootId]);

  const handleArchiveGroupMenu = useCallback((project: SidebarProject, opener: HTMLElement) => {
    setNewMenu(null);
    setMenu({ kind: "archive-group", project, anchor: buttonAnchor(opener, "end"), opener });
  }, []);

  const openArchiveMenu = useCallback((opener: HTMLElement) => {
    setNewMenu(null);
    setMenu((current) => (current?.kind === "archive" ? null : { kind: "archive", anchor: buttonAnchor(opener, "end"), opener }));
  }, []);

  const askArchiveDelete = useCallback((askDelete: ArchiveDeleteScope | undefined) => {
    setMenu((current) => {
      if (current?.kind === "archive") return { ...current, askDelete };
      if (current?.kind === "archive-group") return { ...current, askDelete: askDelete !== undefined };
      return current;
    });
  }, []);

  const archiveDeleteIds = useCallback((scope: ArchiveDeleteScope | { projectKey: string }) => archivedFamilyIds(
    treeSelectionInput,
    scope === "all" ? {} : scope === "old" ? { archivedBefore: Date.now() - ARCHIVED_DELETE_AFTER_MS } : scope,
  ), [treeSelectionInput]);

  const deleteArchived = useCallback((scope: ArchiveDeleteScope | { projectKey: string }) => {
    const ids = archiveDeleteIds(scope);
    const runKey = typeof scope === "string" ? `archive:${scope}` : `archive-project:${scope.projectKey}`;
    void deleteFamilyIds(runKey, ids, () => (typeof scope === "string" ? archiveHeaderButton(null) : archiveHeaderButton(scope.projectKey)));
  }, [archiveDeleteIds, archiveHeaderButton, deleteFamilyIds]);

  // Folding the archive's projects: one header, or (Alt+click, the bar's
  // menu) every one of them. Saved per browser, the newest choice last.
  const saveArchiveFolds = useCallback((next: readonly string[]) => {
    setArchiveCollapsed(next);
    saveArchiveCollapsed(next);
  }, []);
  const setAllArchiveGroupsExpanded = useCallback((expanded: boolean) => {
    const keys = archiveGroups.map((row) => row.project.key);
    const others = archiveCollapsed.filter((key) => !keys.includes(key));
    saveArchiveFolds(expanded ? others : [...others, ...keys]);
  }, [archiveCollapsed, archiveGroups, saveArchiveFolds]);
  const handleToggleArchiveGroup = useCallback((projectKey: string, all: boolean) => {
    const expanded = archiveCollapsed.includes(projectKey);
    if (all) {
      setAllArchiveGroupsExpanded(expanded);
      return;
    }
    const others = archiveCollapsed.filter((key) => key !== projectKey);
    saveArchiveFolds(expanded ? others : [...others, projectKey]);
  }, [archiveCollapsed, saveArchiveFolds, setAllArchiveGroupsExpanded]);

  // A group's "+": a new session at once. The current project starts in the
  // sidebar's worktree, another one in its root (the main checkout); the bar
  // above the fresh composer picks another worktree. The group's own key and
  // root go along, so a worktree is never taken for another project, and a
  // pinned project without sessions keeps its server identity.
  const handleGroupNew = useCallback((project: SidebarProject) => {
    setMenu(null);
    startNewSessionIn(newSessionTargetForProject(project, selectedCwd));
  }, [selectedCwd, startNewSessionIn]);

  const closeMenu = useCallback(() => setMenu(null), []);

  // After a right-click menu, focus returns to where it was unless the chosen
  // action put it somewhere (a rename field, a delete confirmation).
  useEffect(() => {
    if (menu !== null) return;
    const previous = contextMenuFocusRef.current;
    contextMenuFocusRef.current = null;
    if (!previous?.isConnected) return;
    const active = document.activeElement;
    if (!active || active === document.body) previous.focus({ preventScroll: true });
  }, [menu]);

  // A row whose menu is open can leave the tree (archived or deleted in
  // another window): its menu goes with it.
  const visibleRows = archiveView ? archiveRows : model.rows;
  useEffect(() => {
    if (menu?.kind === "row" && !visibleRows.some((row) => row.key === menu.row.key)) setMenu(null);
    if (menu?.kind === "archive-group" && !visibleRows.some((row) => row.key === `archive:${menu.project.key}`)) setMenu(null);
  }, [menu, visibleRows]);

  // Rows are rebuilt on every refresh; the menu acts on the current one.
  const menuRow = menu?.kind === "row"
    ? (visibleRows.find((row): row is SessionRow => row.kind === "session" && row.key === menu.row.key) ?? menu.row)
    : null;

  const handleSelectFamily = useCallback((family: SessionFamily) => {
    handleSelectSessionFromList(family.root);
  }, [handleSelectSessionFromList]);

  // Every group at once: a group's menu, or Alt+click on its header.
  // Re-inserted, so the choices count as the newest ones kept.
  const setAllGroupsExpanded = useCallback((expanded: (project: SidebarProject) => boolean) => {
    const next = { ...groupExpansion };
    for (const project of model.projects) {
      delete next[project.key];
      next[project.key] = expanded(project);
    }
    saveGroupChoices(next, null);
  }, [groupExpansion, model.projects, saveGroupChoices]);

  // Expanding or collapsing a group only changes the view: it never moves the
  // cwd (picking a project does that, in the New menu). With Alt, every group
  // follows the one clicked, as in a Finder outline.
  const handleToggleGroup = useCallback((projectKey: string, all: boolean) => {
    const project = projectByKey.get(projectKey);
    if (!project) return;
    const expanded = !isGroupExpanded(project, shownGroupExpansion);
    if (all) {
      setAllGroupsExpanded(() => expanded);
      return;
    }
    const next = { ...groupExpansion };
    // Re-inserted, so the choice counts as the newest one kept.
    delete next[projectKey];
    next[projectKey] = expanded;
    saveGroupChoices(next, [projectKey]);
  }, [groupExpansion, projectByKey, saveGroupChoices, setAllGroupsExpanded, shownGroupExpansion]);

  // The window a click opens is the one its row offers now (`nextShown`):
  // decided at the click, by position, so a row that turns selected, unread
  // or running later never shifts it.
  const handleShowMore = useCallback((key: string) => {
    const row = model.rows.find((item) => (item.kind === "group-more" && item.projectKey === key)
      || (item.kind === "pinned-more" && key === PINNED_MORE_KEY));
    if (row?.kind !== "group-more" && row?.kind !== "pinned-more") return;
    setMoreShown((prev) => showMoreFamilies(prev, key, row.nextShown));
  }, [model.rows]);
  const handleShowLess = useCallback((key: string) => {
    setMoreShown((prev) => showLessFamilies(prev, key));
  }, []);

  const handleTogglePinned = () => {
    const next = !pinnedCollapsed;
    setPinnedCollapsed(next);
    savePinnedCollapsed(next);
    // Folded, the pinned section drops its "show more" window as a group does.
    if (next) setMoreShown((shown) => showLessFamilies(shown, PINNED_MORE_KEY));
  };

  // The folder picker starts the session its folder will hold: the header's
  // New menu is where opening (or creating) a project lives now.
  const handleOpenOtherProject = (opener?: HTMLElement | null) => {
    folderPickRef.current = (target) => startNewSessionIn(target);
    folderReturnFocusRef.current = opener ?? null;
    setCustomPathError(null);
    setCustomPathOpen(true);
  };

  // The header's New menu, under the caret beside New: the main button starts
  // a session in the current project; this one adds the projects a session can
  // start in, so opening or creating a project no longer waits at the end of
  // the session list. Picking a project starts there, as a group's "+" does;
  // the folder item hands over to the picker (which also creates folders).
  const openNewMenu = useCallback((opener: HTMLElement) => {
    setMenu(null);
    setNewMenu({ anchor: buttonAnchor(opener, "end"), opener });
  }, []);

  const newMenuItems = (opener: HTMLElement | null): SidebarMenuItem[] => {
    // The projects used last, the current one left out: the main button names it.
    const recentChoices = recentProjects
      .filter((project) => project.key !== currentProjectKey)
      .map((project) => projectChoiceList.find((choice) => choice.key === project.key)
        ?? withProjectAlias(project, projectNames, projectColors))
      .slice(0, 5);
    return [
      {
        type: "item",
        id: "new-session",
        label: t("sidebar.newSession"),
        icon: <PlusIcon size={13} />,
        note: selectedProject ? shortenPath(selectedProject.root) : undefined,
        shortcut: "N",
        disabled: !selectedCwd,
        disabledReason: t("sidebar.selectProject"),
        onSelect: () => handleNewSession(),
      },
      {
        type: "item",
        id: "open-project",
        label: t("sidebar.openOrCreateProject"),
        icon: <FolderPlusIcon size={13} />,
        shortcut: "O",
        onSelect: () => handleOpenOtherProject(opener),
      },
      ...(recentChoices.length > 0 ? [
        { type: "separator", id: "separator-projects" } as const,
        { type: "header", id: "recent-projects", label: t("sidebar.recentProjects") } as const,
        ...recentChoices.map((choice): SidebarMenuItem => {
          const activity = projectActivity.get(choice.key);
          return {
            type: "item",
            id: `open-project:${choice.key}`,
            label: choice.alias ?? projectNameOf(choice.root),
            icon: <FolderIcon size={13} />,
            note: shortenPath(choice.root),
            title: choice.root,
            badge: activity ? <ActivitySummary running={activity.running} unread={activity.unread} t={t} /> : undefined,
            onSelect: () => {
              const project = projectByKey.get(choice.key);
              startNewSessionIn(project
                ? newSessionTargetForProject(project, selectedCwd)
                : { cwd: choice.root, projectKey: choice.key, projectRoot: choice.root });
            },
          };
        }),
      ] : []),
    ];
  };
  const sessionMenuItems = (row: SessionRow): SidebarMenuItem[] => sessionMenuEntries(row.context, row.status).map((entry, index) => {
    if (entry.kind === "separator") return { type: "separator", id: `separator-${index}` };
    const label = t(SESSION_ACTION_LABEL_KEYS[entry.id]);
    return {
      type: "item",
      id: entry.id,
      label: entry.id === "delete" ? `${label}…` : label,
      icon: sessionActionIcon(entry.id),
      shortcut: entry.shortcut,
      danger: entry.id === "delete",
      disabled: entry.disabledReason !== undefined,
      disabledReason: entry.disabledReason === "running" ? t("sidebar.cannotArchiveRunning") : undefined,
      onSelect: ({ shiftKey }) => runSessionAction(entry.id, row, shiftKey),
    };
  });

  const groupMenuItems = (project: SidebarProject, olderCount: number, allCount: number): SidebarMenuItem[] => {
    const archivedCount = archiveIndex.countByProject.get(project.key) ?? 0;
    const deletable = familiesToDelete(treeSelectionInput, project.key);
    // Within the project's band; disabled at its edges.
    const up = adjacentProjectMove(model.projects, project.key, "up");
    const down = adjacentProjectMove(model.projects, project.key, "down");
    const nameItems = projectNameMenuEntries(project).map((id): SidebarMenuItem => (id === "rename-project" ? {
      type: "item",
      id,
      label: t("sidebar.renameProject"),
      icon: <PencilIcon />,
      onSelect: () => startProjectRename(project),
    } : {
      type: "item",
      id,
      label: t("sidebar.resetProjectName"),
      icon: <RestoreIcon />,
      onSelect: () => { void applyProjectSettingsPatch(project.key, { appearance: { name: null } }); },
    }));
    // Three groups, by what they act on: the project itself, its place in the
    // list, its sessions (Delete all last, in red).
    return [
      {
        type: "item",
        id: "pin-project",
        label: t(project.pinned ? "sidebar.unpinProject" : "sidebar.pinProject"),
        icon: project.pinned ? <PinOffIcon /> : <PinIcon />,
        onSelect: () => { void applyUiState({ action: "pin-project", projectKey: project.key, root: project.root, pinned: !project.pinned }); },
      },
      ...nameItems,
      {
        type: "item",
        id: "project-color",
        label: t("sidebar.projectColor"),
        icon: <span className="project-color-dot" data-project-color={project.color ?? undefined} aria-hidden="true" />,
        onSelect: ({ keepOpen }) => {
          keepOpen();
          setMenu((current) => (current?.kind === "group" ? { ...current, askColor: true, askDelete: false } : current));
        },
      },
      ...(onOpenProjectSettings ? [{
        type: "item" as const,
        id: "project-settings",
        label: t("sidebar.projectSettings"),
        icon: <PencilIcon />,
        onSelect: () => {
          setMenu(null);
          onOpenProjectSettings({ key: project.key, root: project.root, name: project.name });
        },
      }] : []),
      { type: "separator", id: "separator-layout" },
      {
        type: "item",
        id: "move-up",
        label: t("sidebar.moveProjectUp"),
        icon: <ChevronIcon className="sidebar-icon-up" />,
        disabled: up === null,
        onSelect: () => { if (up) moveProject(project.key, up.anchorKey, up.position); },
      },
      {
        type: "item",
        id: "move-down",
        label: t("sidebar.moveProjectDown"),
        icon: <ChevronIcon className="sidebar-icon-down" />,
        disabled: down === null,
        onSelect: () => { if (down) moveProject(project.key, down.anchorKey, down.position); },
      },
      {
        // This project open, every other one closed.
        type: "item",
        id: "collapse-others",
        label: t("sidebar.collapseOtherGroups"),
        icon: <ChevronIcon />,
        disabled: model.projects.every((other) => isGroupExpanded(other, shownGroupExpansion) === (other.key === project.key)),
        onSelect: () => setAllGroupsExpanded((other) => other.key === project.key),
      },
      {
        type: "item",
        id: "expand-all",
        label: t("sidebar.expandAllGroups"),
        icon: <ChevronIcon className="sidebar-icon-down" />,
        disabled: model.projects.every((other) => isGroupExpanded(other, shownGroupExpansion)),
        onSelect: () => setAllGroupsExpanded(() => true),
      },
      { type: "separator", id: "separator-sessions" },
      {
        type: "item",
        id: "archive-older",
        label: t("sidebar.archiveOlderThanWeek", { count: olderCount }),
        icon: <ArchiveIcon />,
        disabled: olderCount === 0,
        onSelect: () => archiveOlderSessions(project),
      },
      {
        type: "item",
        id: "archive-all",
        label: t("sidebar.archiveAllSessions", { count: allCount }),
        icon: <ArchiveIcon />,
        disabled: allCount === 0,
        onSelect: () => archiveAllSessions(project),
      },
      {
        type: "item",
        id: "view-archived",
        label: t("sidebar.viewArchived", { count: archivedCount }),
        icon: <ArchiveIcon />,
        disabled: archivedCount === 0,
        onSelect: () => openArchiveView(project.key),
      },
      {
        type: "item",
        id: "delete-all",
        label: t("sidebar.deleteProjectSessions", { count: deletable.ids.length }),
        icon: <TrashIcon />,
        danger: true,
        disabled: deletable.ids.length === 0,
        onSelect: ({ keepOpen }) => {
          keepOpen();
          askProjectDelete(project.key, true);
        },
      },
    ];
  };

  // A menu's delete question (a project's "Delete all sessions…", the
  // archive's deletes); its counts are live.
  const deleteQuestionBody = ({ heading, headingTitle, notes, count, onConfirm, onCancel }: {
    heading: string;
    headingTitle?: string;
    notes: string[];
    count: number;
    onConfirm: () => void;
    onCancel: () => void;
  }): ReactNode => (
    <div className="sidebar-menu-question">
      <div className="sidebar-menu-header" title={headingTitle}>{heading}</div>
      {notes.map((note) => <p key={note} className="sidebar-menu-question-text">{note}</p>)}
      <div className="sidebar-menu-question-buttons">
        <button type="button" className="sidebar-menu-question-confirm" disabled={count === 0} onClick={onConfirm}>
          {t("sidebar.deleteCount", { count })}
        </button>
        {!isMobile && (
          <button type="button" className="sidebar-menu-question-cancel" data-sidebar-menu-autofocus="" onClick={onCancel}>
            {t("sidebar.cancel")}
          </button>
        )}
      </div>
    </div>
  );

  const projectDeleteBody = (project: SidebarProject): ReactNode => {
    const { ids, running } = familiesToDelete(treeSelectionInput, project.key);
    return deleteQuestionBody({
      heading: t("sidebar.deleteProjectSessionsHeading", { name: project.name }),
      headingTitle: project.root,
      notes: [
        t("sidebar.deleteProjectSessionsMessage"),
        ...(running > 0 ? [t("sidebar.deleteProjectSessionsRunning", { count: running })] : []),
      ],
      count: ids.length,
      onConfirm: () => deleteAllProjectSessions(project),
      onCancel: () => askProjectDelete(project.key, false),
    });
  };

  const archiveGroupMenuItems = (project: SidebarProject): SidebarMenuItem[] => {
    const ids = archiveDeleteIds({ projectKey: project.key });
    return [
      {
        type: "item",
        id: "restore-all",
        label: t("sidebar.restoreAllArchived", { count: ids.length }),
        icon: <RestoreIcon />,
        disabled: ids.length === 0,
        onSelect: () => restoreFamilies(familiesOf(ids)),
      },
      { type: "separator", id: "separator-delete" },
      {
        type: "item",
        id: "delete-all",
        label: t("sidebar.deleteAllArchived", { count: ids.length }),
        icon: <TrashIcon />,
        danger: true,
        disabled: ids.length === 0,
        onSelect: ({ keepOpen }) => {
          keepOpen();
          askArchiveDelete("all");
        },
      },
    ];
  };

  const archiveMenuItems = (): SidebarMenuItem[] => {
    const all = archiveDeleteIds("all");
    const old = archiveDeleteIds("old");
    const folded = archiveGroups.filter((row) => !row.expanded).length;
    return [
      {
        type: "item",
        id: "collapse-all",
        label: t("sidebar.collapseAllGroups"),
        icon: <ChevronIcon />,
        disabled: folded === archiveGroups.length,
        onSelect: () => setAllArchiveGroupsExpanded(false),
      },
      {
        type: "item",
        id: "expand-all",
        label: t("sidebar.expandAllGroups"),
        icon: <ChevronIcon className="sidebar-icon-down" />,
        disabled: folded === 0,
        onSelect: () => setAllArchiveGroupsExpanded(true),
      },
      { type: "separator", id: "separator-sessions" },
      {
        type: "item",
        id: "restore-all",
        label: t("sidebar.restoreAllArchived", { count: all.length }),
        icon: <RestoreIcon />,
        disabled: all.length === 0,
        onSelect: () => restoreFamilies(familiesOf(all)),
      },
      {
        type: "item",
        id: "delete-old",
        label: t("sidebar.deleteOldArchived", { count: old.length }),
        icon: <TrashIcon />,
        danger: true,
        disabled: old.length === 0,
        onSelect: ({ keepOpen }) => {
          keepOpen();
          askArchiveDelete("old");
        },
      },
      {
        type: "item",
        id: "delete-all",
        label: t("sidebar.deleteAllArchived", { count: all.length }),
        icon: <TrashIcon />,
        danger: true,
        disabled: all.length === 0,
        onSelect: ({ keepOpen }) => {
          keepOpen();
          askArchiveDelete("all");
        },
      },
    ];
  };

  const archiveDeleteBody = (scope: ArchiveDeleteScope | { projectKey: string }, project: SidebarProject | null): ReactNode => deleteQuestionBody({
    heading: project
      ? t("sidebar.deleteArchivedInProjectHeading", { name: project.name })
      : t(scope === "old" ? "sidebar.deleteOldArchivedHeading" : "sidebar.deleteAllArchivedHeading"),
    headingTitle: project?.root,
    notes: [t("sidebar.deleteArchivedMessage")],
    count: archiveDeleteIds(scope).length,
    onConfirm: () => deleteArchived(scope),
    onCancel: () => askArchiveDelete(undefined),
  });

  let menuTitle: string | undefined;
  let menuLabel = "";
  // Room for "Archive sessions older than 7 days · N".
  let menuWidth: number | undefined;
  let menuItems: SidebarMenuItem[] | undefined;
  let menuBody: ReactNode = null;
  if (menu?.kind === "row" && menuRow) {
    menuTitle = sessionRowTitle(menuRow.family.root);
    menuLabel = t("sidebar.sessionActions");
    menuItems = sessionMenuItems(menuRow);
  } else if (menu?.kind === "group") {
    // The project as the tree has it now: pinned, unpinned, renamed or moved in another window while the menu is open.
    const project = projectByKey.get(menu.project.key) ?? menu.project;
    menuTitle = project.name;
    menuLabel = t("sidebar.projectActions", { name: project.name });
    menuItems = groupMenuItems(project, menu.olderCount, menu.allCount);
    if (menu.askDelete) menuBody = projectDeleteBody(project);
    else if (menu.askColor) {
      menuWidth = 288;
      menuBody = (
        <div className="project-menu-color-body">
          <div className="project-menu-color-title">{t("sidebar.projectColor")}</div>
          <div className="project-color-swatches" role="radiogroup" aria-label={t("sidebar.projectColor")}>
            {PROJECT_COLOR_IDS.map((color, index) => (
              <button
                key={color}
                type="button"
                role="menuitemradio"
                aria-checked={project.color === color}
                aria-label={t(`projectSettings.color.${color}`)}
                title={t(`projectSettings.color.${color}`)}
                className="project-color-swatch"
                data-sidebar-menu-item=""
                {...(index === 0 ? { "data-sidebar-menu-autofocus": "" } : {})}
                onClick={() => {
                  setMenu(null);
                  void applyProjectSettingsPatch(project.key, { appearance: { color } });
                }}
              >
                <span className="project-color-dot" data-project-color={color} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={project.color === null}
              aria-label={t("projectSettings.color.default")}
              title={t("projectSettings.color.default")}
              className="project-color-swatch"
              data-sidebar-menu-item=""
              onClick={() => {
                setMenu(null);
                void applyProjectSettingsPatch(project.key, { appearance: { color: null } });
              }}
            >
              <span className="project-color-dot" aria-hidden="true" />
            </button>
          </div>
        </div>
      );
    }
    menuWidth ??= 264;
  } else if (menu?.kind === "archive-group") {
    const project = archiveGroups.find((row) => row.project.key === menu.project.key)?.project ?? menu.project;
    menuTitle = project.name;
    menuLabel = t("sidebar.archivedProjectActions", { name: project.name });
    menuItems = archiveGroupMenuItems(project);
    if (menu.askDelete) menuBody = archiveDeleteBody({ projectKey: project.key }, project);
    menuWidth = 248;
  } else if (menu?.kind === "archive") {
    menuTitle = t("sidebar.archived");
    menuLabel = t("sidebar.archiveActions");
    menuItems = archiveMenuItems();
    if (menu.askDelete) menuBody = archiveDeleteBody(menu.askDelete, null);
    menuWidth = 280;
  }

  // The tree row (and the button in it) that the open menu belongs to.
  const activeMenuRowKey = menu?.kind === "row"
    ? menu.row.key
    : menu?.kind === "group" ? `group:${menu.project.key}`
    : menu?.kind === "archive-group" ? `archive:${menu.project.key}` : null;

  const treeLayout = touchRows ? "mobile" : "desktop";
  // Until pins and archive have loaded, archived rows would flash in.
  const treeLoading = loading || !uiStateLoaded;
  const treeProps = {
    layout: treeLayout,
    loading: treeLoading,
    error,
    visible,
    renamingRootId,
    renamingProjectKey,
    confirmDeleteRootId,
    activeMenuRowKey,
    onSelectFamily: handleSelectFamily,
    onToggleGroup: handleToggleGroup,
    onShowMore: handleShowMore,
    onShowLess: handleShowLess,
    onTogglePinned: handleTogglePinned,
    onArchiveFamily: archiveFamily,
    onRestoreFamily: restoreFamily,
    onOpenRowMenu: openRowMenu,
    onRowContextMenu: handleContextMenu,
    onRenameCommit: (family: SessionFamily, value: string) => { void commitRename(family, value); },
    onRenameCancel: () => setRenamingRootId(null),
    onRenameProjectCommit: commitProjectRename,
    onRenameProjectCancel: () => { if (renamingProjectKey) endProjectRename(renamingProjectKey); },
    onDeleteConfirm: (family: SessionFamily) => { void performDelete(family); },
    onDeleteCancel: () => {
      const rootId = confirmDeleteRootId;
      setConfirmDeleteRootId(null);
      // Cancel goes with the confirmation: the row's own button takes focus.
      if (rootId) focusAfterCommit(() => familyRowButton(rootId));
    },
    onGroupNew: handleGroupNew,
    onGroupMenu: handleGroupMenu,
    onPinEmptyGroup: (project: SidebarProject) => {
      void applyUiState({ action: "pin-project", projectKey: project.key, root: project.root, pinned: true });
      // The button goes with the pin: its group's header takes the focus.
      focusAfterCommit(() => groupHeaderButton(project.key));
    },
    onToggleArchiveGroup: handleToggleArchiveGroup,
    onArchiveGroupMenu: handleArchiveGroupMenu,
    onOpenArchive: () => openArchiveView(),
    // The archive view has no group rows: only the main tree's can be dragged.
    onMoveGroup: moveProject,
  } as const;

  useHeaderFit(headerRef, ["brand", t("sidebar.new"), t("sidebar.openProject")].join("\n"));
  const archivedCount = model.archivedCount;

  return (
    <div
      ref={sidebarRef}
      className={`session-sidebar${toast ? " has-toast" : ""}`}
    >
      {customPathOpen && (
        <DirectoryPicker
          initialPath={customPathValue}
          busy={customPathValidating}
          error={customPathError}
          onCancel={() => {
            // The composer's "Open another project…" puts focus back on its
            // control: the picker took it and leaves nothing behind.
            const opener = folderReturnFocusRef.current;
            folderPickRef.current = null;
            folderReturnFocusRef.current = null;
            setCustomPathOpen(false);
            setCustomPathError(null);
            if (opener) focusAfterCommit(() => (opener.isConnected ? opener : null));
          }}
          onSelect={(path) => void commitCustomPath(path)}
        />
      )}
      {/* One toolbar row, in the cells of the chat's top bar beside it (its
          line continues that bar's): the brand, New (and its project menu),
          then the sessions' search. */}
      <div ref={headerRef} className="sidebar-header">
        <PiWebTitle />
        <span className="sidebar-header-spacer" />
        <div className="sidebar-new-split">
          <button
            type="button"
            className="sidebar-new-button"
            style={{ position: "relative" }}
            onClick={(event) => {
              if (event.detail > 0) shortcuts.showShortcutTip(selectedCwd ? "session.new" : "project.open");
              // Without a project there is no session to start: the button that
              // would be dead opens one instead.
              if (selectedCwd) handleNewSession();
              else handleOpenOtherProject(event.currentTarget);
            }}
            title={shortcutTitle(
              selectedCwd ? t("sidebar.newSessionTitle", { path: selectedCwd }) : t("sidebar.openProjectTitle"),
              shortcuts.keycap(selectedCwd ? "session.new" : "project.open"),
            )}
            aria-keyshortcuts={shortcuts.ariaKeyShortcuts(selectedCwd ? "session.new" : "project.open") || undefined}
          >
            {selectedCwd ? <PlusIcon size={12} /> : <FolderPlusIcon size={12} />}
            <span className="sidebar-new-label">{selectedCwd ? t("sidebar.new") : t("sidebar.openProject")}</span>
            <ShortcutBadge commandId={selectedCwd ? "session.new" : "project.open"} />
          </button>
          <button
            type="button"
            className="sidebar-new-caret"
            aria-haspopup="menu"
            aria-expanded={newMenu !== null}
            aria-label={t("sidebar.newMenuTitle")}
            title={t("sidebar.newMenuTitle")}
            onClick={(event) => openNewMenu(event.currentTarget)}
          >
            <ChevronIcon size={10} className="sidebar-icon-down" />
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            const next = sidebarMode === "grouped" ? "by-date" : "grouped";
            setSidebarMode(next);
            saveSidebarMode(next);
          }}
          title={t(sidebarMode === "grouped" ? "sidebar.sortByDate" : "sidebar.sortByProject")}
          aria-label={t(sidebarMode === "grouped" ? "sidebar.sortByDate" : "sidebar.sortByProject")}
          aria-pressed={sidebarMode === "by-date"}
          className={`sidebar-search-toggle sidebar-mode-toggle${sidebarMode === "by-date" ? " is-active" : ""}`}
        >
          <ClockIcon size={16} />
        </button>
        <button
          ref={searchButtonRef}
          type="button"
          onClick={() => setSessionSearchOpen((open) => !open)}
          title={t("sidebar.toggleSessionSearch")}
          aria-label={t("sidebar.toggleSessionSearch")}
          aria-expanded={sessionSearchOpen}
          aria-controls="session-search-input"
          className={`sidebar-search-toggle${sessionSearchOpen ? " is-active" : ""}`}
        >
          <SearchIcon size={16} />
        </button>
      </div>

      {/* Sessions: every project's sessions, or the archive. A tab's panel,
          or the top section, always shown, filling what the files leave. */}
      <div
        ref={sessionsPanelRef}
        id="session-sidebar-panel-sessions"
        role="region"
        aria-label={t("sidebar.tabSessions")}
        className="sidebar-panel sidebar-sessions-panel"
      >
        {sessionSearchOpen && (
          <div className="sidebar-search">
            <input
              id="session-search-input"
              type="search"
              dir="auto"
              autoFocus
              value={sessionSearchQuery}
              maxLength={200}
              aria-label={t("sidebar.searchSessions")}
              placeholder={t("sidebar.searchSessions")}
              onChange={(event) => setSessionSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.stopPropagation();
                  setSessionSearchQuery("");
                }
              }}
              className="sidebar-search-input"
            />
          </div>
        )}
        <SessionSearch
          open={sessionSearchOpen}
          query={sessionSearchQuery}
          selectedSessionId={selectedSessionId}
          onSelectSession={handleSelectSessionFromList}
          archivedSessionIds={archiveIndex.ids}
          projectNames={projectNames}
          projectColors={projectColors}
        >
          {/* The tree and the archive view share one cell: the archive
              slides in over the tree and away from it again. */}
          <div className="sidebar-sessions-views">
            {/* Kept mounted under the archive view, so going back finds it as
                it was: inert while the archive slides in, then hidden. */}
            <div className="sidebar-sessions-view" hidden={archiveMotion.mainHidden} inert={archiveMotion.mainInert}>
              <SessionTree
                {...treeProps}
                rows={model.rows}
                emptyLabel={t("sidebar.noSessions")}
                reveal={treeReveal}
                onRevealHandled={handleRevealHandled}
              />
            </div>
            {/* Mounted while open and on its way out, inert then, so nothing
                in it is clicked twice; the tree is back under it at once. */}
            {archiveMotion.archiveMounted && (
              <div
                className={`sidebar-sessions-view sidebar-archive-view${archiveMotion.archiveClass ? ` ${archiveMotion.archiveClass}` : ""}`}
                inert={archiveMotion.archiveInert}
                onAnimationEnd={(event) => { if (event.target === event.currentTarget) endArchiveMotion(); }}
              >
                <div className="sidebar-archive-bar">
                  <button
                    ref={archiveBackRef}
                    type="button"
                    className="sidebar-archive-back"
                    title={t("sidebar.backToSessions")}
                    aria-label={`${t("sidebar.backToSessions")}: ${t("sidebar.archivedCount", { count: archivedCount })}`}
                    onClick={() => setArchiveView(false)}
                  >
                    <ChevronIcon size={13} className="sidebar-icon-back" />
                    <span>{t("sidebar.archived")}</span>
                    {/* No "· 0": an empty archive is a state, not a count. */}
                    {archivedCount > 0 && <span className="sidebar-archive-count">· {archivedCount}</span>}
                  </button>
                  <button
                    type="button"
                    className={`sidebar-archive-menu-button${menu?.kind === "archive" ? " is-active" : ""}`}
                    title={t("sidebar.archiveActions")}
                    aria-label={t("sidebar.archiveActions")}
                    aria-haspopup="menu"
                    aria-expanded={menu?.kind === "archive"}
                    disabled={archiveGroups.length === 0}
                    onClick={(event) => openArchiveMenu(event.currentTarget)}
                  >
                    <MoreIcon size={13} />
                  </button>
                </div>
                <SessionTree
                  {...treeProps}
                  rows={archiveRows}
                  emptyLabel={t("sidebar.noArchived")}
                  reveal={archiveReveal}
                  onRevealHandled={handleArchiveRevealHandled}
                />
              </div>
            )}
          </div>
        </SessionSearch>
        {/* The way into the archive, pinned under the list instead of riding at
            its end: the list scrolls under it, and it is there before anything
            has been archived — with no archived session the section used to
            vanish, which read as a missing feature. It steps aside while the
            archive is open, whose own header carries the way back. */}
        {!archiveView && (
          <div className="sidebar-archive-footer">
            <button
              type="button"
              className="sidebar-archive-footer-button"
              onClick={() => openArchiveView()}
              title={t("sidebar.viewArchived", { count: archivedCount })}
              aria-label={t("sidebar.viewArchived", { count: archivedCount })}
            >
              <ArchiveIcon size={12} />
              <span className="sidebar-archive-footer-label">
                {archivedCount > 0
                  ? t("sidebar.archivedCount", { count: archivedCount })
                  : t("sidebar.archived")}
              </span>
              <ChevronIcon size={10} className="sidebar-archive-footer-chevron" />
            </button>
          </div>
        )}
      </div>

      {/* The header's New menu: its own anchor and items, so the rows' menus
          above keep their one state. */}
      <SidebarMenu
        open={newMenu !== null}
        anchor={newMenu?.anchor ?? null}
        sheet={isMobile}
        ariaLabel={t("sidebar.newMenuTitle")}
        title={t("sidebar.newMenuTitle")}
        items={newMenu ? newMenuItems(newMenu.opener) : undefined}
        cancelLabel={t("sidebar.cancel")}
        onClose={() => setNewMenu(null)}
        returnFocusTo={newMenu?.opener ?? null}
        width={280}
      />
      <SidebarMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        sheet={isMobile}
        ariaLabel={menuLabel}
        title={menuTitle}
        items={menuItems}
        cancelLabel={t("sidebar.cancel")}
        focusCancel={menuBody !== null}
        onClose={closeMenu}
        returnFocusTo={menu?.opener ?? null}
        focusOnOpen={menu?.focusOnOpen ?? true}
        width={menuWidth}
      >
        {menuBody}
      </SidebarMenu>
      <SidebarToast toast={toast} onDismiss={() => setToast(null)} dismissLabel={t("sidebar.dismiss")} />
    </div>
  );
}
