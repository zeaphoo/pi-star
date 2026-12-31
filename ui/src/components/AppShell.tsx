"use client";

import { Suspense, lazy, useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fireAbortHandler, hasAbortHandler, subscribeAbortHandler } from "@/hooks/useKeyboardShortcuts";
import { useShortcutCommand, useShortcuts, shortcutTitle } from "@/hooks/shortcuts-context";
import { ShortcutBadge } from "./ShortcutHint";
import { isDesktop } from "@/lib/desktop";
import { QuickOpen } from "./QuickOpen";
import { FindBar } from "./FindBar";
import { hasDraggedFiles } from "@/hooks/useDragDrop";
import { SessionSidebar, type SelectSessionOptions, type SessionSidebarControl } from "./SessionSidebar";
import { sessionRowTitle } from "./SessionTree";
import { SIDEBAR_SETTLE_MS, sidebarSearchQuery } from "@/lib/sidebar-open";
import { ChatWindow } from "./ChatWindow";
import { ModelOnboarding, useNoModelsAvailable } from "./ModelOnboarding";
import { NewSessionContextBar, type NewSessionContextControl } from "./NewSessionContextBar";
import type { ChatScrollPosition } from "@/lib/chat-scroll-position";
import { moveFileDraft } from "@/lib/file-edit-drafts";
import type { Tab } from "./TabBar";
import { MainViewTabs } from "./MainViewTabs";
import { SessionMenu } from "./SessionMenu";
import { TraceView } from "./TraceView";
import { CodeWorkspace } from "./CodeWorkspace";
import { GitWorkspace } from "./GitWorkspace";
import { TerminalWorkspace } from "./TerminalWorkspace";
import {
  emptyGitWorkspace,
  type GitWorkspaceState,
} from "@/lib/git-workspace";
import {
  emptyTerminalWorkspace,
  type TerminalWorkspaceState,
} from "@/lib/terminal-workspace";
import {
  emptyCodeWorkspace,
  forgetSessionView,
  loadMainView,
  loadMainViewOverride,
  loadSessionView,
  makeCodeWorkspaceKey,
  openCodeFileTab,
  rewriteCodeWorkspacePaths,
  saveSessionView,
  type CodeWorkspaceState,
  type MainView,
} from "@/lib/code-workspace";
import { agentTabSessionId, fileTabId, openFileTab, rewriteFileTabPaths, saveFileViewerState } from "./file-tab-state";
import { normalizeFilePathSlashes } from "@/lib/file-paths";
import { sessionDeepLink } from "@/lib/session-links";
import type { FileLineRange, FileLinkTarget } from "@/lib/file-links";
import type { CheckpointDiffSource } from "@/lib/git-types";
import { SettingsSectionIcon } from "./SettingsSectionIcon";
import { PreviewWorkspace } from "./PreviewWorkspace";
import {
  emptyPreviewWorkspace,
  makePreviewWorkspaceKey,
  openWebPreviewTab,
  type PreviewWorkspaceState,
} from "@/lib/preview-workspace";
import type { ProjectTrustFailure } from "./ProjectTrustDialog";
import type { AddImagesResult } from "@/lib/image-attachments";
import { supportsPreviewCapture } from "@/lib/preview-capture";
import {
  captureActivePreviewTarget,
  hasActivePreviewCaptureTarget,
  subscribePreviewCaptureTargets,
} from "@/lib/preview-capture-targets";
import { BRANCH_MENU_WIDTH, BranchNavigator, BranchTreeMenuContent, hasSessionBranches } from "./BranchNavigator";
import { BarMenu, BarMenuProvider, useBarMenuStore } from "./BarMenu";
import { anchoredSpec, sheetSpec } from "@/lib/bar-menu";
import { AgentSessionPanel, sessionTitle } from "./AgentSessionPanel";
import { ProjectContextBar } from "./ProjectContextBar";
import { DebugPanelBoundary } from "./DebugPanelBoundary";
import { ArtifactsIcon, EMPTY_ARTIFACT_PANE, SessionArtifactsPane, type ArtifactPaneState } from "./SessionArtifactsPane";
import { CacheIcon, ContextIcon } from "./SessionVitalIcons";
import { SubagentDialog } from "./SubagentDialog";
import { RightDock } from "./RightDock";
import { DockPanelIcon } from "./dock-icons";
import { useTheme } from "@/hooks/useTheme";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useSessionSwipe } from "@/hooks/useSessionSwipe";
import { useProjectWorkspaces } from "@/hooks/useProjectWorkspaces";
import { onModelsRefreshed, requestStaleModelRefresh } from "@/lib/model-refresh";
import { useProjectSettings } from "@/hooks/useProjectSettings";
import { projectColorOfSettings, projectNameOfSettings } from "@/lib/project-settings";
import { useCodeThemePreference } from "@/hooks/useCodeTheme";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { useFileIconStyle } from "@/hooks/useFileIconStyle";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile, useIsNarrowMobile, useViewportWidth } from "@/hooks/useIsMobile";
import { useViewportHeight } from "@/hooks/useViewportHeight";
import { installDesktopImeCursor } from "@/lib/desktop-ime";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useAudio } from "@/hooks/useAudio";
import { copyText } from "@/lib/clipboard";
import { warmHighlightWorker } from "@/lib/highlight-client";
import { sendAgentCommand } from "@/lib/agent-client";
import { getFileName } from "@/lib/file-paths";
import { projectContextOf } from "@/lib/project-context";
import { buildAtMentionText, buildFileLineMentionText } from "@/lib/file-fuzzy";
import {
  claimExtensionAttentionNotification,
  shouldShowBrowserNotification,
  showBrowserNotification,
} from "@/lib/browser-notifications";
import { notificationAllowed, type NotificationKind } from "@/lib/notification-preferences";
import { useNotificationPreferences } from "@/hooks/useNotificationPreferences";
import { startPageVisibilityTracking } from "@/lib/page-debug";
import type { DebugClientSession } from "@/lib/debug-types";
import { getInitialNavigation, linkedSessionId, withTabOpen } from "@/lib/initial-navigation";
import { clearTabOpen, clearTabOpenSession, getTabOpen, setTabOpenNewSession, setTabOpenSession } from "@/lib/tab-session";
import { mergeCatalogRow } from "./session-catalog-helpers";
import { getDraft, parkedNewSessionDraftKey, rekeyDraft } from "@/lib/draft-store";
import { sessionNotificationTitle } from "@/lib/session-fork-name";
import type { EntryLabels } from "@/lib/entry-labels";
import {
  contextForCwd,
  type NewSessionContext,
  type NewSessionMove,
  type NewSessionOptions,
  type NewSessionTarget,
  type ProjectChoice,
} from "@/lib/new-session-context";
import {
  clearLastOpen,
  getLastOpenSession,
  setLastOpenSession,
  workspaceKeyOf,
} from "@/lib/workspace-memory";
import {
  getSidebarMaxWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "@/lib/panel-layout";
import { actionLabelsWidth, TOOLBAR_ICON_SIZE, toolbarLayout } from "@/lib/toolbar-layout";
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_CHAT_WIDTH,
  DOCK_MIN_VIEWPORT,
  DOCK_MIN_WIDTH,
  emptyDockState,
  ensureDockLeafState,
  type DockContext,
  type DockState,
  type DockStateUpdater,
} from "@/lib/dock-state";
import type { BlockingExtensionUiRequest, SessionInfo, SessionTreeNode, SubagentSessionStatus } from "@/lib/types";
import type { McpErrorResponse, ProjectTrustStatus } from "@/lib/api-types";
import type { ChatInputHandle } from "./ChatInput";
import type { AgentEndInfo, NewSessionChoices } from "@/hooks/useAgentSession";
import type { SubagentChildSummary } from "@/lib/types";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { formatActiveDuration, formatCompactCount, formatCostShort } from "@/lib/session-stats-format";
import { cacheHitRate, contextUsageColor } from "@/lib/session-metrics";
import { useFamilyUsage } from "@/hooks/useFamilyUsage";
import type { SessionUsageSummary, UsageMetrics } from "@/lib/session-stats";
import type { FileViewerState } from "@/lib/file-viewer-state";
import { PRESET_READ_ONLY, type ToolEntry } from "@/lib/tool-presets";
import { getAgentsBadge, getSessionFamily, isActiveSubagentStatus, isHiddenRelation, isRunningSubagent } from "@/lib/session-family";
import { settingsSectionRequiresProject, type OpenSettingsOptions, type SettingsModelsView, type SettingsSection } from "@/lib/settings-navigation";
import { focusIfLost } from "@/lib/stacked-dialog";
import { loadSessionArtifacts, mergeSessionArtifacts, type SessionArtifact } from "@/lib/session-artifacts";
import type { MessageKey } from "@/lib/i18n/types";

// Lazy-load default-closed heavy panels so the first paint avoids parsing and
// shipping their bundles until one opens.
const SettingsPanel = lazy(() => import("./SettingsPanel").then((mod) => ({ default: mod.SettingsPanel })));
const ProjectTrustDialog = lazy(() => import("./ProjectTrustDialog").then((mod) => ({ default: mod.ProjectTrustDialog })));
const ProjectSettingsDialog = lazy(() => import("./ProjectSettingsDialog").then((mod) => ({ default: mod.ProjectSettingsDialog })));
const DebugPanel = lazy(() => import("./DebugPanel").then((mod) => ({ default: mod.DebugPanel })));

type SessionCopyField = "file" | "id" | "projectDir" | "gitBranch" | "gitWorktree";
// app/globals.css: 36px, 44px on a phone or touch screen.
const TOP_BAR_ICON_BUTTON_SIZE = "var(--top-bar-height)";
const AGENT_PANEL_WIDTH = 420;
const ARTIFACTS_OPEN_KEY = "pi-star:artifacts-open";
const ARTIFACT_PANES_KEY = "pi-star:artifacts-panes:v1";
const MAX_STORED_ARTIFACT_PANES = 30;
const ARTIFACTS_DEFAULT_WIDTH = 420;
const ARTIFACTS_MIN_WIDTH = 300;
const ARTIFACTS_MAX_WIDTH = 720;
// Below this much room for the chat, the artifacts pane overlays instead of splitting.
const ARTIFACTS_DOCK_MIN_WIDTH = 760;
const DOCK_OPEN_KEY = "pi-star:dock-open";
// pi's built-in tools that never change a file; any other tool may (#1144).
const READ_ONLY_TOOL_NAMES = new Set(PRESET_READ_ONLY);
const TOOL_END_REFRESH_MS = 1000;

/** File tabs parked per session, for the artifacts pane; viewer state is not persisted. */
function loadStoredArtifactPanes(): Record<string, ArtifactPaneState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ARTIFACT_PANES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const panes: Record<string, ArtifactPaneState> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as { tabs?: unknown; activeTabId?: unknown };
      const tabs = Array.isArray(entry.tabs) ? entry.tabs.flatMap((tab): Tab[] => {
        if (!tab || typeof tab !== "object" || Array.isArray(tab)) return [];
        const filePath = typeof (tab as { filePath?: unknown }).filePath === "string" ? (tab as { filePath: string }).filePath : "";
        const id = typeof (tab as { id?: unknown }).id === "string" ? (tab as { id: string }).id : "";
        // Sub-agent tabs are transient: their child sessions need not survive a reload.
        if (!filePath || !id || agentTabSessionId(id)) return [];
        const page = typeof (tab as { page?: unknown }).page === "number" ? (tab as { page: number }).page : undefined;
        const sourceSessionId = typeof (tab as { sourceSessionId?: unknown }).sourceSessionId === "string"
          ? (tab as { sourceSessionId: string }).sourceSessionId
          : null;
        return [{
          id,
          filePath,
          label: typeof (tab as { label?: unknown }).label === "string" ? (tab as { label: string }).label : getFileName(filePath),
          page,
          sourceSessionId,
        }];
      }) : [];
      if (tabs.length === 0) continue;
      const activeTabId = typeof entry.activeTabId === "string" && tabs.some((tab) => tab.id === entry.activeTabId)
        ? entry.activeTabId
        : null;
      panes[key] = { tabs, activeTabId };
    }
    return panes;
  } catch {
    return {};
  }
}

function saveStoredArtifactPanes(panes: Record<string, ArtifactPaneState>): void {
  if (typeof window === "undefined") return;
  try {
    const stored = Object.entries(panes)
      .filter(([key, pane]) => !key.startsWith("new:") && pane.tabs.length > 0)
      .slice(-MAX_STORED_ARTIFACT_PANES)
      .map(([key, pane]) => [key, {
        activeTabId: pane.activeTabId,
        tabs: pane.tabs
          .filter(({ id }) => !agentTabSessionId(id))
          .map(({ id, label, filePath, page, sourceSessionId }) => ({ id, label, filePath, page, sourceSessionId })),
      }] as const);
    window.localStorage.setItem(ARTIFACT_PANES_KEY, JSON.stringify(Object.fromEntries(stored)));
  } catch {
    // Storage is best-effort.
  }
}

export function AppShell() {
  const router = useRouter();
  const searchParams = useSearchParams();
  useEffect(() => {
    warmHighlightWorker();
  }, []);
  // The desktop shell leaves HTML5 drops to the page; a file dropped outside
  // the composer or file tree must not navigate the webview to that file.
  useEffect(() => {
    const guard = (event: DragEvent) => {
      if (hasDraggedFiles(event.dataTransfer)) event.preventDefault();
    };
    window.addEventListener("dragenter", guard);
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragenter", guard);
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
  const [initialNavigation, setInitialNavigation] = useState(() => getInitialNavigation(searchParams));
  // Keep the system-theme subscription mounted for the lifetime of the app.
  useTheme();
  // Restore fonts even when Settings and the chat composer have not been opened.
  useFontPreferences();
  // Apply the saved file-icon palette before the tree mounts.
  useFileIconStyle();
  // Keep the code palette (and its cross-tab sync) live for the whole app, not
  // only while Settings is open; index.html restores it before first paint.
  useCodeThemePreference();
  const { locale, t: translate } = useI18n();
  const shortcuts = useShortcuts();
  const isMobile = useIsMobile();
  const isNarrowMobile = useIsNarrowMobile();
  useViewportHeight();
  useEffect(() => installDesktopImeCursor(), []);

  // Audio ownership lives here (not in ChatWindow) so the completion tone can
  // also fire for tasks finishing in a non-active workspace whose ChatWindow
  // is not mounted. ChatWindow receives the audio callbacks as props.
  const { soundEnabled, onSoundToggle, playDoneSound, unlockAudio, holdAudio, soundEnabledRef } = useAudio();
  const notificationPreferences = useNotificationPreferences();
  const [quoteSelectionEnabled, setQuoteSelectionEnabled] = useState(false);
  useEffect(() => {
    try {
      setQuoteSelectionEnabled(localStorage.getItem("pi-quote-selection-enabled") === "true");
    } catch {
      // Browser storage is best-effort.
    }
  }, []);
  const handleQuoteSelectionChange = useCallback((enabled: boolean) => {
    setQuoteSelectionEnabled(enabled);
    try {
      localStorage.setItem("pi-quote-selection-enabled", String(enabled));
    } catch {
      // Keep the current page usable when storage is unavailable.
    }
  }, []);
  const notifiedAttentionRequestIdsRef = useRef(new Set<string>());
  // Sessions that finished while the tab was out of sight (#1484): the browser
  // Notification fires for the selected session, which the sidebar's unread
  // markers exclude ("already looking" — false while hidden). The favicon keeps
  // their badge until the tab is opened again; never persisted, never dotted.
  const [hiddenFinishedSessionIds, setHiddenFinishedSessionIds] = useState<Set<string>>(new Set());
  const handleBackgroundTaskDone = useCallback(() => {
    if (soundEnabledRef.current) playDoneSound();
  }, [playDoneSound, soundEnabledRef]);
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  // Latest selection readable from async callbacks whose captured state is
  // stale (e.g. a delete that completes after the user navigated away).
  const selectedSessionRef = useRef(selectedSession);
  selectedSessionRef.current = selectedSession;
  // The main view belongs to the session: each session remembers which view it
  // was left on, while the workspace state behind Code/Diff/Terminal/Preview
  // stays project-scoped. An explicit ?view= link overrides the first session
  // it resolves for, then is consumed.
  const [mainView, setMainView] = useState<MainView>(() => loadMainView());
  const [codeMounted, setCodeMounted] = useState(() => loadMainView() === "code");
  const [gitMounted, setGitMounted] = useState(() => loadMainView() === "git");
  const [terminalMounted, setTerminalMounted] = useState(() => loadMainView() === "terminal");
  const [previewMounted, setPreviewMounted] = useState(() => loadMainView() === "preview");
  const [traceMounted, setTraceMounted] = useState(() => loadMainView() === "trace");
  const initialViewOverrideRef = useRef<MainView | null | undefined>(undefined);
  if (initialViewOverrideRef.current === undefined) {
    initialViewOverrideRef.current = loadMainViewOverride();
  }
  const mainViewRef = useRef(mainView);
  mainViewRef.current = mainView;
  const mountMainView = useCallback((next: MainView) => {
    if (next === "trace") setTraceMounted(true);
    if (next === "code") setCodeMounted(true);
    if (next === "git") setGitMounted(true);
    if (next === "terminal") setTerminalMounted(true);
    if (next === "preview") setPreviewMounted(true);
  }, []);
  const activateMainView = useCallback((next: MainView, sessionId?: string | null) => {
    setMainView(next);
    mountMainView(next);
    const targetId = sessionId === undefined ? selectedSessionRef.current?.id : sessionId;
    if (targetId) saveSessionView(targetId, next);
  }, [mountMainView]);
  const applySessionMainView = useCallback((sessionId: string): MainView => {
    const override = initialViewOverrideRef.current;
    initialViewOverrideRef.current = null;
    const next = override ?? loadSessionView(sessionId);
    if (override) saveSessionView(sessionId, override);
    setMainView(next);
    mountMainView(next);
    return next;
  }, [mountMainView]);
  const resetToChatView = useCallback((sessionId?: string | null) => {
    initialViewOverrideRef.current = null;
    setMainView("chat");
    if (sessionId) saveSessionView(sessionId, "chat");
  }, []);
  const resetToChatViewForFreshComposer = useCallback(() => {
    // A ?view= deep link still waiting for its session keeps the linked view.
    if (initialViewOverrideRef.current !== null) return;
    resetToChatView();
  }, [resetToChatView]);
  const handleMainViewChange = useCallback((next: MainView) => {
    initialViewOverrideRef.current = null;
    activateMainView(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "code") url.searchParams.set("view", "code");
      else url.searchParams.delete("view");
      router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }
  }, [activateMainView, router]);
  const [sessionCatalog, setSessionCatalog] = useState<SessionInfo[]>([]);
  const sessionCatalogRef = useRef<SessionInfo[]>([]);
  const handleSessionsChange = useCallback((sessions: SessionInfo[]) => {
    sessionCatalogRef.current = sessions;
    setSessionCatalog(sessions);
    // The sidebar hydrates metadata after the selected session has already
    // mounted. Merge that update into the active session without changing the
    // ChatWindow key or restarting its history load.
    setSelectedSession((current) => {
      if (!current) return current;
      const refreshed = sessions.find((session) => session.id === current.id);
      return refreshed ? mergeCatalogRow(current, refreshed) : current;
    });
  }, []);
  const sessionsWithSelection = useMemo(() => {
    if (!selectedSession) return sessionCatalog;
    return [
      ...sessionCatalog.filter((session) => session.id !== selectedSession.id),
      selectedSession,
    ];
  }, [selectedSession, sessionCatalog]);
  const activeSessionFamily = useMemo(
    () => getSessionFamily(sessionsWithSelection, selectedSession?.id),
    [selectedSession?.id, sessionsWithSelection],
  );
  const hasSubagentSessions = Boolean(activeSessionFamily?.subagents.length);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(() => new Set());
  const handleRunningSessionIdsChange = useCallback((ids: Set<string>) => {
    setRunningSessionIds((previous) => {
      if (previous.size === ids.size && [...ids].every((id) => previous.has(id))) return previous;
      return ids;
    });
  }, []);
  // The direct/live state of each child in this family, so a transcript's tool
  // card can move from "Running" to "Completed" when the child does. Keyed by a
  // signature: the map keeps its identity while no status changes, so a catalog
  // poll does not re-render every message in the transcript.
  const subagentStatusKey = (activeSessionFamily?.subagents ?? [])
    .map((child) => {
      const relation = child.relation?.kind === "subagent" ? child.relation : null;
      return relation
        ? `${child.id}:${relation.status}:${runningSessionIds.has(child.id) ? "live" : ""}:${relation.profile}:${relation.description}:${child.created}`
        : "";
    })
    // Catalog order follows file mtime; sorting keeps a child's streamed writes
    // from changing the key and re-rendering the transcript every discovery tick.
    .sort()
    .join(",");
  const { subagentStatuses, subagentChildren } = useMemo(() => {
    const statuses: Record<string, SubagentSessionStatus> = {};
    const children: SubagentChildSummary[] = [];
    for (const child of activeSessionFamily?.subagents ?? []) {
      if (child.relation?.kind !== "subagent") continue;
      const status: SubagentSessionStatus = runningSessionIds.has(child.id) && !isActiveSubagentStatus(child.relation.status)
        ? "running"
        : child.relation.status;
      statuses[child.id] = status;
      children.push({
        id: child.id,
        description: child.relation.description,
        profile: child.relation.profile,
        status,
        created: child.created,
      });
    }
    return { subagentStatuses: statuses, subagentChildren: children };
    // Rebuilt only when a child's state changes; see subagentStatusKey.
  }, [subagentStatusKey]);
  const agentsBadge = activeSessionFamily ? getAgentsBadge(activeSessionFamily.subagents, runningSessionIds) : null;
  const agentsButtonLabel = agentsBadge?.running
    ? translate("agentSwitcher.titleRunning", { count: agentsBadge.count })
    : translate("agentSwitcher.title");
  // The temporary id distinguishes consecutive fresh composers in one cwd.
  const [newSessionCwd, setNewSessionCwd] = useState<string | null>(null);
  const [newSessionDraftId, setNewSessionDraftId] = useState("initial");
  const activeNewSessionDraftKeyRef = useRef<string | null>(null);
  // The bar above a fresh composer (NewSessionContextBar): the sidebar reports
  // what it shows and carries out its moves, which remount the composer. Its
  // model and reasoning picks, as it last reported them, go along with the
  // draft to the composer that replaces it, which takes them once.
  const sidebarControlRef = useRef<SessionSidebarControl | null>(null);
  const [sidebarNewSessionContext, setSidebarNewSessionContext] = useState<NewSessionContext | null>(null);
  // The bar's last move until the sidebar reports that cwd (a commit later),
  // so the bar of the new composer shows the target's project, and a worktree
  // it just created, from its first frame.
  const newSessionMoveRef = useRef<NewSessionMove | null>(null);
  const handleSidebarNewSessionContext = useCallback((context: NewSessionContext | null) => {
    if (context && context.cwd === newSessionMoveRef.current?.cwd) newSessionMoveRef.current = null;
    setSidebarNewSessionContext(context);
  }, []);
  const newSessionBarFocusRef = useRef<NewSessionContextControl | null>(null);
  // The composer's current model/thinking picks, carried along when a move
  // replaces its composer.
  const [newSessionChoices, setNewSessionChoices] = useState<NewSessionChoices | null>(null);
  const [carriedNewSessionChoices, setCarriedNewSessionChoices] = useState<NewSessionChoices | null>(null);
  const handleNewSessionChoicesChange = useCallback((choices: NewSessionChoices) => {
    setNewSessionChoices(choices);
    setCarriedNewSessionChoices(null);
  }, []);
  const [initialCwdStatus, setInitialCwdStatus] = useState<"idle" | "validating" | "ready" | "error">(
    () => initialNavigation.requestedCwd ? "validating" : "idle",
  );
  const [initialCwdError, setInitialCwdError] = useState<string | null>(null);
  const [initialCwdAttempt, setInitialCwdAttempt] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [sessionKey, setSessionKey] = useState(0);
  const sessionScrollPositionsRef = useRef(new Map<string, ChatScrollPosition>());
  const handleSessionScrollPositionChange = useCallback((sessionId: string, position: ChatScrollPosition) => {
    sessionScrollPositionsRef.current.set(sessionId, position);
  }, []);
  const [searchTarget, setSearchTarget] = useState<{ sessionId: string; entryId: string; blockIndex?: number } | null>(null);
  const handleSearchTargetHandled = useCallback((target: { sessionId: string; entryId: string }) => {
    setSearchTarget((current) => current === target ? null : current);
  }, []);
  const [explorerRefreshKey, setExplorerRefreshKey] = useState(0);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  // One-shot target for Settings › Models: onboarding opens the add view,
  // while every ordinary Models entry still opens the overview.
  const [settingsModelsView, setSettingsModelsView] = useState<SettingsModelsView | null>(null);
  // The plain Settings button opens Settings on General (a phone on its list of
  // sections); the section buttons and shortcuts open their own.
  const [settingsOpenAtHome, setSettingsOpenAtHome] = useState(false);
  const [modelsRefreshKey, setModelsRefreshKey] = useState(0);
  // Refresh stale provider lists opportunistically: once on launch, when the
  // window regains focus or the tab becomes visible, and when the network
  // comes back. A completed refresh that changed anything reloads every
  // mounted model consumer through modelsRefreshKey.
  useEffect(() => {
    const trigger = () => { void requestStaleModelRefresh(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") trigger();
    };
    const stopRefreshed = onModelsRefreshed(() => setModelsRefreshKey((key) => key + 1));
    trigger();
    window.addEventListener("focus", trigger);
    window.addEventListener("online", trigger);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopRefreshed();
      window.removeEventListener("focus", trigger);
      window.removeEventListener("online", trigger);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  const [projectTrust, setProjectTrust] = useState<ProjectTrustStatus | null>(null);
  const [projectTrustDialogOpen, setProjectTrustDialogOpen] = useState(false);
  const [projectSettingsTarget, setProjectSettingsTarget] = useState<{ key: string; root: string; name: string } | null>(null);
  const [projectTrustBusy, setProjectTrustBusy] = useState(false);
  const [projectTrustError, setProjectTrustError] = useState<ProjectTrustFailure | null>(null);
  // Trust is recorded immediately, but its resources reload only once the
  // folder has no running session: a live run keeps the services it started with.
  const [projectTrustReloadCwd, setProjectTrustReloadCwd] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => !initialNavigation.sidebarCollapsed);
  const desktopSidebarOpenRef = useRef(!initialNavigation.sidebarCollapsed);
  // True once a closing sidebar has finished its slide: CSS stops rendering the
  // panel's contents from then on (`sidebar-settled`), which takes the tree and
  // toolbar out of style, layout and paint while their state stays mounted.
  const [sidebarSettled, setSidebarSettled] = useState(false);
  // A closing sidebar keeps drawing until its slide is over, then CSS stops
  // rendering its contents. Cleared in a layout effect so the reopening commit
  // already paints the panel.
  useLayoutEffect(() => {
    if (sidebarOpen) setSidebarSettled(false);
  }, [sidebarOpen]);
  useEffect(() => {
    if (sidebarOpen) return;
    const timer = setTimeout(() => setSidebarSettled(true), SIDEBAR_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [sidebarOpen]);
  // The address carries this tab's choice (`?sidebar=collapsed`), which is what a
  // reload reads (`getInitialNavigation()`): one tab's toggle never reaches
  // another's, and nothing has to be restored after the first paint. Keyed on the
  // query too — a session pick rebuilds it and would otherwise drop the parameter —
  // and the desktop only: a phone's drawer closes on every pick, and that is not a
  // choice to write into its address.
  useEffect(() => {
    if (isMobile) return;
    const query = sidebarSearchQuery(searchParams.toString(), sidebarOpen);
    if (query === null) return;
    const pathname = typeof window !== "undefined" ? window.location.pathname : "/";
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [isMobile, router, searchParams, sidebarOpen]);
  // The right dock: a project-scoped workbench of independent views. Open and
  // expanded are the user's own preference; the layout and every leaf's state
  // are parked per project (see lib/dock-state.ts).
  const [dockOpen, setDockOpen] = useState(false);
  const [dockExpanded, setDockExpanded] = useState(false);
  const dockPrefsRestoredRef = useRef(false);
  const viewportWidth = useViewportWidth();
  // Whether there is room for the dock at all: it needs its own minimum and
  // must leave the chat one. Set after the sidebar's width is known (below).
  const [canDock, setCanDock] = useState(false);
  useEffect(() => {
    if (!dockOpen || !canDock) setDockExpanded(false);
  }, [canDock, dockOpen]);
  // Whether the dock was open is the user's preference, read after hydration so
  // the server's markup and the first client render agree.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(DOCK_OPEN_KEY) === "1") setDockOpen(true);
    } catch {
      // Storage is best-effort.
    }
    dockPrefsRestoredRef.current = true;
  }, []);
  useEffect(() => {
    if (!dockPrefsRestoredRef.current) return;
    try {
      window.localStorage.setItem(DOCK_OPEN_KEY, dockOpen ? "1" : "0");
    } catch {
      // Storage is best-effort.
    }
  }, [dockOpen]);
  // The session's own artifacts pane: remembered open state, and file tabs
  // parked per session (a switch never carries one session's files to another).
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const artifactsPrefsRestoredRef = useRef(false);
  const artifactsButtonRef = useRef<HTMLButtonElement>(null);
  const [artifactPanes, setArtifactPanes] = useState<Record<string, ArtifactPaneState>>({});
  // The sub-agent transcript modal; one at a time and never persisted.
  const [subagentDialog, setSubagentDialog] = useState<{ sessionId: string; label: string } | null>(null);
  // A transcript belongs to the session family that spawned it; switching to
  // another root closes it. Opening a subagent from its parent's session selects
  // that parent and opens the dialog together, so the family check keeps it.
  useEffect(() => {
    setSubagentDialog((current) => {
      if (!current || !selectedSession) return current;
      const family = getSessionFamily(sessionsWithSelection, selectedSession.id);
      return family?.subagents.some((child) => child.id === current.sessionId) ? current : null;
    });
  }, [selectedSession?.id]);
  const [liveArtifacts, setLiveArtifacts] = useState<SessionArtifact[]>([]);
  const [historyArtifacts, setHistoryArtifacts] = useState<SessionArtifact[]>([]);
  const [artifactsScanning, setArtifactsScanning] = useState(false);
  const artifactScanCacheRef = useRef(new Map<string, SessionArtifact[]>());
  const [mobileToolbarMoreOpen, setMobileToolbarMoreOpen] = useState(false);
  const moreControlsLabel = mobileToolbarMoreOpen ? translate("chat.close") : translate("chat.moreControls");
  const [mobileSidebarReady, setMobileSidebarReady] = useState(false);
  const sidebarWidthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const dockWidthRef = useRef(DOCK_DEFAULT_WIDTH);
  const artifactsWidthRef = useRef(ARTIFACTS_DEFAULT_WIDTH);
  const getResponsiveSidebarMaxWidth = useCallback(
    () => typeof window === "undefined"
      ? SIDEBAR_MAX_WIDTH
      : getSidebarMaxWidth({
        viewportWidth: window.innerWidth,
        panelOpen: dockOpen,
        panelWidth: dockWidthRef.current,
      }),
    [dockOpen],
  );
  const sidebarResizer = useResizablePanel({
    ariaLabel: translate("layout.resizeSidebar"),
    cssVariable: "--sidebar-width",
    defaultWidth: SIDEBAR_DEFAULT_WIDTH,
    getMaxWidth: getResponsiveSidebarMaxWidth,
    growthDirection: "right",
    maxWidth: SIDEBAR_MAX_WIDTH,
    minWidth: SIDEBAR_MIN_WIDTH,
    storageKey: "pi-sidebar-width",
    widthRef: sidebarWidthRef,
  });
  useEffect(() => {
    const room = viewportWidth - (sidebarOpen ? sidebarResizer.width : 0);
    setCanDock(!isMobile && viewportWidth >= DOCK_MIN_VIEWPORT && room >= DOCK_MIN_WIDTH + DOCK_MIN_CHAT_WIDTH);
  }, [isMobile, sidebarOpen, sidebarResizer.width, viewportWidth]);
  const dockResizer = useResizablePanel({
    ariaLabel: translate("dock.resize"),
    cssVariable: "--dock-width",
    defaultWidth: DOCK_DEFAULT_WIDTH,
    // The chat keeps a workable column: the dock takes what is left of it.
    getMaxWidth: () => Math.min(
      DOCK_MAX_WIDTH,
      Math.max(DOCK_MIN_WIDTH, window.innerWidth - (sidebarOpen ? sidebarWidthRef.current : 0) - DOCK_MIN_CHAT_WIDTH),
    ),
    growthDirection: "left",
    maxWidth: DOCK_MAX_WIDTH,
    minWidth: DOCK_MIN_WIDTH,
    storageKey: "pi-star:dock-width",
    widthRef: dockWidthRef,
  });
  const artifactsResizer = useResizablePanel({
    ariaLabel: translate("artifacts.resize"),
    cssVariable: "--artifacts-width",
    defaultWidth: ARTIFACTS_DEFAULT_WIDTH,
    getMaxWidth: () => {
      const reserved = (sidebarOpen ? sidebarWidthRef.current : 0)
        + (dockOpen && canDock ? dockWidthRef.current : 0)
        + 360;
      return Math.min(ARTIFACTS_MAX_WIDTH, Math.max(ARTIFACTS_MIN_WIDTH, window.innerWidth - reserved));
    },
    growthDirection: "left",
    maxWidth: ARTIFACTS_MAX_WIDTH,
    minWidth: ARTIFACTS_MIN_WIDTH,
    storageKey: "pi-star:artifacts-width",
    widthRef: artifactsWidthRef,
  });
  const reclampSidebarWidth = sidebarResizer.reclampWidth;

  // Centre the view switch in whatever the groups leave. The action labels
  // collapse first; only when their icons still leave too little room does the
  // switch drop its own labels (`toolbarLayout`).
  const placeTabSlot = useCallback(() => {
    if (isMobile) return;
    const bar = topBarRef.current;
    if (!bar) return;
    const width = bar.clientWidth;
    const leftInset = topBarLeftRef.current?.offsetWidth ?? 0;
    const rightInset = topBarRightRef.current?.offsetWidth ?? 0;
    // Measure the tabs themselves, not the absolutely positioned slot: an
    // overflowing slot's shrink-to-fit width depends on `left`, which would
    // make the centring feedback into its own input.
    const slotWidth = tabSlotRef.current?.querySelector<HTMLElement>(".main-view-tabs")?.scrollWidth
      ?? tabSlotRef.current?.offsetWidth
      ?? 0;
    // What the labels cost in the left group right now: each labelled button
    // beyond the square it collapses to. `0` once they are collapsed; the last
    // visible width (kept in a ref) still tells the decision below how much
    // room collapsing them would buy.
    const compactButtonWidth =
      parseFloat(getComputedStyle(bar).getPropertyValue("--top-bar-height")) || 36;
    const labelledButtons = Array.from(
      topBarLeftRef.current?.querySelectorAll<HTMLElement>(".main-toolbar-action") ?? [],
      (button) => button.querySelector("[data-main-toolbar-label]") ? button.offsetWidth : 0,
    );
    const visibleLabelWidth = actionLabelsWidth(labelledButtons, compactButtonWidth);
    if (visibleLabelWidth > 0) toolbarLabelWidthRef.current = visibleLabelWidth;
    const { compact, tight } = toolbarLayout({
      width,
      leftInset,
      rightInset,
      visibleLabelWidth,
      labelWidth: toolbarLabelWidthRef.current,
    });
    // Centred like upstream, but never under either group's buttons.
    const maxLeft = Math.max(leftInset, width - rightInset - slotWidth);
    const left = Math.min(Math.max((width - slotWidth) / 2, leftInset), maxLeft);
    setTabSlot((current) => (
      Math.abs(current.left - left) < 0.5 && current.compact === compact && current.tight === tight
        ? current
        : { left, compact, tight }
    ));
  }, [isMobile]);

  useEffect(() => {
    if (isMobile) return;
    placeTabSlot();
    const bar = topBarRef.current;
    if (!bar) return;
    const observer = new ResizeObserver(placeTabSlot);
    observer.observe(bar);
    if (topBarLeftRef.current) observer.observe(topBarLeftRef.current);
    if (topBarRightRef.current) observer.observe(topBarRightRef.current);
    return () => observer.disconnect();
  }, [isMobile, placeTabSlot]);

  // The pane remembers whether it was open; the read runs after hydration so
  // the server's markup and the first client render agree.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(ARTIFACTS_OPEN_KEY) === "1") setArtifactsOpen(true);
    } catch {
      // Storage is best-effort.
    }
    artifactsPrefsRestoredRef.current = true;
  }, []);
  useEffect(() => {
    if (!artifactsPrefsRestoredRef.current) return;
    try {
      window.localStorage.setItem(ARTIFACTS_OPEN_KEY, artifactsOpen ? "1" : "0");
    } catch {
      // Storage is best-effort.
    }
  }, [artifactsOpen]);

  // File tabs follow their session across reloads too (paths and the active
  // one; a viewer's scroll state is not worth the storage).
  const artifactPanesRestoredRef = useRef(false);
  useEffect(() => {
    const stored = loadStoredArtifactPanes();
    if (Object.keys(stored).length > 0) setArtifactPanes(stored);
    artifactPanesRestoredRef.current = true;
  }, []);
  useEffect(() => {
    if (!artifactPanesRestoredRef.current) return;
    // A viewer reports scroll state as it goes: write after it settles, not
    // on every report.
    const timer = setTimeout(() => saveStoredArtifactPanes(artifactPanes), 400);
    return () => clearTimeout(timer);
  }, [artifactPanes]);
  const reclampArtifactsWidth = artifactsResizer.reclampWidth;
  useEffect(() => {
    if (artifactsOpen) reclampArtifactsWidth();
  }, [artifactsOpen, dockOpen, sidebarOpen, reclampArtifactsWidth]);
  // On mobile the sidebar is an overlay drawer; hide it by default so the chat
  // is visible on load. Runs once the breakpoint resolves after hydration.
  // Mobile drawer actions must not change the remembered desktop preference.
  useEffect(() => {
    setSidebarOpen(isMobile ? false : desktopSidebarOpenRef.current);
  }, [isMobile]);
  useEffect(() => {
    setMobileSidebarReady(true);
  }, []);
  // The dock's width is saved; the sidebar has to give way when it opens.
  const reclampDockWidth = dockResizer.reclampWidth;
  useEffect(() => {
    if (!dockOpen) return;
    reclampSidebarWidth();
    reclampDockWidth();
  }, [dockOpen, reclampDockWidth, reclampSidebarWidth]);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const [pendingQuotePrompt, setPendingQuotePrompt] = useState<{ sessionId: string; text: string } | null>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  // The two toolbar groups the centred view switch must stay between: it is
  // absolutely positioned, so on a narrow chat (an open dock) it would else
  // draw over their buttons.
  const topBarLeftRef = useRef<HTMLDivElement>(null);
  const topBarRightRef = useRef<HTMLDivElement>(null);
  const tabSlotRef = useRef<HTMLDivElement>(null);
  // The action labels' width, remembered while they are collapsed so the layout
  // decision stays the same on both sides of the collapse.
  const toolbarLabelWidthRef = useRef(0);
  const [tabSlot, setTabSlot] = useState({ left: 0, compact: false, tight: false });
  // Compact tabs have a different width, and collapsed action labels a
  // different inset; recentre once either is laid out. Depending only on these
  // flags keeps this from reacting to the `left` it sets.
  useLayoutEffect(() => {
    if (!isMobile) placeTabSlot();
  }, [isMobile, tabSlot.compact, tabSlot.tight, placeTabSlot]);

  const mobileToolbarRef = useRef<HTMLDivElement>(null);
  // Branch navigator state — populated by ChatWindow via onBranchDataChange
  const [branchTree, setBranchTree] = useState<SessionTreeNode[]>([]);
  const [branchActiveLeafId, setBranchActiveLeafId] = useState<string | null>(null);
  const [branchLabels, setBranchLabels] = useState<EntryLabels | undefined>(undefined);
  const [branchSwitchLocked, setBranchSwitchLocked] = useState(false);
  const branchLeafChangeFnRef = useRef<((leafId: string | null) => void) | null>(null);
  const sessionHasBranches = hasSessionBranches(branchTree);

  const handleBranchDataChange = useCallback((tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean, labels: EntryLabels | undefined) => {
    setBranchTree(tree);
    setBranchActiveLeafId(activeLeafId);
    setBranchLabels(labels);
    setBranchSwitchLocked(locked);
    branchLeafChangeFnRef.current = onLeafChange;
  }, []);

  const handleBranchLeafChange = useCallback((leafId: string | null) => {
    branchLeafChangeFnRef.current?.(leafId);
  }, []);

  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [systemTools, setSystemTools] = useState<ToolEntry[] | null>(null);
  const [systemInfoLoading, setSystemInfoLoading] = useState(false);
  const systemInfoLoaderRef = useRef<(() => Promise<void>) | null>(null);
  const systemInfoLoadIdRef = useRef(0);
  const handleSystemPromptChange = useCallback((prompt: string | null) => {
    setSystemPrompt(prompt);
    setSystemInfoLoading(false);
  }, []);

  const handleSystemToolsChange = useCallback((tools: ToolEntry[] | null) => {
    setSystemTools(tools);
  }, []);

  const handleSystemInfoLoaderChange = useCallback((loader: (() => Promise<void>) | null) => {
    systemInfoLoadIdRef.current += 1;
    systemInfoLoaderRef.current = loader;
    setSystemInfoLoading(false);
  }, []);

  // Settings › Session context reads on demand: the chat owns the request (it
  // may have to start the session first), this only asks it to run.
  const loadSystemInfo = useCallback(() => {
    const load = systemInfoLoaderRef.current;
    if (!load || systemInfoLoading) return;
    const loadId = ++systemInfoLoadIdRef.current;
    setSystemInfoLoading(true);
    void load()
      .catch((error) => { console.error("Failed to load system information:", error); })
      .finally(() => {
        if (systemInfoLoadIdRef.current === loadId) setSystemInfoLoading(false);
      });
  }, [systemInfoLoading]);

  // The debug panel's reader of the chat's own state: kept in a ref, so registering renders
  // nothing, and read only by the open panel (DebugPanel), never on AppShell's renders.
  const debugSnapshotReaderRef = useRef<(() => DebugClientSession) | null>(null);
  const handleDebugSnapshotReaderChange = useCallback((reader: (() => DebugClientSession) | null) => {
    debugSnapshotReaderRef.current = reader;
  }, []);
  // The panel reports the page's visibility history from the first mount on, opened or not.
  useEffect(() => {
    startPageVisibilityTracking();
  }, []);

  // Session stats (tokens + cost) — populated by ChatWindow, displayed in top bar
  const [sessionStats, setSessionStats] = useState<SessionStatsInfo | null>(null);
  const handleSessionStatsChange = useCallback((stats: SessionStatsInfo | null) => {
    setSessionStats(stats);
  }, []);
  const [copiedSessionField, setCopiedSessionField] = useState<SessionCopyField | null>(null);
  const sessionCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopySessionField = useCallback((field: SessionCopyField, value: string) => {
    void copyText(value).then(() => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
      setCopiedSessionField(field);
      sessionCopyTimerRef.current = setTimeout(() => setCopiedSessionField(null), 1400);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sessionCopyTimerRef.current) clearTimeout(sessionCopyTimerRef.current);
    };
  }, []);

  // Context usage — populated by ChatWindow, displayed in top bar
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  const handleContextUsageChange = useCallback((usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => {
    setContextUsage(usage);
  }, []);

  // Shared family usage: the root session plus every sub-agent descendant.
  // Top bar, session info, composer vitals and the Agents panel all read it.
  const fallbackRootSummary = useMemo<SessionUsageSummary | null>(() => sessionStats ? {
    tokens: sessionStats.tokens,
    cost: sessionStats.cost ?? 0,
    toolCalls: sessionStats.toolCalls,
    totalActiveMs: sessionStats.totalActiveMs ?? 0,
  } : null, [sessionStats]);
  const familyRootId = activeSessionFamily?.root.id ?? selectedSession?.id ?? null;
  const familySubagentIds = useMemo(
    () => activeSessionFamily?.subagents.map((session) => session.id) ?? [],
    [activeSessionFamily],
  );
  // Family stats re-read only when the root transcript gains a message/tool
  // result (or a child starts/stops), never on a timer or active-time tick.
  const familyStatsRefreshKey = sessionStats
    ? [
      sessionStats.totalMessages,
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolResults,
      sessionStats.toolCalls,
      sessionStats.tokens.total,
      sessionStats.cost ?? 0,
    ].join("|")
    : "";
  const { bySession: familyBySession, family: familyUsage } = useFamilyUsage(
    familyRootId,
    familySubagentIds,
    runningSessionIds,
    fallbackRootSummary,
    familyStatsRefreshKey,
  );

  // The bar's menus, in one stack (components/BarMenu.tsx): pressing a bar button
  // replaces whatever panel was open, and Esc, a press outside or the button
  // again closes it. Two panels can never be on screen together.
  const barMenu = useBarMenuStore();
  const { close: closeBarMenu, closeIf: closeBarMenuIf } = barMenu;

  // A panel whose subject disappeared (the last branch taken, the last sub-agent
  // deleted) closes itself.
  useEffect(() => {
    if (!sessionHasBranches) closeBarMenuIf("branches");
  }, [sessionHasBranches, closeBarMenuIf]);

  useEffect(() => {
    if (!hasSubagentSessions) closeBarMenuIf("agents");
  }, [hasSubagentSessions, closeBarMenuIf]);

  useEffect(() => {
    if (!dockExpanded) return;
    closeBarMenu();
  }, [closeBarMenu, dockExpanded]);

  /** A bar button's press: open its menu, or close it when it is the one showing. */
  const toggleTopPanel = useCallback((
    spec: Parameters<typeof barMenu.toggle>[0],
    keepMobileToolbarOpen = false,
  ) => {
    if (isMobile) setSidebarOpen(false);
    barMenu.toggle(spec);
    if (isMobile && isNarrowMobile && keepMobileToolbarOpen) setMobileToolbarMoreOpen(true);
  }, [barMenu, isMobile, isNarrowMobile]);

  // The Debug button on screen (one of its three places at a time); Escape gives focus back to it.
  const debugButtonRef = useRef<HTMLButtonElement | null>(null);

  // The debug panel's own close: the stack closes it, and the button that opened
  // it takes the focus back unless the reader moved it meanwhile.
  const closeDebugPanel = useCallback((restoreFocus: boolean) => {
    barMenu.closeIf("debug");
    if (restoreFocus) requestAnimationFrame(() => focusIfLost(document, debugButtonRef.current));
  }, [barMenu]);

  const openSessionStatsPanel = useCallback(() => {
    if (isMobile) setSidebarOpen(false);
    setMobileToolbarMoreOpen(false);
    barMenu.open(sheetSpec("stats"));
  }, [barMenu, isMobile]);

  // The composer opens Settings too: a bare /mcp opens Settings › MCP (useAgentSession).
  const openSettingsSection = useCallback((section: SettingsSection, options?: OpenSettingsOptions) => {
    setSettingsOpenAtHome(false);
    setSettingsModelsView(section === "models" ? options?.modelsView ?? null : null);
    setSettingsSection(section);
  }, []);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) {
      closeBarMenu();
      setMobileToolbarMoreOpen(false);
    }
    setSidebarOpen((open) => {
      const next = !open;
      if (!isMobile) desktopSidebarOpenRef.current = next;
      return next;
    });
  }, [isMobile]);

  const handleMobileToolbarMoreToggle = useCallback(() => {
    setSidebarOpen(false);
    closeBarMenu();
    setMobileToolbarMoreOpen((open) => !open);
  }, [closeBarMenu]);

  const handleDockToggle = useCallback(() => {
    closeBarMenu();
    setMobileToolbarMoreOpen(false);
    setDockOpen((open) => !open);
  }, [closeBarMenu]);

  const handleDockExpandToggle = useCallback(() => {
    closeBarMenu();
    setDockExpanded((expanded) => !expanded);
  }, [closeBarMenu]);

  useEffect(() => {
    if (!mobileToolbarMoreOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const toolbar = mobileToolbarRef.current;
      if (toolbar && event.composedPath().includes(toolbar)) return;
      setMobileToolbarMoreOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMobileToolbarMoreOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [mobileToolbarMoreOpen]);

  useEffect(() => {
    setMobileToolbarMoreOpen(false);
  }, [isMobile, isNarrowMobile, selectedSession?.id, newSessionDraftId]);


  // Same path format as the chat input's @ autocomplete.
  const handleAtMention = useCallback((relativePath: string, isDir: boolean) => {
    chatInputRef.current?.insertText(buildAtMentionText(relativePath, isDir));
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const attachImagesToChat = useCallback((files: File[]): AddImagesResult => {
    const input = chatInputRef.current;
    if (!input) return { accepted: 0, reason: "unavailable" };
    const result = input.addImages(files);
    if (result.accepted > 0 && mainViewRef.current !== "chat") {
      activateMainView("chat");
      const focusInput = () => chatInputRef.current?.focus();
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(focusInput);
      else setTimeout(focusInput, 0);
    }
    return result;
  }, [activateMainView]);


  const handleFileLineMention = useCallback((relativePath: string, startLine: number, endLine: number) => {
    chatInputRef.current?.insertText(buildFileLineMentionText(relativePath, startLine, endLine));
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const initialSessionId = initialNavigation.sessionId;
  const initialLinkedSessionId = linkedSessionId(initialNavigation);
  const [activeCwd, setActiveCwd] = useState<string | null>(null);
  const [activeProjectKey, setActiveProjectKey] = useState<string | null>(null);
  const activeProjectKeyRef = useRef<string | null>(null);
  activeProjectKeyRef.current = activeProjectKey;
  // Per-project workspace state: the main view's Code/Git/Terminal/Preview
  // state and the right dock, served by /api/workspace-state with localStorage
  // as the first-paint cache.
  const codeRoot = activeCwd ?? selectedSession?.cwd ?? newSessionCwd ?? null;
  const codeProjectIdentity = activeProjectKey ?? selectedSession?.projectKey ?? codeRoot;
  const codeWorkspaceKey = codeRoot
    ? makeCodeWorkspaceKey(codeProjectIdentity, codeRoot)
    : null;
  const gitProjectRoot = activeProjectKey ?? selectedSession?.projectRoot ?? codeRoot;
  const {
    projects: projectSettings,
    patch: patchProjectSettings,
  } = useProjectSettings();
  const {
    terminalWorkspaces,
    codeWorkspaces,
    gitWorkspaces,
    previewWorkspaces,
    dockStates,
    recentTasks,
    setTerminalWorkspace,
    setCodeWorkspace,
    setGitWorkspace,
    setPreviewWorkspace,
    updateDockState: updateProjectDockState,
    rememberTask,
  } = useProjectWorkspaces(gitProjectRoot);
  // True once the initial ?session= URL param has been resolved (or confirmed absent)
  const [initialSessionRestored, setInitialSessionRestored] = useState<boolean>(() => !initialSessionId);
  // sessionStorage is empty during SSR. Applying the tab's remembered session
  // in the useState initializer made the first client tree differ from the
  // server HTML (sidebar "select project" vs ""). Restore after mount instead.
  useLayoutEffect(() => {
    const next = withTabOpen(initialNavigation, getTabOpen());
    if (next === initialNavigation) return;
    setInitialNavigation(next);
    if (next.sessionId) setInitialSessionRestored(false);
  }, [initialNavigation]);
  // Suppresses sessionKey bump in handleCwdChange during the initial URL restore
  const suppressCwdBumpRef = useRef(false);
  // Set when the session the URL linked to is gone: the project the sidebar
  // adopts next keeps a fresh composer instead of restoring its last session.
  const skipWorkspaceRestoreRef = useRef(false);
  // Guards the async workspace restore so a slow response from an earlier
  // switch cannot resurrect a session into a project the user already left.
  const workspaceRestoreTokenRef = useRef(0);

  const invalidateWorkspaceRestore = useCallback(() => {
    workspaceRestoreTokenRef.current += 1;
  }, []);

  // Persist every active-session transition, including new and forked sessions
  // that bypass the sidebar selection handler. Transient sessions do not yet
  // carry projectKey, so use the active project identity until hydration.
  // The workspace memory is shared by every tab; the tab memory keeps this
  // tab's own session so a reload does not follow another tab's last pick.
  // New session is a selection too: remember the composer cwd so reload stays
  // on that UI instead of resurrecting the previous chat.
  useEffect(() => {
    if (selectedSession) {
      const projectKey = selectedSession.projectKey
        ?? activeProjectKeyRef.current
        ?? workspaceKeyOf(selectedSession);
      setLastOpenSession(projectKey, selectedSession.id);
      setTabOpenSession(selectedSession.id);
      return;
    }
    if (newSessionCwd) setTabOpenNewSession(newSessionCwd);
  }, [newSessionCwd, selectedSession]);

  useEffect(() => {
    const requestedCwd = initialNavigation.requestedCwd;
    if (!requestedCwd) return;

    const controller = new AbortController();
    setInitialCwdStatus("validating");
    setInitialCwdError(null);

    void fetch("/api/cwd/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: requestedCwd }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json().catch(() => ({})) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        // The sidebar will notify us when it adopts this cwd. Avoid remounting
        // the just-created empty chat during that initial synchronization.
        suppressCwdBumpRef.current = true;
        const draftId = `initial:${requestedCwd}`;
        setNewSessionDraftId(draftId);
        activeNewSessionDraftKeyRef.current = `new:${draftId}:${data.cwd}`;
        setNewSessionCwd(data.cwd);
        setInitialCwdStatus("ready");
        if (!new URLSearchParams(window.location.search).get("cwd")) {
          router.replace(`?cwd=${encodeURIComponent(data.cwd)}`, { scroll: false });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        // A remembered new-session cwd can go stale between launches (moved or
        // deleted project). It must not trap startup on the error page: forget
        // it and fall back to the normal workspace selection. An explicit
        // ?cwd= deep link still gets the retryable error UI below.
        if (initialNavigation.requestedCwdFromTab) {
          clearTabOpen();
          setInitialCwdError(null);
          setInitialCwdStatus("idle");
          setInitialNavigation((navigation) => ({
            ...navigation,
            requestedCwd: null,
            requestedCwdFromTab: false,
          }));
          return;
        }
        setInitialCwdError(error instanceof Error ? error.message : String(error));
        setInitialCwdStatus("error");
      });

    return () => controller.abort();
  }, [initialCwdAttempt, initialNavigation, router]);

  const dismissInitialWorkspace = useCallback(() => {
    clearTabOpen();
    setInitialCwdError(null);
    setInitialCwdStatus("idle");
    setInitialNavigation((navigation) => ({
      ...navigation,
      requestedCwd: null,
      requestedCwdFromTab: false,
    }));
    const url = new URL(window.location.href);
    url.searchParams.delete("cwd");
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [router]);

  const retryInitialWorkspace = useCallback(() => {
    setInitialCwdStatus("validating");
    setInitialCwdAttempt((attempt) => attempt + 1);
  }, []);

  // A sub-agent's transcript opens in its own modal, not in the artifacts pane:
  // that pane stays about the files the session wrote.
  const openSubagentDialog = useCallback((sessionId: string, label: string) => {
    setSubagentDialog({ sessionId, label });
    closeBarMenu();
    if (isMobile) setSidebarOpen(false);
  }, [closeBarMenu, isMobile]);

  // Restore the workspace's last open session after switching to it. Called
  // from handleCwdChange once the outgoing context has been reset. The session
  // is looked up against the live list so a deleted or drifted session falls
  // back to the default welcome page instead of erroring.
  const restoreWorkspaceContext = useCallback((projectKey: string, cwd: string) => {
    const token = ++workspaceRestoreTokenRef.current;
    const lastOpenSessionId = getLastOpenSession(projectKey);
    if (!lastOpenSessionId) return;
    const adopt = (d: { sessions: SessionInfo[] } | null) => {
      if (token !== workspaceRestoreTokenRef.current) return; // stale switch
      const s = d?.sessions.find((x) => x.id === lastOpenSessionId);
      if (!s) {
        // The list loaded but the remembered session is gone — forget it.
        // When the list itself failed (d === null) keep the memory so a
        // later switch retries the restore.
        if (d) clearLastOpen(projectKey);
        return;
      }
      if (workspaceKeyOf(s) !== projectKey) {
        // Defensive: the remembered session drifted out of this workspace.
        clearLastOpen(projectKey);
        return;
      }
      // Keep the temporary composer's draft in its cwd, even when the
      // remembered session belongs to another worktree of this project.
      const activeDraftKey = activeNewSessionDraftKeyRef.current;
      if (activeDraftKey) {
        rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(cwd));
      }
      activeNewSessionDraftKeyRef.current = null;
      // Selecting the session must remount the chat with the session
      // present: useAgentSession loads content in a mount-only effect, so
      // the null-session welcome mount from the switch would never load
      // the restored session's messages.
      const nextView = applySessionMainView(s.id);
      setSelectedSession(s);
      setSessionKey((k) => k + 1);
      if (new URLSearchParams(window.location.search).get("session") !== s.id) {
        const viewParam = nextView === "code" ? "&view=code" : "";
        router.replace(`?session=${encodeURIComponent(s.id)}${viewParam}`, { scroll: false });
      }
    };
    // Fast path: the sidebar already delivered the catalogue — restore
    // without waiting on a fresh /api/sessions round trip.
    if (sessionCatalog.length > 0) {
      adopt({ sessions: sessionCatalog });
      return;
    }
    void fetch("/api/sessions?summary=1")
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then(adopt)
      .catch(() => {
        // Network hiccup: keep the remembered session for a later retry.
      });
  }, [applySessionMainView, router, sessionCatalog]);

  const handleCwdChange = useCallback((
    cwd: string | null,
    projectRoot?: string | null,
    projectKey?: string | null,
  ) => {
    invalidateWorkspaceRestore();
    const currentFreshCwd = newSessionCwd ?? activeCwd;
    setActiveCwd(cwd);
    // Skip if cwd is null (initial mount).
    if (!cwd) return;
    const skipWorkspaceRestore = skipWorkspaceRestoreRef.current;
    skipWorkspaceRestoreRef.current = false;
    // Keep the project identity in sync during the initial URL restore without
    // remounting the just-created or restored chat.
    if (suppressCwdBumpRef.current) {
      suppressCwdBumpRef.current = false;
      return;
    }
    const newProject = projectKey ?? projectRoot ?? cwd;
    const currentProject = activeProjectKeyRef.current
      ?? (selectedSession ? workspaceKeyOf(selectedSession) : null);
    // The sidebar's report of the cwd for the session that was just selected
    // must not look like a project switch (whose fallback identity may not be
    // hydrated yet) and close that session into a fresh composer.
    if (selectedSession && (selectedSession.cwd === cwd || workspaceKeyOf(selectedSession) === newProject)) {
      return;
    }
    activeProjectKeyRef.current = newProject;
    setActiveProjectKey(newProject);
    // The server may hydrate a normalized key after a custom cwd is already
    // active. Updating identity for the exact same cwd is not a user switch.
    if (currentFreshCwd === cwd && currentProject !== newProject) return;
    // Existing sessions stay open when the worktree selector moves within the
    // same project. A fresh composer must remount when its effective cwd moves,
    // otherwise its already-created runtime would keep sending to the old cwd.
    if (
      currentProject === newProject
      && (selectedSession !== null || currentFreshCwd === cwd)
    ) {
      return;
    }
    // Close any session that belongs to a different project — it no longer
    // matches the selected project directory.
    const previousDraftKey = activeNewSessionDraftKeyRef.current;
    if (previousDraftKey && currentFreshCwd) {
      rekeyDraft(previousDraftKey, parkedNewSessionDraftKey(currentFreshCwd));
    }
    const draftId = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const draftKey = `new:${draftId}:${cwd}`;
    rekeyDraft(parkedNewSessionDraftKey(cwd), draftKey);
    setNewSessionDraftId(draftId);
    activeNewSessionDraftKeyRef.current = draftKey;
    setSelectedSession(null);
    resetToChatViewForFreshComposer();
    setNewSessionCwd((prev) => {
      if (prev && prev !== cwd) return null;
      return prev;
    });
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    setSystemPrompt(null);
    setSystemTools(null);
    setSystemInfoLoading(false);
    // The debug panel stays open across the switch: it follows whichever session is shown.
    barMenu.closeExcept("debug");
    if (currentProject !== newProject) {
      // Restore the workspace we switched to: its last open session, or keep
      // the default welcome page when none is remembered.
      if (!skipWorkspaceRestore) restoreWorkspaceContext(newProject, cwd);
    }
    router.replace(typeof window !== "undefined" ? window.location.pathname : "/", { scroll: false });
  }, [activeCwd, invalidateWorkspaceRestore, newSessionCwd, resetToChatViewForFreshComposer, router, selectedSession, restoreWorkspaceContext]);

  const handleSelectSession = useCallback((session: SessionInfo, isRestore = false, entryId?: string, blockIndex?: number, options?: SelectSessionOptions) => {
    let target = session;
    if (isHiddenRelation(session.relation)) {
      // A subagent is read-only history delegated by its parent: never make it
      // the main chat (that would let the composer start a writable pi RPC
      // wrapper and append a new branch to the child's session file). Open its
      // transcript dialog over the parent instead.
      const relation = session.relation;
      openSubagentDialog(session.id, relation.description || relation.profile || sessionTitle(session));
      const parent = sessionCatalogRef.current.find((entry) => entry.id === relation.parentSessionId);
      if (!parent) return;
      target = parent;
    }
    setSearchTarget(entryId ? { sessionId: target.id, entryId, blockIndex } : null);
    invalidateWorkspaceRestore();
    const activeDraftKey = activeNewSessionDraftKeyRef.current;
    const activeDraftCwd = newSessionCwd ?? (selectedSession === null ? activeCwd : null);
    if (activeDraftKey && activeDraftCwd) {
      rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(activeDraftCwd));
    }
    activeNewSessionDraftKeyRef.current = null;
    // Adopt an explicitly selected session before the sidebar reports its cwd.
    const projectKey = workspaceKeyOf(target);
    if (activeProjectKeyRef.current !== projectKey) {
      barMenu.closeExcept("debug");
    }
    activeProjectKeyRef.current = projectKey;
    setActiveProjectKey(projectKey);
    // Move the project-scoped views with the selection now instead of waiting
    // for the sidebar's selectedCwd effect to report it back as a workspace move.
    if (target.cwd) setActiveCwd(target.cwd);
    // Re-clicking the already-open session must not remount the chat and
    // re-run the full load/positioning cycle. Only skip when the effective
    // cwd context already matches — otherwise a pending cwd move still needs
    // the full re-select flow.
    if (!isRestore && selectedSession) {
      const sameProject =
        workspaceKeyOf(selectedSession) === workspaceKeyOf(target);
      if (selectedSession.id === target.id && sameProject) {
        if (isMobile) setSidebarOpen(false);
        return;
      }
    }
    const nextView = applySessionMainView(target.id);
    setNewSessionCwd(null);
    setSelectedSession(target);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    branchLeafChangeFnRef.current = null;
    setSystemPrompt(null);
    setSystemTools(null);
    setSystemInfoLoading(false);
    setInitialSessionRestored(true);
    // On mobile, collapse the overlay drawer so the chat is revealed after pick
    // (unless the sidebar still has something to show: a fork's row and toast).
    if (isMobile && !isRestore && !options?.keepSidebarOpen) setSidebarOpen(false);
    if (isRestore) {
      // Suppress the redundant sessionKey bump that would come from the
      // onCwdChange effect firing after setSelectedCwd in the sidebar
      suppressCwdBumpRef.current = true;
    }
    // Skip router.replace when the URL already has this session — calling
    // replace in production Next.js triggers a Suspense remount loop.
    // Tab-memory restore lands on `/` and must write `?session=` so reload
    // and copy-link keep this session.
    if (!isRestore || new URLSearchParams(window.location.search).get("session") !== target.id) {
      const viewParam = nextView === "code" ? "&view=code" : "";
      router.replace(`?session=${encodeURIComponent(target.id)}${viewParam}`, { scroll: false });
    }
  }, [activeCwd, applySessionMainView, invalidateWorkspaceRestore, router, isMobile, newSessionCwd, openSubagentDialog, selectedSession]);

  const handleNewSession = useCallback((sessionId: string, cwd: string, projectKey?: string | null, options?: NewSessionOptions) => {
    invalidateWorkspaceRestore();
    // Starting a conversation is a chat action: bring the fresh composer into
    // view even when the workspace was left on Code/Diff/Trace/Terminal.
    resetToChatView();
    const draftKey = `new:${sessionId}:${cwd}`;
    // Leaving a fresh composer for another cwd parks its draft there, as a
    // workspace switch does; New in the same cwd still starts empty. The bar
    // above the composer moves the composer instead: its draft (the live
    // text, as promoteNewSession takes it) and its model picks go along.
    const activeDraftKey = activeNewSessionDraftKeyRef.current;
    const activeDraftCwd = newSessionCwd ?? (selectedSession === null ? activeCwd : null);
    if (options?.carryComposer && selectedSession === null && activeDraftKey) {
      const input = chatInputRef.current;
      if (input) input.rekeyDraft(activeDraftKey, draftKey);
      else rekeyDraft(activeDraftKey, draftKey);
      setCarriedNewSessionChoices(newSessionChoices);
    } else if (activeDraftKey && activeDraftCwd && activeDraftCwd !== cwd) {
      rekeyDraft(activeDraftKey, parkedNewSessionDraftKey(activeDraftCwd));
    }
    // Adopt the target project before the sidebar reports its cwd, as an
    // explicit session pick does. Without a key (Ctrl+Alt+N) the current cwd
    // keeps its project.
    const targetProject = projectKey ?? (cwd === activeCwd ? activeProjectKeyRef.current : null) ?? cwd;
    activeProjectKeyRef.current = targetProject;
    setActiveProjectKey(targetProject);
    // A draft parked in this cwd comes back, unless one was carried here: it
    // stays parked for the next time, never merged into what was carried.
    if (!getDraft(draftKey)) rekeyDraft(parkedNewSessionDraftKey(cwd), draftKey);
    activeNewSessionDraftKeyRef.current = draftKey;
    setNewSessionDraftId(sessionId);
    setSelectedSession(null);
    setNewSessionCwd(cwd);
    setSessionKey((k) => k + 1);
    setBranchTree([]);
    setBranchActiveLeafId(null);
    setBranchSwitchLocked(false);
    setSystemPrompt(null);
    setSystemTools(null);
    setSystemInfoLoading(false);
    barMenu.closeExcept("debug");
    if (isMobile) setSidebarOpen(false);
    router.replace(`?cwd=${encodeURIComponent(cwd)}`, { scroll: false });
    // The fresh composer takes the caret once it renders (#1313), unless the
    // move came from the new-session bar, whose control keeps focus instead
    // (newSessionBarFocusRef), or a phone would raise the keyboard for it.
    // A dialog still open over the page (Ctrl+Alt+N under Settings) keeps it.
    if (!isMobile && !newSessionBarFocusRef.current) {
      requestAnimationFrame(() => {
        if (document.activeElement?.closest("[aria-modal='true']")) return;
        chatInputRef.current?.focus();
      });
    }
  }, [activeCwd, invalidateWorkspaceRestore, isMobile, newSessionChoices, newSessionCwd, resetToChatView, router, selectedSession]);

  // Client-built transient SessionInfo (new session / fork) lacks the
  // server-computed projectKey, which the same-project check in
  // handleCwdChange relies on. Hydrate it from the session list so switching
  // worktrees right after creating a session doesn't close the chat.
  const hydrateSelectedSession = useCallback((sessionId: string) => {
    // Only the project identity is needed here. A summary listing must not
    // overwrite the selected session's already loaded counts and title.
    void fetch("/api/sessions?summary=1", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ sessions: SessionInfo[] }>) : null))
      .then((d) => {
        const full = d?.sessions.find((s) => s.id === sessionId);
        if (!full) return;
        setSelectedSession((prev) => (
          prev?.id === sessionId
            ? {
                ...prev,
                path: full.path || prev.path,
                cwd: full.cwd || prev.cwd,
                projectRoot: full.projectRoot,
                projectKey: full.projectKey,
                branch: full.branch,
                isWorktree: full.isWorktree,
                transient: full.transient ?? false,
              }
            : prev
        ));
      })
      .catch(() => {});
  }, []);

  // Called by ChatWindow when a new session gets its real id from pi
  const handleSessionCreated = useCallback((session: SessionInfo, sourceDraftKey: string) => {
    setRefreshKey((k) => k + 1);
    if (activeNewSessionDraftKeyRef.current !== sourceDraftKey) return;
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setNewSessionCwd(null);
    saveSessionView(session.id, mainViewRef.current);
    setSelectedSession(session);
    hydrateSelectedSession(session.id);
    const viewParam = mainViewRef.current === "code" ? "&view=code" : "";
    router.replace(`?session=${encodeURIComponent(session.id)}${viewParam}`, { scroll: false });
  }, [invalidateWorkspaceRestore, router, hydrateSelectedSession]);

  const deliverSessionNotification = useCallback(({
    kind,
    targetSession,
    title,
    body,
    tag,
  }: {
    kind: NotificationKind;
    targetSession: SessionInfo | null;
    title: string;
    body: string;
    tag?: string;
  }) => {
    if (!("Notification" in window)) return;
    // Switched off: no notification, and no permission prompt for one.
    if (!notificationAllowed(notificationPreferences, kind)) return;

    const fire = () => {
      const sessionUrl = targetSession ? `/?session=${encodeURIComponent(targetSession.id)}` : "/";
      void showBrowserNotification({
        title,
        body,
        sessionUrl,
        tag,
        onClick: () => {
          window.focus();
          if (targetSession) handleSelectSession(targetSession);
        },
      });
    };

    if (Notification.permission === "granted") {
      fire();
    } else if (Notification.permission === "default") {
      void Notification.requestPermission().then((p) => {
        if (p === "granted") {
          fire();
            }
      });
    }
  }, [handleSelectSession, locale, notificationPreferences]);

  const handleAgentEnd = useCallback((end: AgentEndInfo) => {
    // The sidebar's reload merges the selected session's new row into it
    // (handleSessionsChange), so no list fetch of its own here.
    setRefreshKey((k) => k + 1);
    setExplorerRefreshKey((k) => k + 1);

    if (end.aborted || end.subagentsActive || isHiddenRelation(selectedSession?.relation)) return;
    if (!shouldShowBrowserNotification()) return;
    const targetSession = selectedSession;
    if (targetSession) {
      setHiddenFinishedSessionIds((prev) => {
        if (prev.has(targetSession.id)) return prev;
        const next = new Set(prev);
        next.add(targetSession.id);
        return next;
      });
    }
    deliverSessionNotification({
      kind: "turnComplete",
      targetSession,
      title: (targetSession && sessionNotificationTitle(targetSession)) || translate("i18n.sessionComplete"),
      body: translate(end.failed ? "i18n.taskFailed" : "i18n.taskFinished"),
      tag: targetSession ? `pi-session-complete:${targetSession.id}` : "pi-session-complete",
    });
  }, [deliverSessionNotification, selectedSession, translate]);

  // The badge is for an unseen tab: opening it puts the finished chat on screen.
  useEffect(() => {
    const clearIfSeen = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      setHiddenFinishedSessionIds((prev) => (prev.size === 0 ? prev : new Set()));
    };
    clearIfSeen();
    document.addEventListener("visibilitychange", clearIfSeen);
    window.addEventListener("focus", clearIfSeen);
    return () => {
      document.removeEventListener("visibilitychange", clearIfSeen);
      window.removeEventListener("focus", clearIfSeen);
    };
  }, []);

  const handleAttentionNeeded = useCallback((request: BlockingExtensionUiRequest) => {
    if (isHiddenRelation(selectedSession?.relation)) return;
    if (!shouldShowBrowserNotification()) return;
    if (!claimExtensionAttentionNotification(request, notifiedAttentionRequestIdsRef.current)) return;

    deliverSessionNotification({
      kind: "needsInput",
      targetSession: selectedSession,
      title: translate("i18n.attentionNeeded"),
      body: request.method === "custom"
        ? translate("i18n.extensionInputNeeded")
        : request.title,
      tag: `pi-extension-ui:${request.id}`,
    });
  }, [deliverSessionNotification, selectedSession, translate]);

  // A title was written (typed, generated or undone): the row, the window title
  // and the sidebar all read the session, so one refresh carries it everywhere.
  const handleSessionTitleChanged = useCallback((name: string) => {
    const sessionId = selectedSessionRef.current?.id ?? null;
    if (!sessionId) return;
    setRefreshKey((key) => key + 1);
    setSelectedSession((current) => current?.id === sessionId ? { ...current, name } : current);
    setSessionStats((current) => current?.sessionId === sessionId ? { ...current, sessionName: name } : current);
  }, []);

  const handleExplorerRefresh = useCallback(() => {
    setExplorerRefreshKey((k) => k + 1);
  }, []);

  // A run's writes show in the file tree as they happen, not only when it ends
  // (#1144): at most one refresh a second, after any tool but the read-only ones.
  const toolEndRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleToolEnd = useCallback((toolName: string) => {
    if (READ_ONLY_TOOL_NAMES.has(toolName) || toolEndRefreshTimerRef.current) return;
    toolEndRefreshTimerRef.current = setTimeout(() => {
      toolEndRefreshTimerRef.current = null;
      setExplorerRefreshKey((k) => k + 1);
    }, TOOL_END_REFRESH_MS);
  }, []);
  useEffect(() => () => {
    if (toolEndRefreshTimerRef.current) clearTimeout(toolEndRefreshTimerRef.current);
  }, []);

  const handleSessionForked = useCallback((newSessionId: string) => {
    invalidateWorkspaceRestore();
    activeNewSessionDraftKeyRef.current = null;
    setRefreshKey((k) => k + 1);
    setSessionKey((k) => k + 1);
    setNewSessionCwd(null);
    setSelectedSession((prev) => ({
      ...(prev ?? { path: "", cwd: "", created: "", modified: "", messageCount: 0, firstMessage: "" }),
      id: newSessionId,
      transient: false,
    }));
    resetToChatView(newSessionId);
    hydrateSelectedSession(newSessionId);
    router.replace(`?session=${encodeURIComponent(newSessionId)}`, { scroll: false });
  }, [invalidateWorkspaceRestore, resetToChatView, router, hydrateSelectedSession]);

  const handleAskInNewChat = useCallback(async (
    prompt: string,
    sourceSessionId: string,
    sourceEntryId: string,
  ) => {
    const result = await sendAgentCommand<{ newSessionId?: string }>(sourceSessionId, {
      type: "fork_branch",
      entryId: sourceEntryId,
    });
    if (!result?.newSessionId) throw new Error(translate("chat.quoteForkFailed"));
    setPendingQuotePrompt({ sessionId: result.newSessionId, text: prompt });
    handleSessionForked(result.newSessionId);
  }, [handleSessionForked, translate]);

  // The sidebar calls this when the initial session is not in its list.
  const codeWorkspace = useMemo(() => {
    if (!codeRoot || !codeWorkspaceKey) return null;
    return codeWorkspaces[codeWorkspaceKey]
      ?? emptyCodeWorkspace(codeProjectIdentity ?? codeRoot, codeRoot);
  }, [codeProjectIdentity, codeRoot, codeWorkspaceKey, codeWorkspaces]);

  const updateCodeWorkspace = useCallback((next: CodeWorkspaceState) => {
    if (!codeWorkspaceKey || !gitProjectRoot) return;
    setCodeWorkspace(codeWorkspaceKey, gitProjectRoot, next);
  }, [codeWorkspaceKey, gitProjectRoot, setCodeWorkspace]);

  const openCodeFile = useCallback((
    filePath: string,
    fileName: string,
    page?: number,
    lines?: FileLineRange,
    modeHint?: "diff",
  ) => {
    if (!codeRoot || !codeWorkspace) return;
    updateCodeWorkspace(openCodeFileTab(codeWorkspace, filePath, fileName, { page, lines, modeHint }));
    activateMainView("code");
  }, [activateMainView, codeRoot, codeWorkspace, updateCodeWorkspace]);

  const gitWorkspace = useMemo(() => {
    if (!gitProjectRoot) return emptyGitWorkspace("");
    return gitWorkspaces[gitProjectRoot] ?? emptyGitWorkspace(gitProjectRoot);
  }, [gitProjectRoot, gitWorkspaces]);

  const updateGitWorkspace = useCallback((next: GitWorkspaceState) => {
    if (!gitProjectRoot) return;
    setGitWorkspace(gitProjectRoot, next);
  }, [gitProjectRoot, setGitWorkspace]);

  // Terminals belong to the project, not to the cwd of whichever session is
  // open. A pane keeps its own live cwd after this initial default.
  const terminalDefaultCwd = gitProjectRoot;
  const terminalWorkspace = useMemo(() => {
    if (!gitProjectRoot) return emptyTerminalWorkspace("");
    return terminalWorkspaces[gitProjectRoot] ?? emptyTerminalWorkspace(gitProjectRoot);
  }, [gitProjectRoot, terminalWorkspaces]);

  const updateTerminalWorkspace = useCallback((next: TerminalWorkspaceState) => {
    if (!gitProjectRoot) return;
    setTerminalWorkspace(gitProjectRoot, next);
  }, [gitProjectRoot, setTerminalWorkspace]);

  // ── Preview ────────────────────────────────────────────────────────────
  // A project's own preview: which target it opened last and at what size.
  // Like the code workspace it is keyed by the project (and checkout), never by
  // a session, so switching conversations keeps the page on screen.
  const previewWorkspaceKey = gitProjectRoot
    ? makePreviewWorkspaceKey(activeProjectKey ?? codeProjectIdentity, gitProjectRoot)
    : null;
  const previewWorkspace = useMemo(() => {
    if (!gitProjectRoot || !previewWorkspaceKey) return null;
    return previewWorkspaces[previewWorkspaceKey]
      ?? emptyPreviewWorkspace(activeProjectKey ?? codeProjectIdentity ?? gitProjectRoot, gitProjectRoot);
  }, [activeProjectKey, codeProjectIdentity, gitProjectRoot, previewWorkspaceKey, previewWorkspaces]);
  const updatePreviewWorkspace = useCallback((next: PreviewWorkspaceState) => {
    if (!previewWorkspaceKey || !gitProjectRoot) return;
    setPreviewWorkspace(previewWorkspaceKey, gitProjectRoot, next);
  }, [gitProjectRoot, previewWorkspaceKey, setPreviewWorkspace]);

  // A log line's `path:line` opens the project-relative file in Code; a URL
  // opens through the same preview target flow as a printed address.
  const handleLogOpenFile = useCallback((path: string, line?: number) => {
    if (!gitProjectRoot) return;
    const root = normalizeFilePathSlashes(gitProjectRoot).replace(/\/+$/, "");
    const normalized = normalizeFilePathSlashes(path).replace(/^\.\//, "");
    const absolute = /^[a-zA-Z]:\//.test(normalized) || normalized.startsWith("/")
      ? normalized
      : `${root}/${normalized}`;
    openCodeFile(
      absolute,
      getFileName(absolute),
      undefined,
      line && line > 0 ? { start: line, end: line } : undefined,
    );
  }, [gitProjectRoot, openCodeFile]);

  const handleLogOpenPreview = useCallback((url: string) => {
    if (!gitProjectRoot) return;
    const base = previewWorkspace
      ?? emptyPreviewWorkspace(activeProjectKey ?? codeProjectIdentity ?? gitProjectRoot, gitProjectRoot);
    const next = openWebPreviewTab(base, url);
    if (next !== base) updatePreviewWorkspace(next);
    activateMainView("preview");
  }, [activateMainView, activeProjectKey, codeProjectIdentity, gitProjectRoot, previewWorkspace, updatePreviewWorkspace]);

  // ── Right dock ─────────────────────────────────────────────────────────
  // A project's own workbench. Every leaf is an independent instance of Code,
  // Diff or Terminal, laid out in a split tree; nothing is shared with the main
  // view, so the two can show different things at once (lib/dock-state.ts).
  const dockProjectKey = gitProjectRoot;
  const dockContext: DockContext | null = dockProjectKey
    ? { projectKey: dockProjectKey, root: codeRoot ?? dockProjectKey }
    : null;
  const dockState = useMemo(
    () => (dockProjectKey ? dockStates[dockProjectKey] ?? emptyDockState() : null),
    [dockProjectKey, dockStates],
  );
  const dockVisible = canDock && dockOpen && dockContext !== null && dockState !== null;
  const dockFullWidth = dockVisible && dockExpanded;
  const updateDockState = useCallback((next: DockStateUpdater) => {
    if (!dockProjectKey) return;
    updateProjectDockState(dockProjectKey, next);
  }, [dockProjectKey, updateProjectDockState]);
  // A restored layout can name a leaf whose state was dropped: give it one.
  useEffect(() => {
    if (!dockProjectKey || !dockContext || !dockState?.layout.root) return;
    const ensured = ensureDockLeafState(dockState, dockContext);
    if (ensured !== dockState) updateDockState(ensured);
  }, [dockContext, dockProjectKey, dockState, updateDockState]);
  // The artifacts pane overlays the chat once the chat column gets narrow, so
  // the dock and the sidebar never squeeze it into a sliver.
  const artifactsAvailableWidth = viewportWidth
    - (sidebarOpen ? sidebarResizer.width : 0)
    - (dockVisible ? dockResizer.width : 0);
  const artifactsOverlay = isMobile || artifactsAvailableWidth < ARTIFACTS_DOCK_MIN_WIDTH;

  const closeMobileSidebar = useCallback(() => setSidebarOpen(false), []);
  useBackToClose(isMobile && sidebarOpen && !settingsSection, closeMobileSidebar);

  const handleInitialRestoreDone = useCallback(() => {
    setInitialSessionRestored(true);
    if (initialLinkedSessionId) skipWorkspaceRestoreRef.current = true;
  }, [initialLinkedSessionId]);

  const handleSessionDeleted = useCallback((sessionId: string) => {
    invalidateWorkspaceRestore();
    forgetSessionView(sessionId);
    setRefreshKey((k) => k + 1);
    // The DELETE can outlive a session switch: this callback's captured
    // selectedSession is from the delete click. Read the latest selection
    // and only fall back to the empty composer when the user is still on
    // the deleted session at the moment removal completes.
    const active = selectedSessionRef.current;
    if (active?.id === sessionId) {
      clearTabOpenSession(sessionId);
      const cwd = active.cwd;
      const draftId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      setNewSessionDraftId(draftId);
      activeNewSessionDraftKeyRef.current = cwd ? `new:${draftId}:${cwd}` : null;
      setSelectedSession(null);
      resetToChatView();
      setNewSessionCwd(cwd ?? null);
      setSessionKey((k) => k + 1);
      setBranchTree([]);
      setBranchActiveLeafId(null);
      setBranchLabels(undefined);
      setBranchSwitchLocked(false);
      setSystemPrompt(null);
      setSystemTools(null);
      setSystemInfoLoading(false);
      barMenu.closeExcept("debug");
      router.replace(cwd ? `?cwd=${encodeURIComponent(cwd)}` : (typeof window !== "undefined" ? window.location.pathname : "/"), { scroll: false });
    }
  }, [invalidateWorkspaceRestore, resetToChatView, router]);

  // A session deleted in another tab (or ended by an extension): leave it as a
  // delete does, keeping what the user typed there for the fresh composer.
  const handleSessionEnded = useCallback((sessionId: string) => {
    const shown = selectedSessionRef.current?.id === sessionId;
    handleSessionDeleted(sessionId);
    const draftKey = activeNewSessionDraftKeyRef.current;
    if (shown && draftKey) {
      const input = chatInputRef.current;
      if (input) input.rekeyDraft(sessionId, draftKey);
      else rekeyDraft(sessionId, draftKey);
    }
  }, [handleSessionDeleted]);

  // Show chat area if a session is selected, or if we have a cwd to start a new session in
  const effectiveNewSessionCwd = newSessionCwd ?? (selectedSession === null && activeCwd ? activeCwd : null);
  const newSessionDraftKey = selectedSession === null && effectiveNewSessionCwd
    ? `new:${newSessionDraftId}:${effectiveNewSessionCwd}`
    : null;

  // ── Session artifacts pane ─────────────────────────────────────────────
  const artifactPaneKey = selectedSession?.id ?? effectiveNewSessionCwd;
  const artifactPane = (artifactPaneKey ? artifactPanes[artifactPaneKey] : undefined) ?? EMPTY_ARTIFACT_PANE;
  const sessionArtifacts = useMemo(
    () => mergeSessionArtifacts(historyArtifacts, liveArtifacts),
    [historyArtifacts, liveArtifacts],
  );
  const artifactsCwd = selectedSession?.cwd ?? effectiveNewSessionCwd ?? null;

  // The server reports on-disk presence with the artifact list; a live write
  // that has not been scanned yet stays openable and reports its own error.
  const missingArtifactPaths = useMemo<ReadonlySet<string>>(
    () => new Set(sessionArtifacts.filter((artifact) => artifact.missing).map((artifact) => artifact.filePath)),
    [sessionArtifacts],
  );

  const updateArtifactPane = useCallback((change: (current: ArtifactPaneState) => ArtifactPaneState) => {
    const key = artifactPaneKey;
    if (!key) return;
    setArtifactPanes((panes) => {
      const current = panes[key] ?? EMPTY_ARTIFACT_PANE;
      const next = change(current);
      return next === current ? panes : { ...panes, [key]: next };
    });
  }, [artifactPaneKey]);

  const closeSubagentDialog = useCallback(() => setSubagentDialog(null), []);

  /** What the composer's `#` picker offers: this project's sessions first, then the rest. */
  const sessionChoices = useMemo(() => {
    const projectRoot = selectedSession?.projectRoot ?? selectedSession?.cwd ?? null;
    const candidates = sessionCatalog.filter((session) => session.relation?.kind !== "subagent");
    const score = (session: typeof candidates[number]) => (
      projectRoot && (session.projectRoot === projectRoot || session.cwd === projectRoot) ? 0 : 1
    );
    return [...candidates]
      .sort((a, b) => score(a) - score(b) || (b.modified ?? "").localeCompare(a.modified ?? ""))
      .slice(0, 200)
      .map((session) => ({
        id: session.id,
        title: session.name || session.firstMessage || session.id.slice(0, 8),
        cwd: session.cwd,
        modified: session.modified,
      }));
  }, [selectedSession?.cwd, selectedSession?.projectRoot, sessionCatalog]);

  /** A session quoted by a `#` reference opens here, as its sidebar row does. */
  const handleOpenQuotedSession = useCallback((sessionId: string) => {
    const target = sessionCatalog.find((entry) => entry.id === sessionId);
    if (target) {
      handleSelectSession(target);
      return;
    }
    window.location.href = `${window.location.pathname}${sessionDeepLink(sessionId)}`;
  }, [handleSelectSession, sessionCatalog]);

  // The agent switcher's row button: opens the transcript, or closes the same
  // one when it is already showing.
  const handleToggleSubagent = useCallback((sessionId: string, label: string) => {
    setSubagentDialog((current) => (
      current?.sessionId === sessionId ? null : { sessionId, label }
    ));
    closeBarMenu();
    if (isMobile) setSidebarOpen(false);
  }, [closeBarMenu, isMobile]);

  /**
   * The Agents panel's Delete: a settled subagent's session goes, and the
   * server takes its own children with it. A chat showing it goes back to the
   * parent; its transcript tab closes with it.
   */
  const handleDeleteSubagent = useCallback(async (session: SessionInfo) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      if (!res.ok) return;
    } catch {
      // The row stays; the next refresh shows what happened.
      return;
    }
    setSubagentDialog((current) => (current?.sessionId === session.id ? null : current));
    const parentId = session.relation?.kind === "subagent" ? session.relation.parentSessionId : null;
    const parent = parentId ? sessionCatalog.find((entry) => entry.id === parentId) : undefined;
    if (selectedSessionRef.current?.id === session.id) {
      if (parent) handleSelectSession(parent);
      else handleSessionDeleted(session.id);
    }
    setRefreshKey((k) => k + 1);
  }, [handleSelectSession, handleSessionDeleted, sessionCatalog]);

  // Opening the artifacts pane from a turn's file block: the same reveal a
  // chip or the top bar's artifacts button gives, without toggling it shut.
  const openArtifactsPane = useCallback(() => {
    setArtifactsOpen(true);
    if (isMobile) setSidebarOpen(false);
  }, [isMobile]);

  const handleOpenArtifactFile = useCallback((
    filePath: string,
    target?: FileLinkTarget,
    sourceSessionId?: string | null,
  ) => {
    if (!artifactPaneKey) return;
    const filePathInTreeForm = normalizeFilePathSlashes(filePath);
    const tabId = fileTabId(filePathInTreeForm);
    updateArtifactPane((current) => ({
      tabs: openFileTab(current.tabs, {
        fileName: getFileName(filePathInTreeForm),
        filePath: filePathInTreeForm,
        page: target?.page,
        lines: target?.lines,
        sourceSessionId: sourceSessionId ?? selectedSession?.id ?? null,
        tabId,
      }),
      activeTabId: tabId,
    }));
    openArtifactsPane();
  }, [artifactPaneKey, openArtifactsPane, selectedSession?.id, updateArtifactPane]);

  /**
   * A turn chip opens the file in the artifacts pane with that turn's
   * checkpoint patch, not the Git worktree's patch.
   */
  const handleOpenTurnFile = useCallback((
    filePath: string,
    source: CheckpointDiffSource,
  ) => {
    if (!artifactPaneKey) return;
    const filePathInTreeForm = normalizeFilePathSlashes(filePath);
    const tabId = `turn:${source.oid}:${filePathInTreeForm}`;
    updateArtifactPane((current) => ({
      tabs: openFileTab(current.tabs, {
        fileName: getFileName(filePathInTreeForm),
        filePath: filePathInTreeForm,
        sourceSessionId: source.sessionId,
        diffSource: source,
        modeHint: "diff",
        tabId,
      }),
      activeTabId: tabId,
    }));
    openArtifactsPane();
  }, [artifactPaneKey, openArtifactsPane, updateArtifactPane]);

  /**
   * An entry moved or renamed on disk: the code view's tabs and the artifacts
   * pane's tabs follow to the new path, keeping their scroll.
   */
  const handlePathMoved = useCallback((from: string, to: string) => {
    moveFileDraft(from, to);
    if (codeWorkspace) updateCodeWorkspace(rewriteCodeWorkspacePaths(codeWorkspace, from, to));
    updateArtifactPane((current) => {
      const tabs = rewriteFileTabPaths(current.tabs, from, to);
      if (tabs.every((tab, index) => tab === current.tabs[index])) return current;
      const activeTabId = tabs.find((tab) => tab.filePath === current.tabs.find((entry) => entry.id === current.activeTabId)?.filePath)?.id
        ?? current.activeTabId;
      return { ...current, tabs, activeTabId };
    });
  }, [codeWorkspace, updateArtifactPane, updateCodeWorkspace]);

  const handleArtifactViewerStateChange = useCallback((tabId: string, revision: number, viewerState: FileViewerState) => {
    updateArtifactPane((current) => {
      const tabs = saveFileViewerState(current.tabs, tabId, revision, viewerState);
      return tabs === current.tabs ? current : { ...current, tabs };
    });
  }, [updateArtifactPane]);

  const handleOpenArtifactInCode = useCallback((filePath: string) => {
    openCodeFile(filePath, getFileName(filePath));
  }, [openCodeFile]);

  const handleOpenArtifactsCodeView = useCallback(() => {
    activateMainView("code");
  }, [activateMainView]);

  const closeArtifacts = useCallback(() => {
    const pane = artifactsResizer.panelRef.current;
    const focusWasInside = Boolean(pane && pane.contains(document.activeElement));
    setArtifactsOpen(false);
    if (focusWasInside) artifactsButtonRef.current?.focus({ preventScroll: true });
  }, [artifactsResizer.panelRef]);
  useBackToClose(isMobile && artifactsOpen && artifactsOverlay && !settingsSection, closeArtifacts);

  const handleArtifactsToggle = useCallback(() => {
    setArtifactsOpen((open) => {
      const next = !open;
      if (next && isMobile) setSidebarOpen(false);
      return next;
    });
  }, [isMobile]);

  const handleArtifactsChange = useCallback((files: SessionArtifact[]) => setLiveArtifacts(files), []);

  // The pane's content follows the session: drop the previous session's live
  // list at once (its ChatWindow remounts), and show a cached scan if there is
  // one before the fresh scan lands.
  // Layout effect: it must clear before the new ChatWindow's passive effect
  // reports its live list, or the report would be wiped in the same commit.
  // Keyed on the ChatWindow's own lifetime: a new session that is promoted
  // keeps its live list (same instance), while a switch remounts it.
  useLayoutEffect(() => {
    setLiveArtifacts([]);
    const cacheKey = selectedSession ? `${selectedSession.id}:${branchActiveLeafId ?? ""}` : null;
    setHistoryArtifacts(cacheKey ? (artifactScanCacheRef.current.get(cacheKey) ?? []) : []);
    setArtifactsScanning(false);
  }, [sessionKey]);

  // A branch switch changes which writes are on the active leaf: the live
  // transcript reports itself again, while the scanned list starts over.
  useLayoutEffect(() => {
    const cacheKey = selectedSession ? `${selectedSession.id}:${branchActiveLeafId ?? ""}` : null;
    setHistoryArtifacts(cacheKey ? (artifactScanCacheRef.current.get(cacheKey) ?? []) : []);
  }, [branchActiveLeafId, selectedSession?.id]);

  // Opening the pane fetches the session's artifacts from the server (explicit
  // tool writes plus every checkpoint turn, including bash/script edits);
  // closing it aborts the request.
  useEffect(() => {
    const session = selectedSession;
    if (!artifactsOpen || mainView !== "chat" || !session) return;
    const cacheKey = `${session.id}:${branchActiveLeafId ?? ""}`;
    const cached = artifactScanCacheRef.current.get(cacheKey);
    if (cached) setHistoryArtifacts(cached);
    const controller = new AbortController();
    setArtifactsScanning(true);
    void loadSessionArtifacts({
      sessionId: session.id,
      leafId: branchActiveLeafId,
      signal: controller.signal,
    }).then((files) => {
      if (controller.signal.aborted) return;
      artifactScanCacheRef.current.set(cacheKey, files);
      setHistoryArtifacts(files);
    }).catch((error) => {
      if (!controller.signal.aborted) console.error("Failed to scan session artifacts:", error);
    }).finally(() => {
      if (!controller.signal.aborted) setArtifactsScanning(false);
    });
    return () => controller.abort();
  }, [artifactsOpen, mainView, selectedSession?.id, selectedSession?.cwd, branchActiveLeafId]);
  useLayoutEffect(() => {
    activeNewSessionDraftKeyRef.current = newSessionDraftKey;
  }, [newSessionDraftKey]);

  // The bar above a fresh composer. Only a fresh composer moves, and only
  // somewhere else: the folder in use would remount it for nothing. The
  // control the move came from takes focus in the bar of the new composer.
  const handlePickNewSessionContext = useCallback((target: NewSessionTarget, from: NewSessionContextControl) => {
    if (selectedSession !== null || !effectiveNewSessionCwd || target.cwd === effectiveNewSessionCwd) return;
    newSessionBarFocusRef.current = from;
    // A worktree just created already left its move, with the branch.
    if (target.projectKey && target.projectRoot && newSessionMoveRef.current?.cwd !== target.cwd) {
      newSessionMoveRef.current = { cwd: target.cwd, project: { key: target.projectKey, root: target.projectRoot }, branch: null };
    }
    sidebarControlRef.current?.startNewSessionIn({ ...target, carryComposer: true });
  }, [effectiveNewSessionCwd, selectedSession]);
  // The folder picker answers later: its pick runs the newest closure, guard included.
  const pickNewSessionContextRef = useRef(handlePickNewSessionContext);
  pickNewSessionContextRef.current = handlePickNewSessionContext;
  const handleOpenFolderForNewSession = useCallback((opener: HTMLElement | null) => {
    sidebarControlRef.current?.openFolderForNewSession((target) => pickNewSessionContextRef.current(target, "project"), opener);
  }, []);
  const handleRefreshNewSessionWorktrees = useCallback(() => {
    sidebarControlRef.current?.refreshWorktrees();
  }, []);
  const handleCreateNewSessionWorktree = useCallback(async (project: ProjectChoice, branch: string) => {
    const control = sidebarControlRef.current;
    if (!control) throw new Error("The session sidebar is not mounted");
    const result = await control.createWorktree(project, branch);
    // The bar moves there next, before any report lists it.
    if ("path" in result) newSessionMoveRef.current = { cwd: result.path, project, branch };
    return result;
  }, []);
  const handleNewSessionBarFocusDone = useCallback(() => {
    newSessionBarFocusRef.current = null;
  }, []);
  const newSessionContextBar = selectedSession === null && effectiveNewSessionCwd ? (
    <NewSessionContextBar
      context={contextForCwd(sidebarNewSessionContext, effectiveNewSessionCwd, newSessionMoveRef.current)}
      mobile={isMobile}
      initialFocus={newSessionBarFocusRef.current}
      onInitialFocusDone={handleNewSessionBarFocusDone}
      onPick={handlePickNewSessionContext}
      onOpenFolder={handleOpenFolderForNewSession}
      onRefreshWorktrees={handleRefreshNewSessionWorktrees}
      onCreateWorktree={handleCreateNewSessionWorktree}
    />
  ) : null;
  const showChat = selectedSession !== null || effectiveNewSessionCwd !== null;
  const sessionSwipe = useSessionSwipe(
    isMobile
      && showChat
      && mainView === "chat"
      && !sidebarOpen
      && !artifactsOpen
      && !mobileToolbarMoreOpen
      && !settingsSection
      && !subagentDialog
      && barMenu.spec === null,
    () => setSidebarOpen(true),
  );
  // The project every content surface names: the sidebar's own report (which
  // carries the display alias and the checkout list), the selected session's
  // resolved root, then the cwd while the sidebar is still hydrating.
  const contextProjectKey = sidebarNewSessionContext?.project.key ?? activeProjectKey ?? selectedSession?.projectKey ?? null;
  const projectContext = useMemo(() => projectContextOf({
    projectKey: contextProjectKey,
    projectRoot: sidebarNewSessionContext?.project.root ?? selectedSession?.projectRoot ?? activeCwd ?? null,
    projectAlias: sidebarNewSessionContext?.project.alias ?? null,
    projectColor: sidebarNewSessionContext?.project.color
      ?? (contextProjectKey ? projectColorOfSettings(projectSettings, contextProjectKey) : null),
    projects: sidebarNewSessionContext?.projects,
    cwd: selectedSession?.cwd ?? effectiveNewSessionCwd ?? activeCwd ?? null,
    worktreePath: sidebarNewSessionContext?.currentWorktreePath ?? null,
    isWorktree: selectedSession?.isWorktree ?? false,
    branch: selectedSession?.branch ?? newSessionMoveRef.current?.branch ?? null,
    worktrees: sidebarNewSessionContext?.worktrees ?? null,
  }), [activeCwd, contextProjectKey, effectiveNewSessionCwd, projectSettings, selectedSession, sidebarNewSessionContext]);
  const revealProjectInSidebar = useCallback(() => {
    setSidebarOpen(true);
    sidebarControlRef.current?.revealCurrentProject();
  }, []);
  const openWorktreeFromContext = useCallback((worktree: { path: string }) => {
    const project = sidebarNewSessionContext?.project;
    if (!project) return;
    sidebarControlRef.current?.startNewSessionIn({
      cwd: worktree.path,
      projectKey: project.key,
      projectRoot: project.root,
    });
  }, [sidebarNewSessionContext?.project]);
  const projectContextBarNode = (variant: "bar" | "dock" | "inline" = "bar") => projectContext ? (
    <ProjectContextBar
      context={projectContext}
      variant={variant}
      isMobile={isMobile}
      onRevealInSidebar={revealProjectInSidebar}
      onOpenWorktree={openWorktreeFromContext}
      onOpenProjectSettings={() => setProjectSettingsTarget({
        key: projectContext.projectKey,
        root: projectContext.projectRoot,
        name: projectContext.displayName,
      })}
    />
  ) : null;
  const dockProjectContext = projectContextBarNode("dock");
  const projectTrustCwd = selectedSession?.cwd ?? effectiveNewSessionCwd;
  const projectTrustCwdRunning = useMemo(
    () => Boolean(
      projectTrustCwd
      && sessionsWithSelection.some((session) => (
        session.cwd === projectTrustCwd && runningSessionIds.has(session.id)
      )),
    ),
    [projectTrustCwd, runningSessionIds, sessionsWithSelection],
  );
  // While restoring initial session from URL, don't show the placeholder
  const showPlaceholder = initialSessionRestored && !showChat;
  const noModelsAvailable = useNoModelsAvailable(showPlaceholder && !activeCwd, modelsRefreshKey);

  // The Debug button shows with a chat only: without one, its panel would have nothing to close it.
  useEffect(() => {
    if (!showChat) barMenu.closeIf("debug");
  }, [showChat]);

  useEffect(() => {
    setProjectTrust(null);
    setProjectTrustDialogOpen(false);
    setProjectTrustError(null);
    if (!projectTrustCwd) return;

    const controller = new AbortController();
    // The answer also lists the project's MCP servers (`mcpFile`, `mcpServers`), unused here: the
    // trust dialog fetches the listing again when it opens, since the file can change in between.
    fetch(`/api/project-trust?cwd=${encodeURIComponent(projectTrustCwd)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json() as ProjectTrustStatus & { error?: string };
        if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
        setProjectTrust(data);
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("Failed to load project trust:", error);
      });
    return () => controller.abort();
  }, [projectTrustCwd]);

  const handleTrustProject = useCallback(async () => {
    if (!projectTrustCwd || projectTrustBusy) return;
    setProjectTrustBusy(true);
    setProjectTrustError(null);
    try {
      const response = await fetch("/api/project-trust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: projectTrustCwd }),
      });
      const data = await response.json() as ProjectTrustStatus & Partial<McpErrorResponse>;
      if (!response.ok || data.error) {
        // The dialog translates the reason; the English error is only its diagnostic.
        setProjectTrustError({ error: data.error ?? `HTTP ${response.status}`, ...(data.reason ? { reason: data.reason } : {}) });
        return;
      }
      setProjectTrust(data);
      setProjectTrustDialogOpen(false);
      if (projectTrustCwdRunning) {
        // The running session keeps the tools and resources it started with.
        // The waiting effect below reloads once its folder is idle.
        setProjectTrustReloadCwd(projectTrustCwd);
      } else {
        setProjectTrustReloadCwd(null);
        setModelsRefreshKey((key) => key + 1);
        setSessionKey((key) => key + 1);
      }
    } catch (error) {
      setProjectTrustError({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setProjectTrustBusy(false);
    }
  }, [projectTrustBusy, projectTrustCwd, projectTrustCwdRunning, translate]);

  // Apply a trust decision recorded during a run once that folder is idle. If
  // the user moved elsewhere meanwhile, the trust is already on disk and the
  // next session there picks it up without remounting an unrelated chat.
  useEffect(() => {
    if (!projectTrustReloadCwd) return;
    const stillRunning = sessionsWithSelection.some((session) => (
      session.cwd === projectTrustReloadCwd && runningSessionIds.has(session.id)
    ));
    if (stillRunning) return;
    setProjectTrustReloadCwd(null);
    if (projectTrustCwd === projectTrustReloadCwd) {
      setModelsRefreshKey((key) => key + 1);
      setSessionKey((key) => key + 1);
    }
  }, [projectTrustCwd, projectTrustReloadCwd, runningSessionIds, sessionsWithSelection]);

  // The restricted-mode banner and Settings › MCP's trust notice open the same dialog.
  const openProjectTrustDialog = useCallback(() => {
    setProjectTrustError(null);
    setProjectTrustDialogOpen(true);
  }, []);

  // Settings › MCP added a project server: `.pi/mcp.json` alone makes a folder require trust, and a
  // fresh folder was trusted in the same step. Every mounted section reloads in place on the new
  // status (projectTrustReloadKey); nothing was rebuilt, so the chat needs no new session key.
  const handleProjectTrustChanged = useCallback((cwd: string, status: ProjectTrustStatus) => {
    if (cwd === projectTrustCwd) setProjectTrust(status);
  }, [projectTrustCwd]);

  const activeCwdName = activeCwd ? getFileName(activeCwd) || activeCwd : null;
  const windowTitle = projectContext
    ? `${projectContext.displayName}${projectContext.worktreeLabel ? ` · ${projectContext.worktreeLabel}` : ""} - Pi Star`
    : activeCwdName ? `${activeCwdName} - Pi Star` : "Pi Star";

  useEffect(() => {
    const syncWindowTitle = () => {
      if (document.title !== windowTitle) document.title = windowTitle;
    };

    syncWindowTitle();
    const observer = new MutationObserver(syncWindowTitle);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [windowTitle]);

  const sidebarContent = (
    <>
      <SessionSidebar
        selectedSessionId={selectedSession?.id ?? null}
        onSelectSession={handleSelectSession}
        onNewSession={handleNewSession}
        controlRef={sidebarControlRef}
        onNewSessionContextChange={handleSidebarNewSessionContext}
        initialSessionId={initialSessionId}
        initialSessionLinked={initialLinkedSessionId !== null}
        skipInitialProjectSelection={initialNavigation.requestedCwd !== null}
        onInitialRestoreDone={handleInitialRestoreDone}
        refreshKey={refreshKey}
        onSessionDeleted={handleSessionDeleted}
        selectedCwd={selectedSession?.cwd ?? newSessionCwd ?? null}
        onCwdChange={handleCwdChange}
        onBackgroundTaskDone={handleBackgroundTaskDone}
        hiddenFinishedSessionIds={hiddenFinishedSessionIds}
        onRunningSessionIdsChange={handleRunningSessionIdsChange}
        onSessionsChange={handleSessionsChange}
        projectSettings={projectSettings}
        onPatchProjectSettings={patchProjectSettings}
        onOpenProjectSettings={setProjectSettingsTarget}
        visible={sidebarOpen}
      />
      <div style={{ padding: "8px", flexShrink: 0, display: "flex", justifyContent: "space-between", gap: 4 }}>
        {([
          ["models", translate("common.models")],
        ] as const).map(([section, label]) => {
          const disabled = settingsSectionRequiresProject(section) && !projectTrustCwd;
          return (
            <button
              key={section}
              type="button"
              onClick={() => openSettingsSection(section)}
              disabled={disabled}
              title={disabled ? translate("settings.projectRequired") : label}
              aria-label={label}
              style={{
                flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
                height: 32, padding: 0, background: "none", border: "none",
                borderRadius: 9, color: "var(--text-muted)", cursor: disabled ? "default" : "pointer",
                fontSize: 12, opacity: disabled ? 0.35 : 1,
                transition: "background 0.12s, color 0.12s",
              }}
              onMouseEnter={(event) => { if (!disabled) { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; } }}
              onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; }}
            >
              <SettingsSectionIcon section={section} size={14} strokeWidth={2} />
              <span>{label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={(event) => {
            if (event.detail > 0) shortcuts.showShortcutTip("settings.open");
            setSettingsOpenAtHome(true);
            setSettingsModelsView(null);
            setSettingsSection("general");
          }}
          title={shortcutTitle(translate("common.settings"), shortcuts.keycap("settings.open"))}
          aria-label={translate("common.settings")}
          aria-keyshortcuts={shortcuts.ariaKeyShortcuts("settings.open") || undefined}
          className="shortcut-badge-host"
          style={{
            flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            height: 32, padding: 0, background: "none", border: "none",
            borderRadius: 9, color: "var(--text-muted)", cursor: "pointer",
            fontSize: 12, transition: "background 0.12s, color 0.12s",
          }}
          onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; event.currentTarget.style.color = "var(--text)"; }}
          onMouseLeave={(event) => { event.currentTarget.style.background = "none"; event.currentTarget.style.color = "var(--text-muted)"; }}
        >
          <SettingsSectionIcon section="general" size={14} strokeWidth={2} />
          <span>{translate("common.settings")}</span>
          <ShortcutBadge commandId="settings.open" />
        </button>
      </div>
    </>
  );

  const renderProjectTrustWarning = (mobileBanner: boolean) => {
    if (!showChat) return null;
    // Recorded while the folder's session runs: keep the status where the
    // restricted-mode banner was, not in a toast the user can miss.
    if (projectTrustReloadCwd && projectTrustReloadCwd === projectTrustCwd) {
      return (
        <div
          role="status"
          title={translate("trust.appliesAfterRun")}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: mobileBanner ? "flex-start" : "center",
            gap: 6,
            width: mobileBanner ? "100%" : undefined,
            minHeight: mobileBanner ? 32 : undefined,
            height: mobileBanner ? undefined : "100%",
            padding: mobileBanner ? "6px 12px" : "0 12px",
            background: mobileBanner ? "color-mix(in srgb, var(--accent) 8%, var(--bg-panel))" : "none",
            border: "none",
            borderBottom: mobileBanner ? "1px solid var(--border)" : "none",
            color: "var(--accent)",
            flexShrink: 0,
            fontSize: 11,
            lineHeight: 1.35,
            textAlign: "left",
          }}
          data-mobile-trust-pending={mobileBanner ? "true" : undefined}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          <span>{translate("trust.appliesAfterRun")}</span>
        </div>
      );
    }
    if (!projectTrust?.requiresTrust || projectTrust.trusted) return null;
    return (
      <button
        type="button"
        onClick={openProjectTrustDialog}
        title={translate("trust.resourcesNotLoaded")}
        aria-label={translate("trust.resourcesNotLoaded")}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: mobileBanner ? "flex-start" : "center",
          gap: 6,
          width: mobileBanner ? "100%" : undefined,
          minHeight: mobileBanner ? 32 : undefined,
          height: mobileBanner ? undefined : "100%",
          padding: mobileBanner ? "6px 12px" : "0 12px",
          background: mobileBanner ? "color-mix(in srgb, var(--warning) 8%, var(--bg-panel))" : "none",
          border: "none",
          borderBottom: mobileBanner ? "1px solid var(--border)" : "none",
          color: "var(--warning)",
          cursor: "pointer",
          flexShrink: 0,
          fontSize: 11,
          lineHeight: 1.35,
          textAlign: "left",
        }}
        data-mobile-trust-banner={mobileBanner ? "true" : undefined}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          <path d="M12 8v4" />
          <path d="M12 16h.01" />
        </svg>
        <span>{translate("trust.resourcesNotLoaded")}</span>
      </button>
    );
  };

  // While subagents run: their count, ringed by a spinner; otherwise all of them.
  const renderAgentsBadge = (badge: { count: number; running: boolean }, mobile: boolean) => (
    <span
      aria-hidden="true"
      style={{
        position: "relative",
        minWidth: 15, height: 15, padding: "0 4px", display: "grid", placeItems: "center",
        borderRadius: 999,
        background: badge.running ? "color-mix(in srgb, var(--accent) 22%, var(--bg-panel))" : "var(--bg-selected)",
        color: "var(--accent)",
        fontSize: 10, lineHeight: 1, fontVariantNumeric: "tabular-nums",
        fontWeight: badge.running ? 600 : undefined,
        ...(mobile ? { position: "absolute", top: 3, right: 3, minWidth: 13, height: 13, padding: "0 3px", fontSize: 9 } : {}),
      }}
    >
      {badge.running && (
        <svg
          className="sidebar-spin"
          viewBox="0 0 24 24" fill="none" aria-hidden="true"
          style={{ position: "absolute", top: -3, left: -3, width: "calc(100% + 6px)", height: "calc(100% + 6px)", pointerEvents: "none" }}
        >
          <circle cx="12" cy="12" r="11" stroke="currentColor" strokeWidth="2" opacity="0.22" />
          <path d="M23 12a11 11 0 0 0-11-11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}
      {badge.count}
    </span>
  );

  // The Agents switcher's button. A narrow phone shows it left of the More button instead of
  // folding it into that menu: the bar has the room, and the badge stays in sight.
  const renderAgentsButton = (mobile: boolean) => (
    <button
      type="button"
      className="main-toolbar-action"
      // On a narrow phone it sits outside the More menu, so it leaves that menu as it is.
      onClick={(event) => toggleTopPanel(anchoredSpec("agents", AGENT_PANEL_WIDTH, event.currentTarget), mobile && !isNarrowMobile)}
      disabled={!activeSessionFamily}
      title={agentsButtonLabel}
      aria-label={agentsButtonLabel}
      aria-haspopup="dialog"
      aria-expanded={barMenu.isOpen("agents")}
      data-bar-menu-trigger="agents"
      style={{
        position: "relative",
        display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
        width: mobile ? TOP_BAR_ICON_BUTTON_SIZE : undefined,
        height: "100%", padding: mobile ? 0 : "0 12px",
        background: barMenu.isOpen("agents") ? "var(--bg-selected)" : "none",
        border: "none",
        borderTop: barMenu.isOpen("agents") ? "2px solid var(--accent)" : "2px solid transparent",
        color: barMenu.isOpen("agents") ? "var(--text)" : activeSessionFamily ? "var(--text-muted)" : "var(--text-dim)",
        cursor: activeSessionFamily ? "pointer" : "not-allowed", opacity: activeSessionFamily ? 1 : 0.45,
        flexShrink: 0, fontSize: 11, whiteSpace: "nowrap",
        transition: "color 0.1s, background 0.1s",
      }}
      data-mobile-toolbar-action={mobile ? "agents" : undefined}
    >
      <svg width={mobile ? 16 : TOOLBAR_ICON_SIZE} height={mobile ? 16 : TOOLBAR_ICON_SIZE} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
      </svg>
      {!mobile && <span data-main-toolbar-label>{translate("agentSwitcher.title")}</span>}
      {agentsBadge && agentsBadge.count > 0 && renderAgentsBadge(agentsBadge, mobile)}
    </button>
  );

  const renderChatToolbarActions = (mobile: boolean) => {
    if (!mobile && !showChat) return null;
    return (
      <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
        {(() => {
          // 上下文压缩后当前消息可能不再包含 user 消息，需同时参考会话文件的消息总数。
          const hasMessages = Boolean(
            selectedSession
            && ((sessionStats?.userMessages ?? 0) > 0 || selectedSession.messageCount > 0),
          );
          const disabledReason = !selectedSession
            ? translate("title.unsaved")
            : selectedSession.transient
              ? translate("title.unsaved")
              : !hasMessages
                ? translate("title.noMessages")
                : null;
          return (
            <SessionMenu
              sessionId={selectedSession?.id ?? null}
              title={selectedSession ? sessionRowTitle(selectedSession) : ""}
              storedName={selectedSession?.name ?? ""}
              canGenerate={hasMessages && !selectedSession?.transient}
              disabledReason={disabledReason}
              prompt={systemPrompt}
              tools={systemTools}
              contextLoading={systemInfoLoading}
              onLoadContext={loadSystemInfo}
              mobile={mobile}
              onTitleChanged={handleSessionTitleChanged}
            />
          );
        })()}
        {!(mobile && isNarrowMobile) && renderAgentsButton(mobile)}
        {sessionHasBranches && (mobile ? (
          <button
            type="button"
            onClick={(event) => toggleTopPanel(anchoredSpec("branches", BRANCH_MENU_WIDTH, event.currentTarget), true)}
            title={translate("i18n.branches")}
            aria-label={translate("i18n.branches")}
            aria-haspopup="dialog"
            aria-expanded={barMenu.isOpen("branches")}
            data-bar-menu-trigger="branches"
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
              background: barMenu.isOpen("branches") ? "var(--bg-selected)" : "none",
              border: "none",
              borderTop: barMenu.isOpen("branches") ? "2px solid var(--accent)" : "2px solid transparent",
              color: barMenu.isOpen("branches") ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer", flexShrink: 0,
            }}
            data-mobile-toolbar-action="branches"
          >
            <svg width={mobile ? 16 : TOOLBAR_ICON_SIZE} height={mobile ? 16 : TOOLBAR_ICON_SIZE} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: branchTree.length > 0 ? "var(--accent)" : "var(--text-dim)" }} aria-hidden="true">
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          </button>
        ) : (
          <BranchNavigator
            tree={branchTree}
            activeLeafId={branchActiveLeafId}
            onLeafChange={handleBranchLeafChange}
            locked={branchSwitchLocked}
            hasSession
          />
        ))}
      </div>
    );
  };

  // The session's title in the bar's free space: with the sidebar hidden its row
  // is off screen, so this is the only place the chat is named. Desktop only, and
  // only while a session shows. It grows into what the cells after it would take.
  const renderTopBarSessionTitle = () => {
    if (isMobile || sidebarOpen || !selectedSession) return null;
    const title = sessionRowTitle(selectedSession);
    return (
      <span style={{ flex: 1, minWidth: 0, alignSelf: "stretch", display: "flex", alignItems: "center", overflow: "hidden" }}>
        <span
          className="top-bar-session-title"
          title={title}
          style={{
            minWidth: 0,
            padding: "0 12px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontSize: 12,
            fontWeight: 500,
            color: "var(--text)",
          }}
        >
          {title}
        </span>
      </span>
    );
  };

  const renderSessionStatsButton = (mobile: boolean) => {
    if (!mobile && (!showChat || (!sessionStats && !contextUsage && !familyUsage?.total))) return null;

    const fallbackMetrics: UsageMetrics | null = fallbackRootSummary ? {
      tokens: fallbackRootSummary.tokens,
      cost: fallbackRootSummary.cost,
      toolCalls: fallbackRootSummary.toolCalls,
      activeMs: fallbackRootSummary.totalActiveMs,
      activeSpans: [],
    } : null;
    const usageTotal = familyUsage?.total ?? fallbackMetrics;
    const tokens = usageTotal?.tokens ?? sessionStats?.tokens;
    const cost = usageTotal?.cost ?? sessionStats?.cost ?? 0;
    const formatCompact = formatCompactCount;
    const costText = formatCostShort(cost);

    const contextColor = contextUsageColor(contextUsage?.percent ?? null);
    let desktopContextText: string | null = null;
    let mobileContextText: string | null = null;
    if (contextUsage?.contextWindow) {
      const percent = contextUsage.percent;
      desktopContextText = percent !== null
        ? `${percent.toFixed(0)}% / ${formatCompact(contextUsage.contextWindow)}`
        : `? / ${formatCompact(contextUsage.contextWindow)}`;
      mobileContextText = percent !== null ? `${percent.toFixed(0)}%` : null;
    }

    const tooltipParts: string[] = [];
    if (tokens) {
      tooltipParts.push(`${translate("session.input")}: ${tokens.input.toLocaleString(locale)}`);
      tooltipParts.push(`${translate("session.output")}: ${tokens.output.toLocaleString(locale)}`);
      tooltipParts.push(`${translate("session.cacheRead")}: ${tokens.cacheRead.toLocaleString(locale)}`);
      tooltipParts.push(`${translate("session.cacheWrite")}: ${tokens.cacheWrite.toLocaleString(locale)}`);
      if (cost > 0) tooltipParts.push(`${translate("session.cost")}: $${cost.toFixed(4)}`);
    }
    if (familyUsage && familyUsage.subagentCount > 0) {
      const scope = (label: string, metrics: UsageMetrics | null) => {
        if (!metrics) return null;
        return `${label}: ${metrics.tokens.total.toLocaleString(locale)} ${translate("session.tokens")}, $${metrics.cost.toFixed(4)}`;
      };
      for (const line of [
        scope(translate("session.current"), familyUsage.root),
        scope(translate("session.subagents"), familyUsage.subagents),
        scope(translate("session.usageTotal"), familyUsage.total),
      ]) {
        if (line) tooltipParts.push(line);
      }
    }
    if (contextUsage?.contextWindow) {
      const percent = contextUsage.percent;
      tooltipParts.push(`${translate("session.context")}: ${percent !== null ? `${percent.toFixed(1)}%` : "?"} / ${contextUsage.contextWindow.toLocaleString(locale)}`);
    }
    const tooltip = tooltipParts.join("  |  ");
    const covered = mobile && isNarrowMobile && mobileToolbarMoreOpen;
    // The collapsed row keeps only what a glance needs: the cache, the bill and
    // the context. Input and output tokens live in the tooltip and the panel.
    const hasMobileValues = Boolean(costText || mobileContextText);

    return (
      <button
        type="button"
        onClick={(event) => toggleTopPanel(sheetSpec("stats", event.currentTarget))}
        disabled={!showChat || covered}
        tabIndex={covered ? -1 : undefined}
        title={tooltip || translate("session.title")}
        aria-label={translate("session.title")}
        aria-haspopup="dialog"
        aria-expanded={barMenu.isOpen("stats")}
        data-bar-menu-trigger="stats"
        aria-hidden={covered ? true : undefined}
        className={mobile ? "mobile-session-stats" : undefined}
        data-mobile-toolbar-stats={mobile ? "true" : undefined}
        style={{
          // The Debug button before it takes the free space (renderDebugButton).
          marginLeft: 0,
          display: "flex", alignItems: "center", justifyContent: "flex-end",
          flex: mobile ? 1 : undefined,
          minWidth: 0,
          gap: mobile ? 7 : 10,
          paddingLeft: mobile ? 6 : 12,
          paddingRight: mobile ? 6 : 12,
          height: "100%",
          overflow: "hidden",
          visibility: covered ? "hidden" : "visible",
          pointerEvents: covered ? "none" : "auto",
          background: barMenu.isOpen("stats") ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: barMenu.isOpen("stats") ? "2px solid var(--accent)" : "2px solid transparent",
          fontSize: 11, color: "var(--text-muted)",
          whiteSpace: "nowrap", cursor: showChat ? "pointer" : "default",
          fontVariantNumeric: "tabular-nums",
          transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => {
          if (showChat && !covered) event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.color = barMenu.isOpen("stats") ? "var(--text)" : "var(--text-muted)";
        }}
      >
        {mobile ? (
          <>
            {costText && (
              <span className="mobile-session-stat-cost" style={{ color: "var(--text)", fontWeight: 500, flexShrink: 0 }}>
                {costText}
              </span>
            )}
            {mobileContextText && (
              <span style={{ color: contextColor, flexShrink: 0 }}>
                {mobileContextText}
              </span>
            )}
            {!hasMobileValues && showChat && (
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", color: "var(--text-dim)" }}>
                {translate("session.title")}
              </span>
            )}
          </>
        ) : (
          <>
            {tokens && tokens.cacheRead > 0 && (
              <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <CacheIcon size={TOOLBAR_ICON_SIZE} />
                {formatCompact(tokens.cacheRead)}
              </span>
            )}
            {costText && (
              <span style={{ display: "flex", alignItems: "center", color: "var(--text)", fontWeight: 500 }}>
                {costText}
              </span>
            )}
            {desktopContextText && (
              <span style={{ display: "flex", alignItems: "center", gap: 4, color: contextColor }}>
                <ContextIcon size={TOOLBAR_ICON_SIZE} />
                {desktopContextText}
              </span>
            )}
          </>
        )}
      </button>
    );
  };

  // The session's artifacts pane, left of Debug: its own panel and state, not
  // the global file panel's. The count says what the session has written.
  const renderArtifactsButton = (mobile: boolean) => {
    if (!showChat || mainView !== "chat") return null;
    const open = artifactsOpen;
    const count = sessionArtifacts.length;
    return (
      <button
        ref={artifactsButtonRef}
        type="button"
        onClick={handleArtifactsToggle}
        title={translate(open ? "artifacts.hide" : "artifacts.show")}
        aria-label={translate(open ? "artifacts.hide" : "artifacts.show")}
        aria-controls="session-artifacts"
        aria-expanded={open}
        data-mobile-toolbar-action={mobile ? "artifacts" : undefined}
        style={{
          position: "relative",
          marginLeft: mobile ? 0 : "auto",
          display: "flex", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)"; }}
      >
        <span style={{ display: "flex", color: open ? "var(--accent)" : "var(--text-dim)" }}>
          <ArtifactsIcon size={mobile ? 16 : TOOLBAR_ICON_SIZE} open={open} />
        </span>
        {count > 0 && (
          <span className="artifacts-button-count" aria-hidden="true">{count > 99 ? "99+" : count}</span>
        )}
      </button>
    );
  };

  // Icon only, right of the chat's actions; on a desktop it takes the bar's free space, so it
  // sits left of the session stats. It only opens or closes its panel: nothing is loaded here.
  const renderDebugButton = (mobile: boolean) => {
    if (!showChat) return null;
    const open = barMenu.isOpen("debug");
    return (
      <button
        ref={debugButtonRef}
        type="button"
        onClick={(event) => toggleTopPanel(sheetSpec("debug", event.currentTarget), mobile)}
        title={translate("debug.title")}
        aria-label={translate("debug.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-bar-menu-trigger="debug"
        style={{
          marginLeft: mobile || (showChat && mainView === "chat") ? 0 : "auto",
          display: "flex", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: open ? "var(--bg-selected)" : "none",
          border: "none",
          borderTop: open ? "2px solid var(--accent)" : "2px solid transparent",
          color: open ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.1s, background 0.1s",
        }}
        onMouseEnter={(event) => {
          event.currentTarget.style.color = "var(--text)";
        }}
        onMouseLeave={(event) => {
          event.currentTarget.style.color = open ? "var(--text)" : "var(--text-muted)";
        }}
        data-mobile-toolbar-action={mobile ? "debug" : undefined}
      >
        <svg width={mobile ? 16 : TOOLBAR_ICON_SIZE} height={mobile ? 16 : TOOLBAR_ICON_SIZE} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: open ? "var(--accent)" : "var(--text-dim)", flexShrink: 0 }} aria-hidden="true">
          <path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1v-1a3 3 0 0 1 6 0v1" />
          <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6zM12 20v-9" />
          <path d="M6.5 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M21 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4" />
        </svg>
      </button>
    );
  };

  // The dock's toggle, left of the session stats on a desktop toolbar. It only
  // opens or closes the pane: every leaf loads its own view.
  const renderDockButton = () => {
    if (!canDock) return null;
    return (
      <button
        type="button"
        onClick={(event) => {
          if (event.detail > 0) shortcuts.showShortcutTip("dock.toggle");
          handleDockToggle();
        }}
        aria-controls="right-dock"
        aria-expanded={dockVisible}
        aria-label={translate(dockVisible ? "dock.hide" : "dock.show")}
        title={shortcutTitle(translate(dockVisible ? "dock.hide" : "dock.show"), shortcuts.keycap("dock.toggle"))}
        aria-keyshortcuts={shortcuts.ariaKeyShortcuts("dock.toggle") || undefined}
        data-dock-toggle="true"
        className="shortcut-badge-host"
        style={{
          marginLeft: !showChat ? "auto" : 0,
          display: "flex", alignItems: "center", justifyContent: "center",
          width: TOP_BAR_ICON_BUTTON_SIZE, height: "100%", padding: 0,
          background: dockVisible ? "var(--bg-selected)" : "none",
          border: "none",
          color: dockVisible ? "var(--text)" : "var(--text-muted)",
          cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
        }}
        onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.color = dockVisible ? "var(--text)" : "var(--text-muted)"; }}
      >
        <DockPanelIcon size={16} />
        <ShortcutBadge commandId="dock.toggle" />
      </button>
    );
  };

  // ── Keyboard shortcut handlers (single registry + dispatcher) ────────────
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [abortAvailable, setAbortAvailable] = useState(() => hasAbortHandler());
  useEffect(() => subscribeAbortHandler(() => setAbortAvailable(hasAbortHandler())), []);
  const [previewCaptureAvailable, setPreviewCaptureAvailable] = useState(false);
  useEffect(() => {
    const sync = () => {
      setPreviewCaptureAvailable(supportsPreviewCapture() && hasActivePreviewCaptureTarget());
    };
    sync();
    return subscribePreviewCaptureTargets(sync);
  }, []);

  const handleShortcutNewSession = useCallback(() => {
    if (!activeCwd) return;
    handleNewSession(`kb-${Date.now()}`, activeCwd);
  }, [activeCwd, handleNewSession]);
  useShortcutCommand("session.new", handleShortcutNewSession, Boolean(activeCwd));

  const handleShortcutOpenProject = useCallback(() => {
    sidebarControlRef.current?.openFolderForNewSession((target) => {
      sidebarControlRef.current?.startNewSessionIn(target);
    }, null);
  }, []);
  useShortcutCommand("project.open", handleShortcutOpenProject, true);

  const handleShortcutQuickOpenSelectSession = useCallback((session: SessionInfo) => {
    handleSelectSession(session);
  }, [handleSelectSession]);
  const handleShortcutQuickOpenSelectFile = useCallback((relativePath: string) => {
    if (!codeRoot) return;
    const root = normalizeFilePathSlashes(codeRoot).replace(/\/+$/, "");
    const absolute = normalizeFilePathSlashes(relativePath.startsWith("/") ? relativePath : `${root}/${relativePath}`);
    openCodeFile(absolute, getFileName(absolute));
  }, [codeRoot, openCodeFile]);
  useShortcutCommand("quick.open", () => setQuickOpenOpen(true), true);

  useShortcutCommand("settings.open", () => openSettingsSection("general"), true);

  useShortcutCommand("view.chat", () => handleMainViewChange("chat"), true);
  useShortcutCommand("view.trace", () => handleMainViewChange("trace"), true);
  useShortcutCommand("view.code", () => handleMainViewChange("code"), true);
  useShortcutCommand("view.git", () => handleMainViewChange("git"), true);
  useShortcutCommand("view.terminal", () => handleMainViewChange("terminal"), true);
  useShortcutCommand("view.preview", () => handleMainViewChange("preview"), true);

  useShortcutCommand("sidebar.toggle", handleSidebarToggle, true);
  useShortcutCommand("dock.toggle", handleDockToggle, canDock);

  const cycleFocusRegion = useCallback((direction: 1 | -1) => {
    const regions = Array.from(document.querySelectorAll<HTMLElement>("[data-focus-region]"))
      .filter((element) => element.getClientRects().length > 0);
    if (regions.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    let index = regions.findIndex((region) => Boolean(active && region.contains(active)));
    if (index === -1) index = direction === 1 ? -1 : 0;
    const next = regions[(index + direction + regions.length) % regions.length];
    const focusable = next.querySelector<HTMLElement>(
      "[data-focus-target], button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
    );
    (focusable ?? next).focus?.();
  }, []);
  useShortcutCommand("focus.next", () => cycleFocusRegion(1), true);
  useShortcutCommand("focus.prev", () => cycleFocusRegion(-1), true);

  useShortcutCommand("chat.abort", () => { fireAbortHandler(); }, abortAvailable);

  const handleFindInView = useCallback(() => {
    if (mainView === "chat" || mainView === "terminal") return;
    const detail = { handled: false };
    window.dispatchEvent(new CustomEvent("pi-star:find-in-view", { detail }));
    if (!detail.handled) setFindOpen(true);
  }, [mainView]);
  useShortcutCommand("find.inView", handleFindInView, mainView !== "chat" && mainView !== "terminal");

  useShortcutCommand("preview.capture", () => {
    captureActivePreviewTarget();
  }, previewCaptureAvailable);

  useShortcutCommand("window.close", () => { window.close(); }, isDesktop());

  return (
    <BarMenuProvider value={barMenu}>
    <style>{`
      .mobile-session-stats {
        container-type: inline-size;
      }
      @container (max-width: 88px) {
        .mobile-session-stat-cost {
          display: none !important;
        }
      }
      @media (max-width: 640px) {
        .sidebar-overlay-backdrop.sidebar-mobile-pending {
          opacity: 0 !important;
          pointer-events: none !important;
        }
        .sidebar-container.sidebar-mobile-pending.sidebar-open {
          transform: translateX(calc(-100% - env(safe-area-inset-left)));
          box-shadow: none;
        }
      }
    `}</style>
    <div style={{
      display: "flex",
      width: "100%",
      height: "var(--app-viewport-height, 100dvh)",
      paddingLeft: "env(safe-area-inset-left)",
      paddingRight: "env(safe-area-inset-right)",
      overflow: "hidden",
      background: "var(--bg)",
    }}>
      {/* Mobile overlay backdrop */}
      <div
        className={`sidebar-overlay-backdrop${mobileSidebarReady ? "" : " sidebar-mobile-pending"}`}
        onClick={() => setSidebarOpen(false)}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 199,
          background: "rgba(0,0,0,0.4)",
          opacity: sidebarOpen ? 1 : 0,
          pointerEvents: sidebarOpen ? "auto" : "none",
          transition: "opacity 0.25s ease",
        }}
      />

      {/* Left sidebar */}
      <div
        ref={sidebarResizer.panelRef}
        id="session-sidebar"
        data-focus-region="sidebar"
        tabIndex={-1}
        inert={dockFullWidth}
        className={`sidebar-container${sidebarOpen ? " sidebar-open" : " sidebar-closed"}${sidebarSettled && !sidebarOpen ? " sidebar-settled" : ""}${mobileSidebarReady ? "" : " sidebar-mobile-pending"}${sidebarResizer.isResizing ? " sidebar-resizing" : ""}`}
        style={{
          "--sidebar-width": `${sidebarResizer.width}px`,
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          paddingTop: "env(safe-area-inset-top)",
          paddingBottom: "env(safe-area-inset-bottom)",
          zIndex: 200,
        } as React.CSSProperties}
      >
        {sidebarContent}
      </div>
      {sidebarOpen && (
        <div
          {...sidebarResizer.separatorProps}
          inert={dockFullWidth}
          aria-controls="session-sidebar"
          className={`panel-resize-handle sidebar-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="sidebar"
          title={`${translate("layout.resizeSidebar")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Center: chat */}
      <div inert={dockFullWidth} style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        {/* Top bar with sidebar toggle */}
        <div ref={topBarRef} style={{ flexShrink: 0, background: "var(--bg-panel)" }}>
        <div
          data-toolbar-tight={tabSlot.tight ? "true" : undefined}
          data-top-bar="true"
          style={{ display: "flex", alignItems: "center", position: "relative", borderBottom: "1px solid var(--border)", height: "calc(36px + env(safe-area-inset-top))", paddingTop: "env(safe-area-inset-top)" }}
        >
          {/* The two groups the centred view switch keeps clear of (see tabSlot). */}
          <div
            ref={topBarLeftRef}
            data-top-bar-group="left"
            style={{
              display: "flex",
              alignItems: "stretch",
              height: "100%",
              flexShrink: 0,
            }}
          >
          <button
            onClick={(event) => {
              if (event.detail > 0) shortcuts.showShortcutTip("sidebar.toggle");
              handleSidebarToggle();
            }}
             title={shortcutTitle(sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show"), shortcuts.keycap("sidebar.toggle"))}
             aria-label={sidebarOpen ? translate("sidebar.hide") : translate("sidebar.show")}
             aria-keyshortcuts={shortcuts.ariaKeyShortcuts("sidebar.toggle") || undefined}
            className="shortcut-badge-host"
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
              background: "none", border: "none",
              color: "var(--text-muted)", cursor: "pointer", flexShrink: 0, transition: "color 0.12s",
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--text)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-muted)"; }}
          >
            {sidebarOpen ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
            <ShortcutBadge commandId="sidebar.toggle" />
          </button>
          {!isMobile && (
            <>
              {/* Where this view works: the project and checkout sit before the
                  actions, so every main view reads left to right. A fresh chat
                  shows the same row above its composer instead. */}
              {projectContext && (mainView !== "chat" || selectedSession) && (
                <div
                  data-top-bar-project="true"
                  style={{
                    display: "flex", alignItems: "center",
                    minWidth: 0, padding: "0 4px 0 8px",
                  }}
                >
                  {projectContextBarNode("inline")}
                </div>
              )}
              {renderProjectTrustWarning(false)}
              {renderChatToolbarActions(false)}
            </>
          )}
          </div>
          {renderTopBarSessionTitle()}
          {!isMobile && (
            <div
              ref={tabSlotRef}
              className="main-view-tabs-slot"
              style={{
                position: "absolute",
                // Centred in the bar, and kept clear of both button groups so a
                // narrow chat (an open dock) never slides it under them.
                left: tabSlot.left,
                top: "env(safe-area-inset-top)",
                bottom: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                zIndex: 6,
                pointerEvents: "none",
              }}
            >
              <div style={{ pointerEvents: "auto", minWidth: 0, flexShrink: 0 }}>
                <MainViewTabs value={mainView} onChange={handleMainViewChange} compact={tabSlot.compact} />
              </div>
            </div>
          )}
          {isMobile && (
            <div
              ref={mobileToolbarRef}
              data-mobile-toolbar="true"
              style={{
                position: "relative",
                display: "flex",
                alignItems: "stretch",
                flex: 1,
                minWidth: 0,
                height: "100%",
              }}
            >
              {isNarrowMobile && renderAgentsButton(true)}
              {isNarrowMobile && (
                <button
                  type="button"
                  onClick={handleMobileToolbarMoreToggle}
                  title={moreControlsLabel}
                  aria-label={moreControlsLabel}
                  aria-controls="mobile-toolbar-actions"
                  aria-expanded={mobileToolbarMoreOpen}
                  data-mobile-toolbar-more="true"
                  style={{
                    position: "relative",
                    zIndex: mobileToolbarMoreOpen ? 21 : undefined,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    width: TOP_BAR_ICON_BUTTON_SIZE, height: TOP_BAR_ICON_BUTTON_SIZE, padding: 0,
                    background: mobileToolbarMoreOpen ? "var(--bg-selected)" : "none",
                    border: "none",
                    color: mobileToolbarMoreOpen ? "var(--text)" : "var(--text-muted)",
                    cursor: "pointer", flexShrink: 0, transition: "color 0.12s, background 0.12s",
                  }}
                >
                  {mobileToolbarMoreOpen ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <line x1="5" y1="5" x2="19" y2="19" /><line x1="19" y1="5" x2="5" y2="19" />
                    </svg>
                  ) : (
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" />
                    </svg>
                  )}
                </button>
              )}
              <div
                className="main-view-tabs-mobile"
                style={{ display: "flex", alignItems: "center", flexShrink: 0, padding: "0 4px" }}
              >
                <MainViewTabs compact iconSize={16} value={mainView} onChange={handleMainViewChange} />
              </div>
              {!isNarrowMobile && renderChatToolbarActions(true)}
              {!isNarrowMobile && renderArtifactsButton(true)}
              {!isNarrowMobile && renderDebugButton(true)}
              {renderSessionStatsButton(true)}
                  {isNarrowMobile && mobileToolbarMoreOpen && (
                <div
                  id="mobile-toolbar-actions"
                  role="toolbar"
                  aria-label={translate("chat.moreControls")}
                  data-mobile-toolbar-actions="true"
                  style={{
                    position: "absolute",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    // Right of the Agents and More buttons, which stay in place.
                    left: `calc(2 * ${TOP_BAR_ICON_BUTTON_SIZE})`,
                    zIndex: 20,
                    display: "flex",
                    alignItems: "stretch",
                    // More buttons than a 320px phone fits (the Debug button made seven): scroll, never clip.
                    overflowX: "auto",
                    overflowY: "hidden",
                    scrollbarWidth: "none",
                    background: "color-mix(in srgb, var(--bg-panel) 94%, var(--bg))",
                    boxShadow: "4px 0 18px rgba(0,0,0,0.12)",
                    backdropFilter: "blur(10px)",
                  }}
                >
                  {renderChatToolbarActions(true)}
                  {renderArtifactsButton(true)}
                  {renderDebugButton(true)}
                </div>
              )}
            </div>
          )}
          <div
            ref={topBarRightRef}
            data-top-bar-group="right"
            style={{
              display: "flex",
              alignItems: "stretch",
              height: "100%",
              marginLeft: "auto",
              flexShrink: 0,
            }}
          >
          {!isMobile && (
            <>
              {renderArtifactsButton(false)}
              {renderDebugButton(false)}
              {renderSessionStatsButton(false)}
            </>
          )}
          {!isMobile && renderDockButton()}
          </div>
          {/* The bar's menus, in one stack: at most one of these draws at a time,
              and each wears the same frame, header and dismissal (BarMenu). */}
          <BarMenu id="agents" title={translate("agentSwitcher.title")}>
            {activeSessionFamily && selectedSession && (

                <AgentSessionPanel
                  rootSession={activeSessionFamily.root}
                  subagents={activeSessionFamily.subagents}
                  selectedSessionId={selectedSession.id}
                  runningSessionIds={runningSessionIds}
                  onSelectSession={handleSelectSession}
                  openSubagentSessionId={subagentDialog?.sessionId ?? null}
                  onToggleSubagentSession={handleToggleSubagent}
                  onDeleteSubagent={handleDeleteSubagent}
                  usage={familyBySession}
                  familyUsage={familyUsage}
                />
            )}
          </BarMenu>
          <BarMenu id="stats" title={translate("session.title")}>
                <div style={{ padding: "12px 14px" }}>
                  {sessionStats ? (() => {
                    const fallbackMetrics: UsageMetrics = {
                      tokens: sessionStats.tokens,
                      cost: sessionStats.cost ?? 0,
                      toolCalls: sessionStats.toolCalls,
                      activeMs: sessionStats.totalActiveMs ?? 0,
                      activeSpans: [],
                    };
                    const usageRoot = familyUsage?.root ?? fallbackMetrics;
                    const usageSubagents = familyUsage?.subagents ?? null;
                    const usageTotal = familyUsage?.total ?? fallbackMetrics;
                    const hasSubagentUsage = (familyUsage?.subagentCount ?? 0) > 0;
                    const ws = selectedSession;
                    // A fork links back to its origin while that session still exists.
                    const forkOriginId = ws?.relation?.kind === "fork" ? ws.relation.originSessionId : undefined;
                    const forkParent = forkOriginId ? sessionCatalog.find((entry) => entry.id === forkOriginId) : undefined;
                    const sessionRows: { label: string; value: string; copyField: SessionCopyField | null; onOpen?: () => void }[] = [
                       ...(sessionStats.sessionName ? [{ label: translate("session.name"), value: sessionStats.sessionName, copyField: null }] : []),
                       { label: translate("session.file"), value: sessionStats.sessionFile ?? translate("session.inMemory"), copyField: "file" as const },
                       { label: translate("session.id"), value: sessionStats.sessionId, copyField: "id" as const },
                       ...(forkParent ? [{ label: translate("session.forkedFrom"), value: sessionTitle(forkParent), copyField: null, onOpen: () => handleSelectSession(forkParent) }] : []),
                    ];
                    const projectRows = [
                      ...(ws ? [{ label: translate("session.projectDir"), value: ws.projectRoot ?? ws.cwd, copyField: "projectDir" as const }] : []),
                      ...(ws?.branch ? [{ label: translate("session.gitBranch"), value: ws.branch, copyField: "gitBranch" as const }] : []),
                      ...(ws?.isWorktree ? [{ label: translate("session.gitWorktree"), value: ws.cwd, copyField: "gitWorktree" as const }] : []),
                    ];
                    const messageRows = [
                       [translate("session.user"), sessionStats.userMessages.toLocaleString(locale)],
                       [translate("session.assistant"), sessionStats.assistantMessages.toLocaleString(locale)],
                       [translate("session.toolCalls"), sessionStats.toolCalls.toLocaleString(locale)],
                       [translate("session.toolResults"), sessionStats.toolResults.toLocaleString(locale)],
                       [translate("session.total"), sessionStats.totalMessages.toLocaleString(locale)],
                    ];
                    const tokenRows = [
                       [translate("session.input"), usageTotal.tokens.input.toLocaleString(locale)],
                       [translate("session.output"), usageTotal.tokens.output.toLocaleString(locale)],
                       ...(usageTotal.tokens.cacheRead > 0 ? [[translate("session.cacheRead"), usageTotal.tokens.cacheRead.toLocaleString(locale)]] : []),
                       ...(usageTotal.tokens.cacheWrite > 0 ? [[translate("session.cacheWrite"), usageTotal.tokens.cacheWrite.toLocaleString(locale)]] : []),
                       [translate("session.total"), usageTotal.tokens.total.toLocaleString(locale)],
                    ];
                    const ctx = contextUsage ?? sessionStats.contextUsage;
                    const hitRate = cacheHitRate(usageTotal.tokens);
                    const extraTokenRows = [
                       ...(ctx?.contextWindow ? [[translate("session.context"), `${ctx.percent !== null ? `${ctx.percent.toFixed(1)}%` : "?"} / ${formatCompactCount(ctx.contextWindow)}`]] : []),
                       // Cache hit rate = cache reads / (input + cache writes + cache reads) — the denominator covers all input-class tokens.
                       ...(hitRate !== null
                         ? [[translate("session.cacheHitRate"), `${hitRate.toFixed(1)}%`]]
                         : []),
                    ];
                    const usageScopes: { label: string; metrics: UsageMetrics }[] = hasSubagentUsage
                      ? [
                          { label: translate("session.current"), metrics: usageRoot },
                          ...(usageSubagents ? [{ label: translate("session.subagents"), metrics: usageSubagents }] : []),
                          { label: translate("session.usageTotal"), metrics: usageTotal },
                        ]
                      : [{ label: translate("session.current"), metrics: usageTotal }];
                    const section = (
                      title: string,
                      sectionRows: string[][],
                      valueAlign: "left" | "right" = "left",
                      compact = false,
                    ) => (
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{title}</div>
                          <div style={{
                            display: "grid",
                            gridTemplateColumns: compact ? "max-content max-content" : "auto minmax(0, 1fr)",
                            columnGap: compact ? 14 : 12,
                            rowGap: 4,
                            justifyContent: compact ? "start" : undefined,
                          }}>
                            {sectionRows.map(([label, value]) => (
                              <div key={`${title}:${label}`} style={{ display: "contents" }}>
                                <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{label}</div>
                                <div style={{
                                  color: "var(--text-muted)",
                                  minWidth: 0,
                                  overflowWrap: compact ? "normal" : "anywhere",
                                  textAlign: valueAlign,
                                  whiteSpace: valueAlign === "right" ? "nowrap" : "normal",
                                }}>{value}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    const copyTitleKey: Record<SessionCopyField, MessageKey> = {
                      file: "session.copyFile",
                      id: "session.copyId",
                      projectDir: "session.copyProjectDir",
                      gitBranch: "session.copyGitBranch",
                      gitWorktree: "session.copyGitWorktree",
                    };
                    const copyButton = (field: SessionCopyField, value: string) => {
                      const copied = copiedSessionField === field;
                      return (
                        <button
                          type="button"
                          title={copied ? translate("session.copied") : translate(copyTitleKey[field])}
                          onClick={() => handleCopySessionField(field, value)}
                          style={{
                            alignSelf: "start",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            width: 22,
                            height: 22,
                            marginTop: -2,
                            color: copied ? "var(--accent)" : "var(--text-dim)",
                            background: "transparent",
                            border: "1px solid var(--border)",
                            borderRadius: 4,
                            cursor: "pointer",
                            flex: "0 0 auto",
                            transition: "color 0.12s, border-color 0.12s, background 0.12s",
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.color = "var(--accent)";
                            e.currentTarget.style.borderColor = "var(--accent)";
                            e.currentTarget.style.background = "var(--bg-hover)";
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.color = copied ? "var(--accent)" : "var(--text-dim)";
                            e.currentTarget.style.borderColor = "var(--border)";
                            e.currentTarget.style.background = "transparent";
                          }}
                        >
                          {copied ? (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          ) : (
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          )}
                        </button>
                      );
                    };
                    // The shell's header already names this panel: its own first
                    // block needs no second title.
                    const sessionInfoSection = (
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
                          {sessionRows.map((row) => (
                            <div key={`session-info:${row.label}`} style={{ display: "contents" }}>
                              <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
                              {row.onOpen ? (
                                <button type="button" className="session-info-link" onClick={row.onOpen}>
                                  {row.value}
                                </button>
                              ) : (
                                <div style={{
                                  color: "var(--text-muted)",
                                  minWidth: 0,
                                  overflowWrap: "anywhere",
                                  wordBreak: "break-word",
                                  whiteSpace: "normal",
                                }}>{row.value}</div>
                              )}
                              <div>{row.copyField ? copyButton(row.copyField, row.value) : null}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                    const projectInfoSection = projectRows.length > 0 ? (
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.projectSection")}</div>
                        <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", columnGap: 12, rowGap: 8, alignItems: "start" }}>
                          {projectRows.map((row) => (
                            <div key={`project-info:${row.label}`} style={{ display: "contents" }}>
                              <div style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{row.label}</div>
                              <div style={{
                                color: "var(--text-muted)",
                                minWidth: 0,
                                overflowWrap: "anywhere",
                                wordBreak: "break-word",
                                whiteSpace: "normal",
                              }}>{row.value}</div>
                              <div>{row.copyField ? copyButton(row.copyField, row.value) : null}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null;

                    return (
                      <div style={{
                        display: "grid",
                        gridTemplateColumns: isMobile
                          ? "1fr"
                          : "minmax(360px, 1.7fr) minmax(140px, 0.55fr) minmax(190px, 0.75fr)",
                        gap: isMobile ? 16 : 24,
                        fontSize: 12,
                        lineHeight: 1.5,
                        fontFamily: "var(--font-mono)",
                      }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: isMobile ? 16 : 20 }}>
                          {sessionInfoSection}
                          {projectInfoSection}
                        </div>
                         {section(translate("session.messages"), messageRows)}
                         <div style={{ minWidth: 0 }}>
                           <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text)", marginBottom: 6 }}>{translate("session.tokens")}</div>
                           <div style={{ display: "grid", gap: 10 }}>
                             {usageScopes.map(({ label, metrics }) => (
                               <div key={`usage-scope:${label}`}>
                                 <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text)", marginBottom: 3 }}>{label}</div>
                                 <div style={{
                                   display: "grid",
                                   gridTemplateColumns: "max-content max-content",
                                   columnGap: 14,
                                   rowGap: 2,
                                   justifyContent: "start",
                                   color: "var(--text-muted)",
                                   fontVariantNumeric: "tabular-nums",
                                 }}>
                                   <div>{translate("session.tokens")}</div>
                                   <div>{formatCompactCount(metrics.tokens.total)}</div>
                                   <div>{translate("session.cost")}</div>
                                   <div>${metrics.cost.toFixed(4)}</div>
                                   <div>{translate("session.totalActive")}</div>
                                   <div>{formatActiveDuration(metrics.activeMs)}</div>
                                   <div>{translate("session.toolCalls")}</div>
                                   <div>{metrics.toolCalls.toLocaleString(locale)}</div>
                                 </div>
                               </div>
                             ))}
                           </div>
                           <div style={{ marginTop: 10 }}>
                             {section(`${translate("session.usageTotal")} · ${translate("session.tokens")}`, [...tokenRows, ...extraTokenRows], "right", true)}
                           </div>
                         </div>
                      </div>
                    );
                  })() : (
                    <div style={{ fontSize: 12, color: "var(--text-muted)", fontStyle: "italic" }}>
                       {translate("session.load")}
                    </div>
                  )}
                </div>
          </BarMenu>
          <BarMenu id="branches" title={translate("i18n.branches")}>
            <BranchTreeMenuContent
              tree={branchTree}
              activeLeafId={branchActiveLeafId}
              onLeafChange={handleBranchLeafChange}
              hasSession={showChat}
              locked={branchSwitchLocked}
              labels={branchLabels}
            />
          </BarMenu>
          <BarMenu id="debug" title={translate("debug.title")}>

                <Suspense fallback={null}>
                  <DebugPanelBoundary fallback={translate("debug.failed")}>
                    <DebugPanel
                      readerRef={debugSnapshotReaderRef}
                      selectedSessionId={selectedSession?.id ?? null}
                      sessions={sessionsWithSelection}
                      onClose={closeDebugPanel}
                    />
                  </DebugPanelBoundary>
                </Suspense>
          </BarMenu>
        </div>
        {isMobile && renderProjectTrustWarning(true)}
        </div>

        {/* Chat content */}
        <div data-focus-region="content" tabIndex={-1} {...sessionSwipe} style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          {/* The chat stays laid out while another main view covers it: `display: none`
              collapses the transcript's skipped rows, and re-laying them out on the
              way back moved the reader's scroll position. `visibility` keeps the
              scroll offset and lets the list come back exactly where it was. */}
          <div
            aria-hidden={mainView !== "chat"}
            inert={mainView !== "chat"}
            style={{
              display: "flex",
              flexDirection: "column",
              height: "100%",
              minHeight: 0,
              minWidth: 0,
              ...(mainView === "chat"
                ? null
                : { position: "absolute" as const, inset: 0, visibility: "hidden" as const, pointerEvents: "none" as const }),
            }}
          >
          {showChat ? (
            <div style={{ display: "flex", flex: 1, minHeight: 0, minWidth: 0 }}>
              {artifactsOpen && mainView === "chat" && artifactsOverlay && (
                <div className="artifacts-overlay-backdrop" aria-hidden="true" onClick={closeArtifacts} />
              )}
              <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
                <ChatWindow
                  key={sessionKey}
                  active={mainView === "chat"}
              session={selectedSession}
              searchTarget={searchTarget?.sessionId === selectedSession?.id ? searchTarget : null}
              onSearchTargetHandled={handleSearchTargetHandled}
              initialScrollPosition={selectedSession ? sessionScrollPositionsRef.current.get(selectedSession.id) ?? null : null}
              onScrollPositionChange={handleSessionScrollPositionChange}
              sessionRunning={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
              newSessionCwd={effectiveNewSessionCwd}
              newSessionDraftKey={newSessionDraftKey}
              newSessionContextBar={newSessionContextBar}
              initialNewSessionChoices={selectedSession === null ? carriedNewSessionChoices : null}
              onNewSessionChoicesChange={handleNewSessionChoicesChange}
              onAgentEnd={handleAgentEnd}
              onToolEnd={handleToolEnd}
              onAttentionNeeded={handleAttentionNeeded}
              onSessionCreated={handleSessionCreated}
              onSessionForked={handleSessionForked}
              onSessionEnded={handleSessionEnded}
              modelsRefreshKey={modelsRefreshKey}
              chatInputRef={chatInputRef}
              onBranchDataChange={handleBranchDataChange}
              onSystemPromptChange={handleSystemPromptChange}
              onSystemToolsChange={handleSystemToolsChange}
              onSystemInfoLoaderChange={handleSystemInfoLoaderChange}
              onDebugSnapshotReaderChange={handleDebugSnapshotReaderChange}
              onSessionStatsChange={handleSessionStatsChange}
              onSessionStatsPanelOpen={openSessionStatsPanel}
              onOpenSettings={openSettingsSection}
              onContextUsageChange={handleContextUsageChange}
              familyUsage={familyUsage}
                  onOpenFile={handleOpenArtifactFile}
                  onOpenTurnFile={handleOpenTurnFile}
                  onOpenArtifacts={openArtifactsPane}
                  onOpenSession={handleOpenQuotedSession}
                  sessionChoices={sessionChoices}
                  missingWrittenPaths={missingArtifactPaths}
                  onArtifactsChange={handleArtifactsChange}
                  onFilesUploaded={handleExplorerRefresh}
              onOpenSubagent={openSubagentDialog}
              subagentStatuses={subagentStatuses}
              subagentChildren={subagentChildren}
              onAskInNewChat={handleAskInNewChat}
              quoteSelectionEnabled={quoteSelectionEnabled}
              initialPrompt={pendingQuotePrompt?.sessionId === selectedSession?.id ? pendingQuotePrompt?.text : undefined}
              onInitialPromptConsumed={() => setPendingQuotePrompt(null)}
              soundEnabled={soundEnabled}
              onSoundToggle={onSoundToggle}
              playDoneSound={playDoneSound}
              unlockAudio={unlockAudio}
                  holdAudio={holdAudio}
                />
              </div>
              {artifactsOpen && (
                <>
                  {!artifactsOverlay && (
                    <div
                      {...artifactsResizer.separatorProps}
                      aria-controls="session-artifacts"
                      className={`panel-resize-handle artifacts-resize-handle${artifactsResizer.isResizing ? " is-resizing" : ""}`}
                      data-resize-handle="artifacts"
                      title={`${translate("artifacts.resize")}: ${translate("layout.resizeHint")}`}
                    />
                  )}
                  <SessionArtifactsPane
                    ref={artifactsResizer.panelRef}
                    sessionId={selectedSession?.id ?? null}
                    cwd={artifactsCwd}
                    artifacts={sessionArtifacts}
                    missingPaths={missingArtifactPaths}
                    scanning={artifactsScanning}
                    pane={artifactPane}
                    overlay={artifactsOverlay}
                    onChange={(next) => updateArtifactPane(() => next)}
                    onOpenFile={handleOpenArtifactFile}
                    onOpenInCode={handleOpenArtifactInCode}
                    onOpenCodeView={handleOpenArtifactsCodeView}
                    onViewerStateChange={handleArtifactViewerStateChange}
                    onClose={closeArtifacts}
                    onAtMention={handleAtMention}
                    onMentionLines={handleFileLineMention}
                    style={{ "--artifacts-width": `${artifactsResizer.width}px` } as React.CSSProperties}
                  />
                </>
              )}
            </div>
          ) : initialCwdStatus === "validating" ? (
            <div
              role="status"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "var(--text)" }}>{translate("workspace.opening")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
            </div>
          ) : initialCwdStatus === "error" ? (
            <div
              role="alert"
              style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, color: "var(--text-muted)", textAlign: "center" }}
            >
               <div style={{ fontSize: 14, color: "var(--danger)" }}>{translate("workspace.unable")}</div>
              <div style={{ maxWidth: "min(720px, 100%)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)", fontSize: 12 }}>
                {initialNavigation.requestedCwd}
              </div>
              <div style={{ maxWidth: 720, fontSize: 12 }}>{initialCwdError}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <button type="button" onClick={retryInitialWorkspace} style={{ padding: "6px 12px", borderRadius: 7, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer" }}>
                  {translate("common.retry")}
                </button>
                <button type="button" onClick={dismissInitialWorkspace} style={{ padding: "6px 12px", borderRadius: 7, border: "1px solid var(--border)", background: "transparent", color: "var(--text-muted)", cursor: "pointer" }}>
                  {translate("workspace.selectProject")}
                </button>
              </div>
            </div>
          ) : showPlaceholder ? (
            activeCwd ? (
              <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 15 }}>
                 {translate("workspace.selectSession")}
              </div>
            ) : noModelsAvailable ? (
              <div className="model-onboarding-page">
                <ModelOnboarding onOpenModels={() => openSettingsSection("models", { modelsView: "add" })} />
              </div>
            ) : (
              <div style={{ position: "absolute", top: 12, left: 12, display: "flex", alignItems: "flex-start", gap: 8, userSelect: "none", pointerEvents: "none" }}>
                <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.7, flexShrink: 0 }}>
                  <line x1="20" y1="12" x2="4" y2="12" /><polyline points="10 6 4 12 10 18" />
                </svg>
                <div>
                   <div style={{ fontSize: 18, fontWeight: 600, color: "var(--text)", marginBottom: 8 }}>{translate("workspace.getStarted")}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.8 }}>
                     {translate("workspace.selectProject")}
                  </div>
                </div>
              </div>
            )
          ) : null}
          </div>
          {traceMounted && (
            <div style={{ display: mainView === "trace" ? "flex" : "none", height: "100%", minHeight: 0, minWidth: 0 }}>
              <TraceView
                sessionId={selectedSession?.id ?? null}
                running={Boolean(selectedSession && runningSessionIds.has(selectedSession.id))}
                tools={systemTools}
                isMobile={isMobile}
                active={mainView === "trace"}
                // The session's own fingerprint, refreshed with the catalog row
                // on every list reload: the trace reloads when the log grows
                // rather than only while a run is in flight.
                revision={
                  selectedSession
                    ? `${selectedSession.modified}:${selectedSession.messageCount}`
                    : ""
                }
              />
            </div>
          )}
          {codeMounted && (
            <div style={{ display: mainView === "code" ? "flex" : "none", height: "100%", minHeight: 0 }}>
              <CodeWorkspace
                root={codeRoot}
                projectKey={codeProjectIdentity ?? null}
                projectName={codeRoot ? getFileName(codeRoot) || codeRoot : null}
                state={codeWorkspace}
                active={mainView === "code"}
                isMobile={isMobile}
                refreshKey={explorerRefreshKey}
                onOpenFile={openCodeFile}
                onChange={updateCodeWorkspace}
                onAtMention={handleAtMention}
                onMentionLines={handleFileLineMention}
                onPathMoved={handlePathMoved}
              />
            </div>
          )}
          {gitMounted && (
            <div style={{ display: mainView === "git" ? "flex" : "none", width: "100%", height: "100%", minWidth: 0, minHeight: 0, flex: 1 }}>
              <GitWorkspace
                projectRoot={gitProjectRoot ?? null}
                state={gitWorkspace}
                active={mainView === "git"}
                isMobile={isMobile}
                onChange={updateGitWorkspace}
              />
            </div>
          )}
          {terminalMounted && (
            <div style={{ display: mainView === "terminal" ? "flex" : "none", width: "100%", height: "100%", minWidth: 0, minHeight: 0, flex: 1 }}>
              <TerminalWorkspace
                projectRoot={gitProjectRoot ?? null}
                defaultCwd={terminalDefaultCwd ?? null}
                state={terminalWorkspace}
                active={mainView === "terminal"}
                isMobile={isMobile}
                onChange={updateTerminalWorkspace}
                recentTasks={gitProjectRoot ? recentTasks[gitProjectRoot] : undefined}
                onRememberTask={gitProjectRoot ? (task) => rememberTask(gitProjectRoot, task) : undefined}
              />
            </div>
          )}
          {previewMounted && (
            <div style={{ display: mainView === "preview" ? "flex" : "none", width: "100%", height: "100%", minWidth: 0, minHeight: 0, flex: 1 }}>
              <PreviewWorkspace
                root={gitProjectRoot ?? null}
                projectKey={activeProjectKey ?? codeProjectIdentity ?? null}
                state={previewWorkspace}
                active={mainView === "preview"}
                isMobile={isMobile}
                captureHost="main"
                onChange={updatePreviewWorkspace}
                onOpenFile={handleLogOpenFile}
                onOpenPreview={handleLogOpenPreview}
                onAttachImages={attachImagesToChat}
              />
            </div>
          )}
        </div>
      </div>

      {dockVisible && dockContext && dockState && (
        <div
          {...dockResizer.separatorProps}
          inert={dockFullWidth}
          aria-controls="right-dock"
          className={`panel-resize-handle dock-resize-handle${dockResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-handle="right-dock"
          title={`${translate("dock.resize")}: ${translate("layout.resizeHint")}`}
        />
      )}

      {/* Right dock: a project's own Code/Diff/Terminal views, side by side. */}
      {dockVisible && dockContext && dockState && (
        <RightDock
          ref={dockResizer.panelRef}
          context={dockContext}
          state={dockState}
          // Rendered only when visible, so its leaves are live whenever they exist.
          active
          isMobile={isMobile}
          codeRoot={codeRoot}
          gitRoot={gitProjectRoot}
          defaultCwd={terminalDefaultCwd}
          projectName={codeRoot ? getFileName(codeRoot) || codeRoot : null}
          projectContextNode={dockProjectContext}
          refreshKey={explorerRefreshKey}
          expanded={dockExpanded}
          onChange={updateDockState}
          onToggleExpanded={handleDockExpandToggle}
          onClose={() => setDockOpen(false)}
          onAtMention={handleAtMention}
          onMentionLines={handleFileLineMention}
          onOpenFile={handleLogOpenFile}
          onOpenPreview={handleLogOpenPreview}
          onAttachImages={attachImagesToChat}
          style={{ "--dock-width": `${dockResizer.width}px` } as React.CSSProperties}
        />
      )}
    </div>
    {subagentDialog && (() => {
      const dialogSession = sessionsWithSelection.find((session) => session.id === subagentDialog.sessionId);
      return (
      <SubagentDialog
        sessionId={subagentDialog.sessionId}
        label={subagentDialog.label}
        running={dialogSession ? isRunningSubagent(dialogSession, runningSessionIds) : runningSessionIds.has(subagentDialog.sessionId)}
        onClose={closeSubagentDialog}
        onOpenFile={(filePath, target) => {
          handleOpenArtifactFile(filePath, target, subagentDialog.sessionId);
          closeSubagentDialog();
        }}
        onOpenSubagent={openSubagentDialog}
      />
      );
    })()}
    <QuickOpen
      open={quickOpenOpen}
      onClose={() => setQuickOpenOpen(false)}
      sessions={sessionsWithSelection}
      cwd={codeRoot}
      preferFiles={mainView !== "chat"}
      onSelectSession={handleShortcutQuickOpenSelectSession}
      onSelectFile={handleShortcutQuickOpenSelectFile}
    />
    <FindBar open={findOpen} onClose={() => setFindOpen(false)} />
    {settingsSection && (
      <Suspense fallback={null}>
      <SettingsPanel
        cwd={projectTrustCwd}
        sessionId={selectedSession?.id ?? null}
        initialSection={settingsSection}
        modelsInitialView={settingsModelsView ?? undefined}
        openAtHome={settingsOpenAtHome}
        quoteSelectionEnabled={quoteSelectionEnabled}
        onQuoteSelectionChange={handleQuoteSelectionChange}
        onClose={() => {
          setSettingsSection(null);
          setSettingsModelsView(null);
          setModelsRefreshKey((key) => key + 1);
        }}
        onSessionReloaded={() => setSessionKey((key) => key + 1)}
        projectTrust={projectTrust}
        onOpenTrustDialog={openProjectTrustDialog}
        onProjectTrustChanged={handleProjectTrustChanged}
      />
      </Suspense>
    )}
    {/* After Settings, so it opens above it (z-index 1100 over 1000) when Settings › MCP asks for it. */}
    {projectTrustDialogOpen && projectTrustCwd && (
      <Suspense fallback={null}>
      <ProjectTrustDialog
        cwd={projectTrustCwd}
        busy={projectTrustBusy}
        error={projectTrustError}
        onCancel={() => {
          if (!projectTrustBusy) setProjectTrustDialogOpen(false);
        }}
        onConfirm={() => void handleTrustProject()}
        onStatus={setProjectTrust}
      />
      </Suspense>
    )}
    {projectSettingsTarget && (
      <Suspense fallback={null}>
        <ProjectSettingsDialog
          key={projectSettingsTarget.key}
          projectKey={projectSettingsTarget.key}
          root={projectSettingsTarget.root}
          name={projectNameOfSettings(projectSettings, projectSettingsTarget.key) ?? ""}
          hasCustomName={projectNameOfSettings(projectSettings, projectSettingsTarget.key) !== undefined}
          color={projectColorOfSettings(projectSettings, projectSettingsTarget.key)}
          onPatch={patchProjectSettings}
          onClose={() => setProjectSettingsTarget(null)}
        />
      </Suspense>
    )}
    </BarMenuProvider>
  );
}
