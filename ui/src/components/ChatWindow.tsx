"use client";
import { registerAbortHandler } from "@/hooks/useKeyboardShortcuts";
import Image from "next/image";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import type { AgentMessage, AssistantContentBlock, AssistantMessage, BashExecutionMessage, BlockingExtensionUiRequest, ExtensionUiRequest, SessionInfo, SessionTreeNode, SubagentSessionStatus, ToolResultMessage } from "@/lib/types";
import { normalizeCustomPanelLines, stripAnsi } from "@/lib/ansi";
import { splitNoticeText } from "@/lib/notice-text";
import { EXTENSION_DIALOG_BASE_WIDTH, fitExtensionDialogWidth } from "@/lib/extension-dialog-fit";
import { asBracketedPaste, toTerminalKeyData } from "@/lib/terminal-input";
import { collapsesProcessDetails, countToolCallBlocks, getDisplayableAssistantBlocks, hasAssistantAnswer, isHiddenCustomMessage, isHiddenMessage, isMessageGroupAnchor, splitFinalAssistantBlocks } from "@/lib/message-display";
import { extractTurnWrittenFiles, type WrittenFile } from "@/lib/turn-written-files";
import { collectSessionArtifacts, type SessionArtifact } from "@/lib/session-artifacts";
import type { CheckpointDiffSource } from "@/lib/git-types";
import { getFinalAnswerViews, keepWrittenFiles, type FinalAnswerViews } from "@/lib/turn-views";
import { formatTurnDuration, getTurnDurationMs } from "@/lib/turn-duration";
import { migrateProcessFold, processFoldKey, recallProcessFold, recallProcessFoldOpenForm, rememberProcessFold, turnGroupEntryId, type ProcessFoldOpenForm, type ProcessFoldState } from "@/lib/process-fold";
import { userMessageKey } from "@/lib/prompt-recovery";
import { isHiddenRelation } from "@/lib/session-family";
import {
  collectDroppedItems,
  dropMentionText,
  MAX_UPLOAD_TOTAL_BYTES,
  splitDroppedItems,
  summarizeNames,
  uploadFiles,
  uploadTotalBytes,
  type DroppedItem,
} from "@/lib/file-upload-client";
import { MessageView } from "./MessageView";
import { TurnArtifacts } from "./TurnChanges";
import { CloseIcon, SpinnerIcon } from "./SidebarIcons";
import { MarkdownBody } from "./MarkdownBody";
import { ChatInput, type ChatInputHandle, type SessionChoice } from "./ChatInput";
import { ModelOnboarding } from "./ModelOnboarding";
import { ChatMinimap, useMessageRefs } from "./ChatMinimap";
import { EntryLabelMark } from "./EntryLabel";
import { labelsByMessage, type EntryLabels } from "@/lib/entry-labels";
import { newSessionModelView } from "@/lib/model-onboarding";
import { DirectoryPicker } from "./DirectoryPicker";
import { QuoteSelectionPopover } from "./QuoteSelectionPopover";
import { ExtensionStatusBar } from "./ExtensionStatusBar";
import { AnsiText } from "./AnsiText";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import { phaseLabel } from "@/lib/chat-phase-label";
import { useAgentSession, type AgentEndInfo, type NewSessionChoices, type NoticeItem } from "@/hooks/useAgentSession";
import { selectHasStreamingContent, selectHasStreamingProcessContent, selectIsStreaming, selectStreamingMessage, useStreamingSelector } from "@/hooks/useStreamingSelector";
import type { StreamingStore } from "@/lib/streaming-message";
import { useDragDrop } from "@/hooks/useDragDrop";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useScrollbarVisibility } from "@/hooks/useScrollbarVisibility";
import { useSkipOffscreenRows } from "@/hooks/useSkipOffscreenRows";
import type { FileLinkTarget } from "@/lib/file-links";
import type { SubagentChildSummary } from "@/lib/types";
import type { SessionStatsInfo } from "@/lib/pi-types";
import type { FamilyUsage } from "@/lib/session-stats";
import type { DebugClientSession } from "@/lib/debug-types";
import type { AppUpdateResponse } from "@/lib/api-types";
import type { ToolEntry } from "@/lib/tool-presets";
import type { OpenSettingsSection } from "@/lib/settings-navigation";
import { getTranscriptNotices, summarizeCacheMisses, type CacheMissSummary } from "@/lib/transcript-notices";
import { cacheMissSummaryText, TRANSCRIPT_NOTICE_WARNING_COLOR, TranscriptNoticeLines } from "@/components/TranscriptNotices";
import { findChatScrollAnchor, type ChatScrollPosition } from "@/lib/chat-scroll-position";
import {
  captureHistoryAnchor,
  captureScrollDistance,
  getNextVisibleCount,
  getVisibleRenderWindow,
  HISTORY_TURN_PAGE_SIZE,
  isScrollAtTail,
  resolveFoldAnchorScroll,
  resolveHistoryAnchorScroll,
  restoreScrollTop,
  shouldFollowContentResize,
  shouldFollowViewportShrink,
  waitForHistoryPrepend,
  VISIBLE_PAGE_SIZE,
  type HistoryScrollAnchor,
} from "@/lib/chat-lazy-load";

interface Props {
  session: SessionInfo | null;
  searchTarget?: { sessionId: string; entryId: string; blockIndex?: number } | null;
  onSearchTargetHandled?: (target: { sessionId: string; entryId: string }) => void;
  initialScrollPosition?: ChatScrollPosition | null;
  onScrollPositionChange?: (sessionId: string, position: ChatScrollPosition) => void;
  /** False while another main view (Trace, Code…) covers the chat: keep the
   *  list's reading position and leave its lazy-loading alone until it returns. */
  active?: boolean;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  /** Shown above the composer while a fresh composer is still empty: where its session starts. */
  newSessionContextBar?: ReactNode;
  /** A fresh composer's model and reasoning picks, carried from the composer it replaces. */
  initialNewSessionChoices?: NewSessionChoices | null;
  onNewSessionChoicesChange?: (choices: NewSessionChoices) => void;
  onAgentEnd?: (end: AgentEndInfo) => void;
  onToolEnd?: (toolName: string) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  onSessionForked?: (newSessionId: string) => void;
  /** The session ended on the server (deleted elsewhere): leave it for a fresh composer. */
  onSessionEnded?: (sessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean, labels: EntryLabels | undefined) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemToolsChange?: (tools: ToolEntry[] | null) => void;
  onSystemInfoLoaderChange?: (loader: (() => Promise<void>) | null) => void;
  /** Registers the debug panel's read-only reader of this chat's stream and lease. */
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Family usage shared with the top bar, session info and composer vitals. */
  familyUsage?: FamilyUsage | null;
  /** Opens Settings on a section: a bare `/mcp` that pi's built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: OpenSettingsSection;
  onContextUsageChange?: (usage: { percent: number | null; contextWindow: number; tokens: number | null } | null) => void;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** Open one turn's file in the artifacts pane with that turn's checkpoint diff. */
  onOpenTurnFile?: (filePath: string, source: CheckpointDiffSource) => void;
  /** Open the session's artifacts pane from a turn's file block. */
  onOpenArtifacts?: () => void;
  /** Open a session quoted by a `#` reference. */
  onOpenSession?: (sessionId: string) => void;
  /** Sessions the composer's `#` picker offers, newest first. */
  sessionChoices?: SessionChoice[];
  /** Written files whose file no longer exists; their chat pills are marked. */
  missingWrittenPaths?: ReadonlySet<string>;
  /** The files this session's transcript in hand wrote, for the artifacts pane. */
  onArtifactsChange?: (artifacts: SessionArtifact[]) => void;
  /** Files dropped onto the chat were written into the working directory. */
  onFilesUploaded?: () => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  /** Live state of this family's children, by session id (`session.relation.status`). */
  subagentStatuses?: Readonly<Record<string, SubagentSessionStatus>>;
  /** The family's children, so a running tool call can link to its child before the result arrives. */
  subagentChildren?: readonly SubagentChildSummary[];
  onAskInNewChat?: (prompt: string, sourceSessionId: string, sourceEntryId: string) => Promise<void>;
  quoteSelectionEnabled?: boolean;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  /** Completion sound state + controls, owned by AppShell so tasks finishing in
   *  a non-active workspace can still ring. */
  soundEnabled?: boolean;
  onSoundToggle?: () => void;
  playDoneSound?: () => void;
  unlockAudio?: () => void;
  /** Keeps the completion sound's audio running until the returned release is called. */
  holdAudio?: () => () => void;
}
const CHAT_COLUMN_PADDING = 16;

// Usage tips on an empty new session: a random handful from this pool, chosen
// when the session opens so the page stays useful without listing everything.
type NewSessionTipIcon = "attach" | "views" | "models" | "changes" | "branch" | "projects";
interface NewSessionTip {
  id: string;
  badge?: string;
  icon?: NewSessionTipIcon;
  titleKey: MessageKey;
  bodyKey: MessageKey;
}
const NEW_SESSION_TIPS: readonly NewSessionTip[] = [
  { id: "commands", badge: "/", titleKey: "chat.tipCommandsTitle", bodyKey: "chat.tipCommands" },
  { id: "mentions", badge: "@", titleKey: "chat.tipMentionsTitle", bodyKey: "chat.tipMentions" },
  { id: "shell", badge: "!", titleKey: "chat.tipShellTitle", bodyKey: "chat.tipShell" },
  { id: "attach", icon: "attach", titleKey: "chat.tipAttachTitle", bodyKey: "chat.tipAttach" },
  { id: "views", icon: "views", titleKey: "chat.tipViewsTitle", bodyKey: "chat.tipViews" },
  { id: "stop", badge: "Esc", titleKey: "chat.tipStopTitle", bodyKey: "chat.tipStop" },
  { id: "models", icon: "models", titleKey: "chat.tipModelsTitle", bodyKey: "chat.tipModels" },
  { id: "changes", icon: "changes", titleKey: "chat.tipChangesTitle", bodyKey: "chat.tipChanges" },
  { id: "branch", icon: "branch", titleKey: "chat.tipBranchTitle", bodyKey: "chat.tipBranch" },
  { id: "projects", icon: "projects", titleKey: "chat.tipProjectsTitle", bodyKey: "chat.tipProjects" },
];
const NEW_SESSION_TIPS_SHOWN = 4;

function pickNewSessionTips(): number[] {
  const indices = NEW_SESSION_TIPS.map((_, index) => index);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices.slice(0, NEW_SESSION_TIPS_SHOWN);
}

function NewSessionTipBadge({ tip }: { tip: NewSessionTip }) {
  if (!tip.icon) return <span className="new-session-tip-badge" aria-hidden="true">{tip.badge}</span>;
  return (
    <span className="new-session-tip-badge" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {tip.icon === "attach" && <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />}
        {tip.icon === "views" && <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M9 21V9" /></>}
        {tip.icon === "models" && <><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" /></>}
        {tip.icon === "changes" && <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /><path d="M9 15h6M12 12v6" /></>}
        {tip.icon === "branch" && <><circle cx="6" cy="18" r="3" /><circle cx="18" cy="6" r="3" /><path d="M6 3v12M18 9a9 9 0 0 1-9 9" /></>}
        {tip.icon === "projects" && <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />}
      </svg>
    </span>
  );
}

// One update check per page. Every fresh composer mounts the header again
// (each move of the new-session bar does), and a link that turned up late
// each time would lengthen the versions line under the reader's eyes; from
// the second header on it is there in the first paint.
let appUpdateCheck: Promise<AppUpdateResponse | null> | null = null;
let appUpdateFound: AppUpdateResponse | null = null;

function checkAppUpdate(): Promise<AppUpdateResponse | null> {
  appUpdateCheck ??= fetch("/api/app-update")
    .then(async (response) => {
      if (!response.ok) return null;
      const result = await response.json() as AppUpdateResponse;
      return result.updateAvailable && result.latestVersion && result.releaseUrl ? result : null;
    })
    .then((result) => {
      appUpdateFound = result;
      return result;
    })
    .catch(() => {
      // Update checks are best-effort and must not interrupt a new session;
      // a later header asks again.
      appUpdateCheck = null;
      return null;
    });
  return appUpdateCheck;
}

function NewSessionUpdateLink({
  label,
}: {
  label: (version: string) => string;
}) {
  const [update, setUpdate] = useState<AppUpdateResponse | null>(() => appUpdateFound);

  useEffect(() => {
    if (appUpdateFound) return;
    let cancelled = false;
    void checkAppUpdate().then((result) => {
      if (!cancelled && result) setUpdate(result);
    });
    return () => { cancelled = true; };
  }, []);

  if (!update) return null;
  const accessibleLabel = label(update.latestVersion);

  // In the versions line, after the version in use: "→ v<latest> ↗".
  return (
    <>
      <span className="new-session-meta-arrow" aria-hidden="true">→</span>
      <a
        className="new-session-update"
        href={update.releaseUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={accessibleLabel}
        aria-label={accessibleLabel}
      >
        v{update.latestVersion}
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 17 17 7" />
          <path d="M7 7h10v10" />
        </svg>
      </a>
    </>
  );
}

function renderedEntryRows(content: HTMLElement): { entryId: string; top: number; bottom: number }[] {
  const rows: { entryId: string; top: number; bottom: number }[] = [];
  for (const child of Array.from(content.children)) {
    if (!(child instanceof HTMLElement) || !child.dataset.entryId) continue;
    const rect = child.getBoundingClientRect();
    rows.push({ entryId: child.dataset.entryId, top: rect.top, bottom: rect.bottom });
  }
  return rows;
}

function captureDomHistoryAnchor(container: HTMLElement, content: HTMLElement | null): HistoryScrollAnchor | null {
  if (!content) return null;
  const viewportTop = container.getBoundingClientRect().top;
  return captureHistoryAnchor(
    renderedEntryRows(content),
    viewportTop,
    container.scrollHeight,
    container.scrollTop,
  );
}

function firstRenderedEntryId(content: HTMLElement | null): string | null {
  if (!content) return null;
  for (const child of Array.from(content.children)) {
    if (child instanceof HTMLElement && child.dataset.entryId) return child.dataset.entryId;
  }
  return null;
}

function findRenderedEntryRow(content: HTMLElement, entryId: string): HTMLElement | null {
  for (const child of Array.from(content.children)) {
    if (child instanceof HTMLElement && child.dataset.entryId === entryId) return child;
  }
  return null;
}

function hasRenderedEntry(content: HTMLElement, entryId: string): boolean {
  return Array.from(content.querySelectorAll<HTMLElement>("[data-entry-id]"))
    .some((element) => element.dataset.entryId === entryId);
}

/**
 * The reader's place inside a detached transcript, down to the visible markdown
 * block when there is one. A turn's final answer is moved between live and
 * settled layouts and its blocks can be re-split; a row-level anchor alone would
 * keep the row top fixed while the text the reader was looking at moved up.
 */
interface ReadingScrollAnchor {
  rowTurn: string | null;
  rowEntryId: string | null;
  rowOffset: number;
  blockIndex: number | null;
  blockOffset: number;
}

function isTranscriptRow(child: Element): child is HTMLElement {
  return child instanceof HTMLElement && (Boolean(child.dataset.entryId) || Boolean(child.dataset.answerTurn));
}

function readingMarkdownBlocks(row: HTMLElement): HTMLElement[] {
  return Array.from(row.querySelectorAll<HTMLElement>(".markdown-body > *"));
}

function captureReadingScrollAnchor(container: HTMLElement, content: HTMLElement | null): ReadingScrollAnchor | null {
  if (!content) return null;
  const viewportTop = container.getBoundingClientRect().top;
  const row = Array.from(content.children).find((child): child is HTMLElement => (
    isTranscriptRow(child) && child.getBoundingClientRect().bottom > viewportTop
  ));
  if (!row) return null;
  const rowRect = row.getBoundingClientRect();
  let blockIndex: number | null = null;
  let blockOffset = 0;
  const blocks = readingMarkdownBlocks(row);
  for (let index = 0; index < blocks.length; index++) {
    const rect = blocks[index].getBoundingClientRect();
    if (rect.bottom > viewportTop) {
      blockIndex = index;
      blockOffset = rect.top - viewportTop;
      break;
    }
  }
  return {
    rowTurn: row.dataset.answerTurn ?? null,
    rowEntryId: row.dataset.entryId ?? null,
    rowOffset: rowRect.top - viewportTop,
    blockIndex,
    blockOffset,
  };
}

function findReadingRow(content: HTMLElement, anchor: ReadingScrollAnchor): HTMLElement | null {
  for (const child of Array.from(content.children)) {
    if (!isTranscriptRow(child)) continue;
    if (anchor.rowTurn !== null && child.dataset.answerTurn === anchor.rowTurn) return child;
    if (anchor.rowTurn === null && anchor.rowEntryId !== null && child.dataset.entryId === anchor.rowEntryId) return child;
  }
  return null;
}

function restoreReadingScrollAnchor(container: HTMLElement, content: HTMLElement | null, anchor: ReadingScrollAnchor): void {
  if (!content) return;
  const row = findReadingRow(content, anchor);
  if (!row) return;
  const viewportTop = container.getBoundingClientRect().top;
  let target: HTMLElement = row;
  let savedOffset = anchor.rowOffset;
  if (anchor.blockIndex !== null) {
    const block = readingMarkdownBlocks(row)[anchor.blockIndex];
    if (block) {
      target = block;
      savedOffset = anchor.blockOffset;
    }
  }
  const currentOffset = target.getBoundingClientRect().top - viewportTop;
  if (Math.abs(currentOffset - savedOffset) <= 0.5) return;
  container.scrollTop = resolveHistoryAnchorScroll(savedOffset, currentOffset, container.scrollTop);
}

function hasFinalAssistantAnswer(message: AgentMessage): boolean {
  if (message.role !== "assistant") return false;
  return splitFinalAssistantBlocks(message as AssistantMessage).answerBlocks.some((block) => (
    block.type === "image" || (block.type === "text" && block.text.trim().length > 0)
  ));
}

function findFinalAssistantIndex(messages: AgentMessage[], userIdx: number, endIdx: number): number {
  for (let candidateIdx = endIdx - 1; candidateIdx > userIdx; candidateIdx--) {
    if (hasFinalAssistantAnswer(messages[candidateIdx])) return candidateIdx;
  }
  for (let candidateIdx = endIdx - 1; candidateIdx > userIdx; candidateIdx--) {
    if (messages[candidateIdx]?.role === "assistant") return candidateIdx;
  }
  return -1;
}

function getUserInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") {
    const text = message.content.trim();
    return text.length > 0 ? text : null;
  }
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
  return text.length > 0 ? text : null;
}

/** Height budget of the peek state: the newest steps fill it, older ones scroll above. */
const PROCESS_PEEK_MAX_HEIGHT = "min(35vh, 280px)";
/** A turn with this few steps already fits on screen, so offering peek would just add noise. */
const PROCESS_PEEK_MIN_MESSAGES = 4;

/** The peek control sits at both ends of the steps, styled as a real button so it is easy to find. */
const PROCESS_FOLD_CHIP_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 5,
  flexShrink: 0,
  minHeight: 26,
  padding: "2px 12px",
  borderRadius: 999,
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 500,
  whiteSpace: "nowrap",
} as const;

/** Ticking elapsed time for a live turn, kept in its own component so only the number re-renders. */
function LiveElapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const elapsed = Math.max(0, now - since);
  if (elapsed < 1000) return null;
  return (
    <span style={{ flexShrink: 0, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>
      {formatTurnDuration(elapsed)}
    </span>
  );
}

function ProcessDetailsGroup({ turnKey, legacyTurnKey, messageCount, toolCallCount, durationMs, cacheMisses, defaultExpanded = false, reveal = false, live = false, liveStep, liveSince, hasBody = true, scrollContainerRef, children, t }: { turnKey: string; legacyTurnKey?: string; messageCount: number; toolCallCount: number; durationMs?: number; cacheMisses?: CacheMissSummary; defaultExpanded?: boolean; reveal?: boolean; live?: boolean; liveStep?: string; liveSince?: number; hasBody?: boolean; scrollContainerRef: RefObject<HTMLDivElement | null>; children: ReactNode; t: (key: string, params?: Record<string, string | number>) => string }) {
  // The reader's choice survives the session switch that remounts the chat. A
  // live turn keeps its mount when its answer lands, so its default expansion
  // is not re-applied at the moment the answer appears.
  const [fold, setFold] = useState<ProcessFoldState>(() => {
    const remembered = recallProcessFold(turnKey);
    if (remembered !== undefined) return remembered;
    if (legacyTurnKey && legacyTurnKey !== turnKey) {
      const legacy = recallProcessFold(legacyTurnKey);
      if (legacy !== undefined) {
        migrateProcessFold(legacyTurnKey, turnKey);
        return legacy;
      }
    }
    return defaultExpanded ? "expanded" : "collapsed";
  });
  const rootRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pendingAnchorRef = useRef<{ element: HTMLElement; top: number } | { bottom: true } | null>(null);
  const wasPeekRef = useRef(false);
  // Whether the peek box was at its tail before new content arrived. Checking
  // only after the DOM grew missed a whole new step (>8px) and stopped
  // following; the scroll handler records the reader's intent instead.
  const peekAtTailRef = useRef(true);
  // Reopening a collapsed turn returns to the open form the reader last used
  // (peek stays peek), instead of always expanding every step.
  const lastOpenRef = useRef<ProcessFoldOpenForm>(recallProcessFoldOpenForm(turnKey));
  const turnKeyRef = useRef(turnKey);
  // A live turn starts under a temporary key and gains its canonical entry id
  // when the server persists the prompt. Carry the reader's choice across that
  // rename while the component stays mounted instead of falling back to the
  // live default and expanding again.
  useLayoutEffect(() => {
    const previousKey = turnKeyRef.current;
    if (previousKey === turnKey) return;
    turnKeyRef.current = turnKey;
    migrateProcessFold(previousKey, turnKey);
    const remembered = recallProcessFold(turnKey);
    if (remembered !== undefined) setFold(remembered);
    lastOpenRef.current = recallProcessFoldOpenForm(turnKey);
  }, [turnKey]);
  const showPeek = messageCount >= PROCESS_PEEK_MIN_MESSAGES;
  // A stored peek on a turn that now fits on screen just reads as expanded.
  const displayFold: ProcessFoldState = fold === "peek" && !showPeek ? "expanded" : fold;
  const visible = displayFold !== "collapsed" || reveal;
  useLayoutEffect(() => {
    if (reveal) {
      lastOpenRef.current = "expanded";
      setFold("expanded");
    }
  }, [reveal]);
  // Toggling a disclosure must not move the reader's page: the header stays
  // fixed while the steps below it change height (and switching into peek keeps
  // the control the reader clicked fixed). The one exception is a live turn the
  // reader is actively following: its fold keeps the tail pinned, so streamed
  // output does not stop being the thing in view. Once the turn settles it uses
  // the same header/clicked anchor as every other completed turn.
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    if (!anchor) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if ("bottom" in anchor) {
      const nextScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      if (Math.abs(nextScrollTop - container.scrollTop) > 0.5) {
        container.scrollTop = nextScrollTop;
      }
      return;
    }
    if (!anchor.element.isConnected) return;
    const currentTop = anchor.element.getBoundingClientRect().top;
    const nextScrollTop = resolveFoldAnchorScroll(container.scrollTop, anchor.top, currentTop);
    if (Math.abs(nextScrollTop - container.scrollTop) > 0.5) {
      container.scrollTop = nextScrollTop;
    }
  }, [fold, scrollContainerRef]);
  // While peeking, keep the newest steps in view: on entering the state (the
  // body starts at the top of its overflow) and as new steps arrive while the
  // reader is still at the tail. Scrolling up inside the peek pauses the pin.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (fold !== "peek" || !showPeek || !body) {
      wasPeekRef.current = false;
      return;
    }
    const entering = !wasPeekRef.current;
    wasPeekRef.current = true;
    if (entering) {
      peekAtTailRef.current = true;
      body.scrollTop = body.scrollHeight;
    } else if (peekAtTailRef.current) {
      body.scrollTop = body.scrollHeight;
    }
  });
  // Streaming chunks grow the live reply inside the body without re-rendering
  // this group, so a peek box left at its tail would stop following the text.
  // Watch the body's subtree and keep it pinned while the reader has not
  // scrolled away.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (displayFold !== "peek" || !showPeek || !body) return;
    const pinToTail = () => {
      if (!peekAtTailRef.current) return;
      if (Math.abs(body.scrollHeight - body.scrollTop - body.clientHeight) > 0.5) {
        body.scrollTop = body.scrollHeight;
      }
    };
    const mutations = new MutationObserver(pinToTail);
    mutations.observe(body, { childList: true, subtree: true, characterData: true });
    return () => mutations.disconnect();
  }, [displayFold, showPeek]);
  const applyFold = (next: ProcessFoldState, clicked?: HTMLElement | null) => {
    const root = rootRef.current;
    const container = scrollContainerRef.current;
    if (root && container) {
      if (live && isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)) {
        // Only a live turn the reader is following anchors the tail; collapsing
        // clamps naturally and expanding scrolls to the new bottom so streamed
        // output stays in view. Settled turns keep the header/clicked anchor.
        pendingAnchorRef.current = { bottom: true };
      } else {
        let anchorElement: HTMLElement = root;
        let anchorTop = root.getBoundingClientRect().top;
        if (visible && next === "peek" && clicked) {
          // The reader clicked a control at the bottom of a long turn; keep that
          // control where it was instead of leaving the shrunken box above the
          // viewport (the header may be screens away).
          anchorElement = clicked;
          anchorTop = clicked.getBoundingClientRect().top;
        }
        // Collapsing always keeps the header the reader clicked where it is:
        // anchoring the final answer below instead moved the header down by the
        // whole collapsed height on short turns whose answer was also in view.
        pendingAnchorRef.current = { element: anchorElement, top: anchorTop };
      }
    }
    if (next !== "collapsed") lastOpenRef.current = next;
    rememberProcessFold(turnKey, next);
    setFold(next);
  };
  // The header chevron stays a two-state disclosure: collapsed against the open
  // family. Reopening returns to the open form the reader was in; peek is the
  // secondary control inside the open state.
  const toggleExpanded = () => applyFold(fold === "collapsed" ? lastOpenRef.current : "collapsed");
  const togglePeek = (clicked?: HTMLElement | null) => applyFold(fold === "peek" ? "expanded" : "peek", clicked);
  // The chevron already says this folds; the words stay in the accessible name.
  const parts: string[] = [];
  if (messageCount > 0) parts.push(`${messageCount} ${t(messageCount === 1 ? "chat.message" : "chat.messages")}`);
  if (toolCallCount > 0) parts.push(`${toolCallCount} ${t(toolCallCount === 1 ? "chat.toolCall" : "chat.toolCalls")}`);
  if (durationMs !== undefined) parts.push(t("chat.turnDuration", { time: formatTurnDuration(durationMs) }));
  // Folded, the cache misses inside are added up here (#1265); open, each shows under its step.
  const cacheMissText = cacheMisses && !visible ? cacheMissSummaryText(t, cacheMisses) : undefined;
  const peekLabel = fold === "peek" ? t("chat.processShowAll") : t("chat.processPeek");
  // The icon shows what the click does: peek folds the older steps up, and
  // "show all" opens them back down.
  const peekIcon = fold === "peek"
    ? (
      <>
        <polyline points="7 7 12 12 17 7" />
        <polyline points="7 13 12 18 17 13" />
      </>
    )
    : (
      <>
        <polyline points="7 11 12 6 17 11" />
        <polyline points="7 17 12 12 17 17" />
      </>
    );

  return (
    <div
      ref={rootRef}
      data-fold-state={displayFold}
      style={{
        marginBottom: 14,
        padding: "6px 10px 8px",
        border: "1px solid color-mix(in srgb, var(--border) 55%, transparent)",
        borderRadius: 10,
        background: "color-mix(in srgb, var(--bg-panel) 35%, transparent)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, maxWidth: "100%" }}>
        <button
          type="button"
          aria-expanded={visible}
          aria-label={[t("chat.processDetails"), ...(liveStep ? [liveStep] : []), ...parts, ...(cacheMissText ? [cacheMissText] : [])].join(" · ")}
          onClick={toggleExpanded}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flex: "0 1 auto",
            minWidth: 0,
            maxWidth: "100%",
            minHeight: 24,
            padding: "2px 0",
            border: "none",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textAlign: "left",
          }}
          title={visible ? t("chat.collapseProcess") : t("chat.expandProcess")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, transform: visible ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}>
            <polyline points="4 2.5 7.5 6 4 9.5" />
          </svg>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}>
            {liveStep && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flexShrink: 0, color: "var(--accent)", fontWeight: 600 }}>
                <SpinnerIcon size={12} />
                {liveStep}
              </span>
            )}
            {parts.length > 0 && (
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", color: "var(--text-muted)" }}>
                {liveStep ? ` · ${parts.join(" · ")}` : parts.join(" · ")}
              </span>
            )}
            {live && liveSince !== undefined && <LiveElapsed since={liveSince} />}
            {cacheMissText && <span style={{ flexShrink: 0, color: TRANSCRIPT_NOTICE_WARNING_COLOR }}>{`· ${cacheMissText}`}</span>}
          </span>
        </button>
        {visible && showPeek && (
          <button
            type="button"
            className="process-fold-pill"
            onClick={(event) => togglePeek(event.currentTarget)}
            aria-pressed={fold === "peek"}
            title={peekLabel}
            style={{ ...PROCESS_FOLD_CHIP_STYLE, marginLeft: "auto" }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {peekIcon}
            </svg>
            {peekLabel}
          </button>
        )}
      </div>
      {visible && hasBody && (
        <div style={{ marginTop: 8 }}>
          <div
            ref={bodyRef}
            data-fold-state={displayFold}
            onScroll={(event) => {
              if (displayFold !== "peek") return;
              const body = event.currentTarget;
              peekAtTailRef.current = isScrollAtTail(body.scrollTop, body.clientHeight, body.scrollHeight);
            }}
            style={displayFold === "peek"
              ? { maxHeight: PROCESS_PEEK_MAX_HEIGHT, overflowY: "auto", overflowX: "hidden", scrollbarWidth: "thin" }
              : undefined}
          >
            {children}
          </div>
          {/* A centred pill footer keeps the peek control attached to the
              steps without turning into a heavy extra bar. */}
          {showPeek && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 6 }}>
              <button
                type="button"
                className="process-fold-pill"
                onClick={(event) => togglePeek(event.currentTarget)}
                aria-pressed={fold === "peek"}
                title={peekLabel}
                style={PROCESS_FOLD_CHIP_STYLE}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {peekIcon}
                </svg>
                {peekLabel}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Whether this page has already put the caret in the main composer once (#1973). */
let composerFocusedOnPageLoad = false;

const NO_PLAY_DONE_SOUND = () => {};

export function ChatWindow({ session, searchTarget, onSearchTargetHandled, initialScrollPosition, onScrollPositionChange, sessionRunning, newSessionCwd, newSessionDraftKey, newSessionContextBar, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onSessionEnded, modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onDebugSnapshotReaderChange, onSessionStatsChange, onSessionStatsPanelOpen, familyUsage, onOpenSettings, onContextUsageChange, onOpenFile, onOpenTurnFile, onOpenArtifacts, onOpenSession, sessionChoices, missingWrittenPaths, onArtifactsChange, onFilesUploaded, onOpenSubagent, subagentStatuses, subagentChildren, onAskInNewChat, quoteSelectionEnabled = false, initialPrompt, onInitialPromptConsumed, soundEnabled = true, onSoundToggle, playDoneSound = NO_PLAY_DONE_SOUND, unlockAudio, holdAudio, active = true }: Props) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const completionNotificationsEnabled = !isHiddenRelation(session?.relation);

  // A page load puts the caret in the main composer once it renders, as pi's TUI editor has
  // the keys from the start (#1973). Once per page: a session opened later from the sidebar
  // leaves focus where it was, and a new session focuses its own composer (#1313). Not on a
  // phone or tablet, whose keyboard would cover the page, nor over focus already moved.
  useEffect(() => {
    if (!active || composerFocusedOnPageLoad || !chatInputRef?.current) return;
    composerFocusedOnPageLoad = true;
    if (isMobile || window.matchMedia?.("(pointer: coarse)").matches) return;
    requestAnimationFrame(() => {
      const current = document.activeElement;
      if (current && current !== document.body) return;
      chatInputRef.current?.focus();
    });
  });

  // Wrap onAgentEnd to play the completion sound. The sound handler is a
  // stable useCallback from useAudio, so the wrapper only changes when a real
  // input changes.
  const extensionDialogShownRef = useRef(false);
  const wrappedOnAgentEnd = useCallback((end: AgentEndInfo) => {
    // A run someone stopped did not finish anything, and one whose subagents still work did not finish the task.
    if (completionNotificationsEnabled && soundEnabled && !end.aborted && !end.subagentsActive) {
      playDoneSound();
    }
    onAgentEnd?.(end);
  }, [completionNotificationsEnabled, onAgentEnd, playDoneSound, soundEnabled]);

  const initialScrollPositionRef = useRef(searchTarget ? null : initialScrollPosition ?? null);
  const [pendingScrollRestore, setPendingScrollRestore] = useState<Extract<ChatScrollPosition, { atBottom: false }> | null>(() => {
    const position = initialScrollPositionRef.current;
    return position && !position.atBottom ? position : null;
  });
  const [restoreAnchorReady, setRestoreAnchorReady] = useState(false);
  // The folder picker of the missing-folder banner's Fork, and its refusal.
  const [forkPickerOpen, setForkPickerOpen] = useState(false);
  const [forkPickerBusy, setForkPickerBusy] = useState(false);
  const [forkPickerError, setForkPickerError] = useState<string | null>(null);
  const [tipIndices] = useState(pickNewSessionTips);
  const openForkPicker = useCallback(() => {
    setForkPickerError(null);
    setForkPickerOpen(true);
  }, []);

  const {
    data: sessionData,
    loading, error, messages, activeToolResults, entryIds, liveUserEntryIds, messageKeys, historyCursor, leadingTurnAnchorEntryId, hasEarlierMessages, earlierTurnCount, streamingStore,
    turnCheckpoints,
    agentRunning, bashRunning, pendingBash, modelNames, modelList, modelsListed, modelError, missingCwd, canForkMissingCwd, modelScopeWarnings, isModelScopeActive, allModelList, modelThinkingLevels, modelThinkingLevelMaps, toolPreset, thinkingLevel,
    retryInfo, contextUsage, forkingEntryId, forkIntoCwd,
    isCompacting, compactError, compactResult, displayModel: displayModelValue, modelSwitching, sessionStats, autoCompactionEnabled,
    slashCommands, slashCommandsLoading, queuedMessages,
    notices, extensionDialog, waitingExtensionDialogCount, extensionCustomUi, waitingExtensionCustomUiCount, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, setNoticePaused, addNotice, dismissNotice,
    isAutoModelSelection,
    isAutoThinkingSelection,
    defaultModel,
    savedDefaultThinkingLevel,
    backend,
    backendOptions,
    backendLocked,
    agentPhase,
    isNew,
    editEntryId,
    showScrollToBottom,
    sessionIdRef, scrollContainerRef, isNearBottomRef,
    handleSend, handleAbort, handleFork, handleEditContent, cancelEdit, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    dismissCompactError,
    handleRecallQueue,
    handleBuiltinSlashCommand,
    handleToolPresetChange, handleThinkingLevelChange, handleSetDefaultModel, handleSetDefaultThinkingLevel, handleBackendChange, loadSlashCommands, loadAllModels,
    loadContext, activeLeafId, scrollToBottom, scrollToLatest, scrollToMessage,
  } = useAgentSession({
    session, sessionRunning, newSessionCwd, newSessionDraftKey, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd: wrappedOnAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked,
    modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onSessionStatsPanelOpen,
    onOpenSettings, onDebugSnapshotReaderChange, t,
    deferInitialScroll: Boolean(pendingScrollRestore),
  });
  // Only whether a reply is streaming and has content yet: the chunks themselves
  // re-render StreamingReply alone.
  const isStreaming = useStreamingSelector(streamingStore, selectIsStreaming);
  const hasStreamingContent = useStreamingSelector(streamingStore, selectHasStreamingContent);
  const hasStreamingProcessContent = useStreamingSelector(streamingStore, selectHasStreamingProcessContent);
  const getStreamingMessage = useCallback(() => streamingStore.getState().streamingMessage, [streamingStore]);
  const sessionBusy = agentRunning || bashRunning;
  // pi's entry labels on the messages they mark (lib/entry-labels.ts): a mark
  // above each in the transcript, and on its turn in the minimap.
  const messageLabels = useMemo(
    () => labelsByMessage(messages, entryIds, sessionData?.labels),
    [messages, entryIds, sessionData?.labels],
  );
  // While this session's run is under way its chime may come with the phone
  // locked, where a suspended context cannot start again (#1157).
  useEffect(() => {
    if (!agentRunning || !holdAudio) return;
    return holdAudio();
  }, [agentRunning, holdAudio]);
  const initialPromptSentRef = useRef(false);
  useEffect(() => {
    if (loading || error || !initialPrompt || initialPromptSentRef.current) return;
    initialPromptSentRef.current = true;
    onInitialPromptConsumed?.();
    void handleSend(initialPrompt);
  }, [initialPrompt, loading, error, handleSend, onInitialPromptConsumed]);

  // One sound when a dialog appears with none on screen. A dialog queued behind
  // another one surfaces the moment the user answers that one, so it stays quiet.
  useEffect(() => {
    const surfaced = Boolean(extensionDialog) && !extensionDialogShownRef.current;
    extensionDialogShownRef.current = Boolean(extensionDialog);
    if (!completionNotificationsEnabled || !surfaced) return;
    playDoneSound();
  }, [completionNotificationsEnabled, extensionDialog, playDoneSound]);

  // Register the abort handler for the global Esc shortcut
  useEffect(() => {
    registerAbortHandler(sessionBusy ? handleAbort : null);
  }, [sessionBusy, handleAbort]);

  // --- Lazy-load historical messages ---
  // Only render the last N messages initially. When the user scrolls to the
  // top, load another page while keeping the scroll position stable.
  const [visibleCount, setVisibleCount] = useState(VISIBLE_PAGE_SIZE);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  // State, not a ref: the sentinel can appear with nothing else changing (a
  // finished turn regrouped into more rows), and must get an observer then.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const messageContentRef = useRef<HTMLDivElement | null>(null);
  const skipOffscreenRows = useSkipOffscreenRows(messageContentRef);
  const readingScrollAnchorRef = useRef<ReadingScrollAnchor | null>(null);
  const prevScrollDistanceRef = useRef<number | null>(null);
  const prevScrollAnchorRef = useRef<HistoryScrollAnchor | null>(null);
  const prevScrollHeadRef = useRef<string | null>(null);
  const loadingOlderRef = useRef(false);
  const restoreStartedRef = useRef(false);
  const pendingScrollRestoreRef = useRef(pendingScrollRestore);
  pendingScrollRestoreRef.current = pendingScrollRestore;
  const [pendingSearchScroll, setPendingSearchScroll] = useState<Props["searchTarget"]>(null);
  const searchMessage = messages[entryIds.indexOf(pendingSearchScroll?.entryId ?? "")];
  const searchBlock = searchMessage?.role === "assistant"
    ? (pendingSearchScroll?.blockIndex === undefined
      ? searchMessage.content.find((block) => block.type === "text")
      : searchMessage.content[pendingSearchScroll.blockIndex])
    : undefined;
  const searchHistoryRef = useRef({ entryIds, historyCursor, hasEarlierMessages });
  searchHistoryRef.current = { entryIds, historyCursor, hasEarlierMessages };
  // The cursor of the older page asked for last, kept until the next cursor
  // renders: the page lands, and loadingOlderRef clears, a moment before that
  // render, and an observer report in between still holds this cursor.
  const requestedCursorRef = useRef<string | null>(null);
  const loadOlderPage = useCallback(async (sid: string, before: string, options?: { tail?: number; turns?: number; through?: string; signal?: AbortSignal }) => {
    requestedCursorRef.current = before;
    const context = await loadContext(sid, activeLeafId, before, options);
    // Nothing landed, so the same page may be asked for again.
    if (!context && requestedCursorRef.current === before) requestedCursorRef.current = null;
    return context;
  }, [activeLeafId, loadContext]);
  useLayoutEffect(() => {
    // A reloaded history can come back to a cursor asked for before. Clear it
    // before paint so a quick outline click is not swallowed by the old cursor.
    if (historyCursor !== requestedCursorRef.current) requestedCursorRef.current = null;
  }, [historyCursor]);

  // Load the next older page while holding the reader's current row in place.
  // Shared by the top sentinel and the minimap outline's earlier-turns control,
  // so clicking that control loads directly instead of scrolling to the top.
  const loadEarlierPage = useCallback((sid: string, oldestId: string, options?: { tail?: number; turns?: number }) => {
    if (loadingOlderRef.current) return;
    const container = scrollContainerRef.current;
    if (container) {
      prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
      prevScrollAnchorRef.current = captureDomHistoryAnchor(container, messageContentRef.current);
      prevScrollHeadRef.current = searchHistoryRef.current.entryIds[0] ?? null;
    }
    loadingOlderRef.current = true;
    setLoadingEarlier(true);
    void loadOlderPage(sid, oldestId, options).then((context) => {
      if (context) return;
      prevScrollDistanceRef.current = null;
      prevScrollAnchorRef.current = null;
      prevScrollHeadRef.current = null;
    }).finally(() => {
      loadingOlderRef.current = false;
      setLoadingEarlier(false);
    });
  }, [loadOlderPage, scrollContainerRef]);

  const loadEarlierForMinimap = useCallback(() => {
    const sid = session?.id ?? sessionIdRef.current;
    const oldestId = historyCursor;
    if (!sid || !oldestId || !hasEarlierMessages || loadingOlderRef.current) return;
    if (oldestId === requestedCursorRef.current) return;
    // The outline is turn-based: each click loads complete earlier turns, never
    // an arbitrary message-count slice that can stop in the middle of a turn.
    loadEarlierPage(sid, oldestId, { turns: HISTORY_TURN_PAGE_SIZE });
  }, [hasEarlierMessages, historyCursor, loadEarlierPage, session?.id, sessionIdRef]);

  useLayoutEffect(() => {
    const sessionId = session?.id;
    const container = scrollContainerRef.current;
    const content = messageContentRef.current;
    if (!sessionId || !onScrollPositionChange || !container || !content) return;
    return () => {
      if (pendingScrollRestoreRef.current) return;
      if (isScrollAtTail(container.scrollTop, container.clientHeight, container.scrollHeight)) {
        onScrollPositionChange(sessionId, { atBottom: true });
        return;
      }
      const viewportTop = container.getBoundingClientRect().top;
      const candidates = Array.from(content.children).flatMap((element) => {
        if (!(element instanceof HTMLElement) || !element.dataset.entryId) return [];
        const rect = element.getBoundingClientRect();
        return [{ entryId: element.dataset.entryId, top: rect.top, bottom: rect.bottom }];
      });
      const anchor = findChatScrollAnchor(candidates, viewportTop);
      if (!anchor) return;
      onScrollPositionChange(sessionId, {
        atBottom: false,
        ...anchor,
        oldestEntryId: searchHistoryRef.current.historyCursor,
      });
    };
  }, [loading, onScrollPositionChange, scrollContainerRef, session?.id]);

  useEffect(() => {
    if (searchTarget) setPendingScrollRestore(null);
  }, [searchTarget]);

  useEffect(() => {
    const position = pendingScrollRestore;
    const sessionId = session?.id;
    if (!position || !sessionId || loading || searchTarget || restoreStartedRef.current) return;
    restoreStartedRef.current = true;
    const controller = new AbortController();

    const locate = async () => {
      const initialHistory = searchHistoryRef.current;
      if (initialHistory.entryIds.includes(position.anchorEntryId)) {
        setVisibleCount((current) => Math.max(current, initialHistory.entryIds.length * 2));
        setRestoreAnchorReady(true);
        return;
      }

      loadingOlderRef.current = true;
      let before = initialHistory.historyCursor;
      let hasMore = initialHistory.hasEarlierMessages;
      try {
        while (hasMore && before && !controller.signal.aborted) {
          const context = await loadOlderPage(sessionId, before, { turns: HISTORY_TURN_PAGE_SIZE, signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!context) {
            scrollToBottom("instant");
            setPendingScrollRestore(null);
            return;
          }
          setVisibleCount((current) => current + Math.max(VISIBLE_PAGE_SIZE, context.messages.length * 2));
          if (context.entryIds.includes(position.anchorEntryId)) {
            setRestoreAnchorReady(true);
            return;
          }
          if (context.oldestEntryId === position.oldestEntryId) break;
          before = context.oldestEntryId;
          hasMore = context.hasMore;
        }
        if (!controller.signal.aborted) {
          scrollToBottom("instant");
          setPendingScrollRestore(null);
        }
      } finally {
        loadingOlderRef.current = false;
      }
    };

    void locate();
    return () => {
      controller.abort();
      // A branch change cancels restoration and must reveal the new context.
      setPendingScrollRestore(null);
    };
  }, [activeLeafId, loadOlderPage, loading, pendingScrollRestore, scrollToBottom, searchTarget, session?.id]);

  useLayoutEffect(() => {
    const position = pendingScrollRestore;
    const content = messageContentRef.current;
    if (!position || !content || searchTarget) return;
    const element = Array.from(content.children).find((candidate) => (
      candidate instanceof HTMLElement && candidate.dataset.entryId === position.anchorEntryId
    ));
    if (element instanceof HTMLElement) {
      scrollToMessage(element, position.anchorOffset);
      setPendingScrollRestore(null);
      return;
    }
    if (restoreAnchorReady) {
      scrollToBottom("instant");
      setPendingScrollRestore(null);
    }
  }, [entryIds, pendingScrollRestore, restoreAnchorReady, scrollToBottom, scrollToMessage, searchTarget, visibleCount]);

  useEffect(() => {
    if (!searchTarget || loading) return;
    const controller = new AbortController();
    // An aborted page never lands (loadContext() drops it), so the abort lets go of history at once.
    let holdsHistory = false;
    const letGo = () => {
      if (holdsHistory) loadingOlderRef.current = false;
      holdsHistory = false;
    };
    const locate = async () => {
      const history = searchHistoryRef.current;
      let found = history.entryIds.includes(searchTarget.entryId);
      let loaded = 0;
      if (!found && history.hasEarlierMessages && history.historyCursor && !loadingOlderRef.current) {
        loadingOlderRef.current = true;
        holdsHistory = true;
        const container = scrollContainerRef.current;
        if (container) {
          prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
          prevScrollAnchorRef.current = captureDomHistoryAnchor(container, messageContentRef.current);
          prevScrollHeadRef.current = searchHistoryRef.current.entryIds[0] ?? null;
        }
        try {
          // One page down through the hit, however far up it is; none when it is on another branch.
          const context = await loadOlderPage(searchTarget.sessionId, history.historyCursor, {
            through: searchTarget.entryId,
            signal: controller.signal,
          });
          found = Boolean(context?.entryIds.includes(searchTarget.entryId));
          loaded = context?.entryIds.length ?? 0;
          if (!context) {
            prevScrollDistanceRef.current = null;
            prevScrollAnchorRef.current = null;
            prevScrollHeadRef.current = null;
          }
        } finally {
          letGo();
        }
      }
      if (controller.signal.aborted) return;
      if (found) {
        prevScrollDistanceRef.current = null;
        prevScrollAnchorRef.current = null;
        prevScrollHeadRef.current = null;
        // Rows from the hit to the end: an answer and its thinking are two.
        setVisibleCount((current) => Math.max(current, (history.entryIds.length + loaded) * 2));
        setPendingSearchScroll(searchTarget);
      } else {
        onSearchTargetHandled?.(searchTarget);
      }
    };
    void locate();
    return () => {
      controller.abort();
      letGo();
    };
  }, [searchTarget, loading, loadOlderPage, onSearchTargetHandled, scrollContainerRef]);

  useLayoutEffect(() => {
    if (!pendingSearchScroll || pendingSearchScroll !== searchTarget) return;
    const selector = `[data-entry-id="${CSS.escape(pendingSearchScroll.entryId)}"]`;
    const element = scrollContainerRef.current?.querySelector<HTMLElement>(searchMessage?.role === "user" ? selector : `${selector} [data-search-target]`);
    if (element) {
      scrollToMessage(element, 16, { detachFollow: true });
      element.animate([
        { backgroundColor: "var(--bg-selected)" },
        { backgroundColor: "transparent" },
      ], { duration: 2500 });
    }
    setPendingSearchScroll(null);
    onSearchTargetHandled?.(pendingSearchScroll);
  }, [pendingSearchScroll, searchTarget, searchMessage, scrollContainerRef, scrollToMessage, onSearchTargetHandled]);

  // IntersectionObserver on the sentinel div at the top of the message list.
  // When it becomes visible, load the next page of older messages.
  useEffect(() => {
    if (!active) return;
    const container = scrollContainerRef.current;
    if (!sentinel || !container) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        // Skip while a page is already loading.
        if (loadingOlderRef.current) return;
        if (!hasEarlierMessages) {
          // Everything is loaded, yet the sentinel shows: the messages render as
          // more rows than the window holds (an answer and its thinking are
          // two), so widen the window. The observer is renewed with it, in case
          // the sentinel stays in view.
          prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
          prevScrollAnchorRef.current = captureDomHistoryAnchor(container, messageContentRef.current);
          prevScrollHeadRef.current = searchHistoryRef.current.entryIds[0] ?? null;
          setVisibleCount((current) => getNextVisibleCount(current));
          return;
        }
        // Fetch the previous page from the server and prepend it (loadContext
        // handles prepend + scroll anchoring).
        const oldestId = historyCursor;
        // Its page already landed; the next cursor has not rendered yet.
        if (!oldestId || oldestId === requestedCursorRef.current) return;
        const sid = session?.id ?? sessionIdRef.current;
        if (!sid) return;
        // Scrolling to the top pages history by complete turns, the same way
        // the outline does, instead of an arbitrary message-count slice.
        loadEarlierPage(sid, oldestId, { turns: HISTORY_TURN_PAGE_SIZE });
      },
      { root: container, threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, sentinel, visibleCount, historyCursor, hasEarlierMessages, session, loadEarlierPage, sessionIdRef, scrollContainerRef]);

  // Keep the rendered window at least as large as what's loaded, so prepended
  // (older) pages stay visible instead of being sliced off the top. A layout
  // effect: passive, the browser would paint the page standing at the top for a
  // frame before the restore below pulled it back.
  useLayoutEffect(() => {
    setVisibleCount((current) => Math.max(current, messages.length));
  }, [messages.length]);

  // After prepended rows render, restore the anchored row so the viewport
  // doesn't jump. Keyed on both the message list and the mounted window: a
  // prepend can land in one commit and grow visibleCount in the next, while a
  // bottom append must not consume the pending anchor. Before paint: moving the
  // scroll after the page has been painted is the jump itself. A page that
  // landed while the chat was hidden waits: it is restored on the way back,
  // not against a 0-height container.
  useLayoutEffect(() => {
    if (!active) return;
    const anchor = prevScrollAnchorRef.current;
    const distance = prevScrollDistanceRef.current;
    if (anchor == null && distance == null) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const content = messageContentRef.current;
    if (anchor && content) {
      const firstRowId = firstRenderedEntryId(content);
      const headEntryId = entryIds[0] ?? null;
      const headChanged = headEntryId !== prevScrollHeadRef.current;
      const firstRowChanged = firstRowId !== null && firstRowId !== anchor.firstRowId;
      const headRendered = headChanged && headEntryId !== null && hasRenderedEntry(content, headEntryId);
      // Bottom appends leave both the first top-level row and the loaded head
      // alone. A prepended page can sit inside an existing process group (the
      // leading partial turn), changing the head entry without changing the
      // first top-level row, and can render in a later commit once
      // visibleCount grows.
      if (firstRowId === null || waitForHistoryPrepend({ firstRowChanged, headChanged, headRendered })) return;
      const row = findRenderedEntryRow(content, anchor.entryId);
      if (row) {
        const currentOffset = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
        // Rows prepended above move the anchor down (or browser scroll
        // anchoring keeps it in place). A window shrink drops rows above and
        // moves it up; do not consume the pending history anchor for that.
        if (currentOffset < anchor.offset - 1) return;
        if (Math.abs(currentOffset - anchor.offset) > 0.5) {
          container.scrollTop = resolveHistoryAnchorScroll(anchor.offset, currentOffset, container.scrollTop);
        }
        prevScrollAnchorRef.current = null;
        prevScrollDistanceRef.current = null;
        prevScrollHeadRef.current = null;
        return;
      }
    }
    if (distance != null) {
      container.scrollTop = restoreScrollTop(container.scrollHeight, distance);
    }
    prevScrollAnchorRef.current = null;
    prevScrollDistanceRef.current = null;
    prevScrollHeadRef.current = null;
  }, [active, visibleCount, messages.length, entryIds, scrollContainerRef]);

  // While a page is in flight, follow the reader's own scrolling: re-capture
  // the row they are reading now (and the distance fallback), so the restore
  // above holds the current reading position rather than the row that was at
  // the top when the sentinel showed. Keyed on the sentinel (present whenever a
  // restore can be pending), so the listener attaches once its container has
  // rendered.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const track = () => {
      if (prevScrollDistanceRef.current === null && prevScrollAnchorRef.current === null) return;
      prevScrollDistanceRef.current = captureScrollDistance(container.scrollHeight, container.scrollTop);
      prevScrollAnchorRef.current = captureDomHistoryAnchor(container, messageContentRef.current) ?? prevScrollAnchorRef.current;
    };
    container.addEventListener("scroll", track, { passive: true });
    return () => container.removeEventListener("scroll", track);
  }, [sentinel, scrollContainerRef, session?.id]);

  // Push session stats up to AppShell for the top bar.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? [
      sessionStats.sessionId,
      sessionStats.sessionFile ?? "",
      sessionStats.sessionName ?? "",
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolCalls,
      sessionStats.toolResults,
      sessionStats.totalMessages,
      sessionStats.tokens.input,
      sessionStats.tokens.output,
      sessionStats.tokens.cacheRead,
      sessionStats.tokens.cacheWrite,
      sessionStats.tokens.total,
      sessionStats.cost ?? 0,
      sessionStats.totalActiveMs ?? 0,
    ].join("|")
    : null;
  useEffect(() => {
    onSessionStatsChange?.(sessionStats);
    // `statsKey` names the sessionStats content; the callback reports the
    // render's value whenever that content changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);

  // Push context usage up to AppShell as well.
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}`
    : null;
  useEffect(() => {
    onContextUsageChange?.(contextUsage);
    // `ctxKey` names the contextUsage content; see statsKey above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctxKey, onContextUsageChange]);
  useEffect(() => () => { onContextUsageChange?.(null); }, [onContextUsageChange]);

  // Images attach to the prompt. Other files go through the file explorer's
  // upload into the working directory, never replacing a file already there,
  // and come back as path mentions. The composer's attach button takes the same
  // path, for phones that cannot drop files.
  const uploadDroppedFiles = useCallback(async (items: DroppedItem[]) => {
    const cwd = session?.cwd ?? newSessionCwd;
    if (!cwd) {
      addNotice({ type: "warning", message: t("chat.dropNeedsCwd") });
      return;
    }
    // A folder arrives as its files, at `folder/…/name`, so its structure lands
    // in the working directory as it was dropped. Dot entries stay out.
    const collected = await collectDroppedItems(items);
    for (const failure of collected.failed) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: `${failure.name}: ${failure.error}` }) });
    }
    for (const name of collected.empty) {
      addNotice({ type: "warning", message: t("chat.dropEmptyFolder", { name }) });
    }
    const uploads = collected.items;
    if (uploads.length === 0) return;
    // The 100 MB limit is checked here, before anything crosses the wire.
    if (uploadTotalBytes(uploads) > MAX_UPLOAD_TOTAL_BYTES) {
      addNotice({ type: "error", message: t("chat.dropTooLarge") });
      return;
    }
    try {
      const { status, data } = await uploadFiles(cwd, uploads, "skip");
      if (status !== 200 && status !== 207) throw new Error(data.error ?? `HTTP ${status}`);
      const uploaded = data.uploaded ?? [];
      const skipped = data.skipped ?? [];
      const mentions = dropMentionText(uploads, [...uploaded, ...skipped]);
      if (mentions) chatInputRef?.current?.insertText(mentions);
      if (uploaded.length > 0) {
        addNotice({ type: "success", message: t("chat.dropUploaded", { count: uploaded.length }) });
        onFilesUploaded?.();
      }
      if (skipped.length > 0) {
        addNotice({ type: "warning", message: t("chat.dropAlreadyExists", { names: summarizeNames(skipped, (count) => t("i18n.andMore", { count })) }) });
      }
      for (const failure of data.errors ?? []) {
        addNotice({ type: "error", message: t("chat.dropFailed", { message: `${failure.name}: ${failure.error}` }) });
      }
    } catch (uploadError) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: uploadError instanceof Error ? uploadError.message : String(uploadError) }) });
    }
  }, [addNotice, chatInputRef, newSessionCwd, onFilesUploaded, session?.cwd, t]);

  const onDrop = useCallback((items: DroppedItem[]) => {
    const { images, uploads } = splitDroppedItems(items);
    if (images.length > 0) chatInputRef?.current?.addImages(images);
    if (uploads.length > 0) void uploadDroppedFiles(uploads);
  }, [chatInputRef, uploadDroppedFiles]);

  const onAttachFiles = useCallback((files: File[]) => {
    onDrop(files.map((file) => ({ kind: "file", file })));
  }, [onDrop]);

  const onDropError = useCallback((error: unknown) => {
    addNotice({
      type: "error",
      message: t("chat.dropFailed", { message: error instanceof Error ? error.message : String(error) }),
    });
  }, [addNotice, t]);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop, onDropError);

  const visibleMessages = messages.filter((m) => (isMessageGroupAnchor(m) || m.role === "assistant") && !isHiddenMessage(m));
  // Stable Map identity: `messages` doesn't change during streaming updates
  // (the streaming message lives in streamingStore), so memoized MessageViews
  // skip re-rendering on every message_update event. An inline `new Map()`
  // here used to defeat MessageView's memo() on each streamed chunk.
  const toolResultsMap = useMemo(() => {
    const map = new Map(activeToolResults);
    for (const msg of messages) {
      if (msg.role === "toolResult") {
        map.set((msg as ToolResultMessage).toolCallId, msg as ToolResultMessage);
      }
    }
    return map;
  }, [activeToolResults, messages]);
  // The calls the session phase says are still executing. A live tool update
  // can attach an early result to a running call, so the card cannot rely on
  // "no result" alone to know whether the call itself is still under way.
  // Keyed by ids, not the phase object: progress updates must not re-render
  // every memoized message in the transcript.
  const runningToolCallKey = agentPhase?.kind === "running_tools"
    ? agentPhase.tools.map((tool) => tool.id).join("\u0000")
    : "";
  const runningToolCallIds = useMemo<ReadonlySet<string> | undefined>(() => (
    runningToolCallKey === "" ? undefined : new Set(runningToolCallKey.split("\u0000"))
  ), [runningToolCallKey]);
  // Same idea for the copies a grouped turn passes MessageView (see getFinalAnswerViews).
  const finalAnswerViewCache = useMemo(() => new WeakMap<AssistantMessage, FinalAnswerViews>(), []);
  const inputHistory = useMemo(() => {
    const seen = new Set<string>();
    const history: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const text = getUserInputText(messages[i]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      history.push(text);
      if (history.length >= 50) break;
    }
    return history.reverse();
  }, [messages]);
  const messageRefs = useMessageRefs(visibleMessages.length);
  // Turns rendered flat while live: when one settles and gains its Process
  // details group, mount it expanded instead of collapsing the transcript the
  // reader just watched. Session remounts clear this, so completed history opens
  // folded as before.
  const liveTurnKeysRef = useRef<Set<string>>(new Set());
  const revealHistoryForMinimap = useCallback(() => {
    setVisibleCount((current) => Math.max(current, messages.length * 2));
  }, [messages.length]);

  const isEmptyNew = isNew && messages.length === 0 && !isStreaming && !sessionBusy;
  const modelView = newSessionModelView({
    isEmptyNew,
    canOpenSettings: Boolean(onOpenSettings),
    modelsListed,
    modelCount: modelList.length,
    modelError,
    missingCwd,
  });
  useScrollbarVisibility(scrollContainerRef, Boolean(session?.id) || !isEmptyNew);
  // The transcript reserves its scrollbar's room on the right (scrollbar-gutter:
  // stable), so its column centres in a box that much narrower than the
  // composer's. Its width depends on the browser (Chromium's styled 10px, 6px
  // on a coarse pointer, Firefox's native one, which zoom resizes, none for an
  // overlay scrollbar), so it is measured into --chat-scrollbar for the
  // composer and the scroll-to-bottom button to centre on the same box (#1991).
  // The container has no side padding or border: its border box less its
  // content box is the gutter, fractional where zoom makes it so.
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  const transcriptShown = !loading && !error && !isEmptyNew;
  useLayoutEffect(() => {
    const root = chatRootRef.current;
    const container = scrollContainerRef.current;
    if (!transcriptShown || !root || !container || typeof ResizeObserver === "undefined") return;
    let width: string | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const border = entry?.borderBoxSize?.[0]?.inlineSize;
      const content = entry?.contentBoxSize?.[0]?.inlineSize;
      // A hidden tab has no box to measure; keep the last width.
      if (!border || content === undefined) return;
      const next = `${Math.max(0, border - content)}px`;
      if (next === width) return;
      width = next;
      root.style.setProperty("--chat-scrollbar", next);
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--chat-scrollbar");
    };
  }, [scrollContainerRef, transcriptShown]);
  // Asynchronous content - images decoding, lazily loaded previews, diagrams,
  // highlighted code - grows the transcript after the layout effect that
  // scrolled a sent prompt (or a freshly loaded session) to its old tail. Keep
  // a reader who was following the tail pinned as that height lands. Clicks and
  // key presses inside the transcript are the reader's own disclosures, whose
  // existing header/clicked anchors must win; history prepends and restores
  // keep their anchors too.
  useLayoutEffect(() => {
    if (!transcriptShown) return;
    const container = scrollContainerRef.current;
    const content = messageContentRef.current;
    if (!container || !content || typeof ResizeObserver === "undefined") return;
    let height = content.getBoundingClientRect().height;
    let viewportHeight = container.clientHeight;
    let frame: number | null = null;
    let lastInteractionAt = 0;
    const markInteraction = () => {
      lastInteractionAt = Date.now();
    };
    const observer = new ResizeObserver(() => {
      const previousHeight = height;
      const previousViewportHeight = viewportHeight;
      height = content.getBoundingClientRect().height;
      viewportHeight = container.clientHeight;
      const suppressed = loadingOlderRef.current
        || Boolean(pendingScrollRestoreRef.current)
        || Boolean(searchTarget)
        || Date.now() - lastInteractionAt < 100;
      const followingTail = isNearBottomRef.current;
      const follow = shouldFollowContentResize({
        previousHeight,
        nextHeight: height,
        followingTail,
        suppressed,
      }) || shouldFollowViewportShrink({
        previousHeight: previousViewportHeight,
        nextHeight: viewportHeight,
        followingTail,
        suppressed,
      });
      if (!follow || frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (!isNearBottomRef.current) return;
        if (loadingOlderRef.current || pendingScrollRestoreRef.current) return;
        const { scrollTop, clientHeight, scrollHeight } = container;
        if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return;
        scrollToBottom("auto");
      });
    });
    observer.observe(content);
    observer.observe(container);
    container.addEventListener("click", markInteraction, true);
    container.addEventListener("keydown", markInteraction, true);
    container.addEventListener("change", markInteraction, true);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
      container.removeEventListener("click", markInteraction, true);
      container.removeEventListener("keydown", markInteraction, true);
      container.removeEventListener("change", markInteraction, true);
    };
  }, [isNearBottomRef, scrollContainerRef, scrollToBottom, searchTarget, transcriptShown]);
  // A detached reader's place in the transcript survives the live-to-settled
  // layout change: record the visible markdown block while they scroll (never
  // while following the tail) and put it back after any layout change that
  // rewrites the last turn. The answer row keeps its identity across the
  // handoff; this is the fallback for heights that still change (fold details,
  // turn artifacts, a late session read).
  useEffect(() => {
    if (!transcriptShown) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const track = () => {
      if (isNearBottomRef.current) {
        readingScrollAnchorRef.current = null;
        return;
      }
      readingScrollAnchorRef.current = captureReadingScrollAnchor(container, messageContentRef.current)
        ?? readingScrollAnchorRef.current;
    };
    container.addEventListener("scroll", track, { passive: true });
    return () => container.removeEventListener("scroll", track);
  }, [isNearBottomRef, scrollContainerRef, transcriptShown]);
  useLayoutEffect(() => {
    if (!active || loading || pendingScrollRestoreRef.current) return;
    const anchor = readingScrollAnchorRef.current;
    if (!anchor || isNearBottomRef.current) return;
    if (prevScrollAnchorRef.current || prevScrollDistanceRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    restoreReadingScrollAnchor(container, messageContentRef.current, anchor);
  }, [active, agentRunning, entryIds, isStreaming, loading, messages, scrollContainerRef, visibleCount]);
  const messageCwd = session?.cwd ?? newSessionCwd ?? undefined;
  // Only completed results: a streaming bash card changes activeToolResults
  // on every chunk and must not recompute (or republish) the artifact list.
  const completedToolResults = useMemo(() => {
    const map = new Map<string, ToolResultMessage>();
    for (const message of messages) {
      if (message.role === "toolResult") map.set(message.toolCallId, message);
    }
    return map;
  }, [messages]);
  // Turn checkpoints keyed by the final assistant entry. The server pushes
  // each committed turn and includes the durable list in every session read:
  // the chat renders what the server sends without polling or waiting for the
  // sidebar's running flag.
  const turnSessionId = session?.id ?? sessionIdRef.current ?? null;

  // The loaded transcript's artifacts, for the session's right pane. The full
  // history is scanned there too; this is the live list, available at once.
  const liveSessionArtifacts = useMemo(
    () => collectSessionArtifacts(messages, completedToolResults, messageCwd),
    [messages, completedToolResults, messageCwd],
  );
  useEffect(() => {
    onArtifactsChange?.(liveSessionArtifacts);
  }, [liveSessionArtifacts, onArtifactsChange]);
  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const chatInputElement = modelView === "onboarding" ? (
    <div className="model-onboarding-empty">
      <ModelOnboarding onOpenModels={() => onOpenSettings?.("models", { modelsView: "add" })} />
    </div>
  ) : modelView === "checking" ? null : (
    <ChatInput
      extensionUiOpen={Boolean(extensionDialog || extensionCustomUi)}
      extensionUiWaiting={Boolean(extensionDialog || extensionCustomUi)}
      ref={chatInputRef}
      sessionChoices={sessionChoices}
      onSend={handleSend}
      onAbort={handleAbort}
      onSteer={agentRunning ? handleSteer : undefined}
      onFollowUp={agentRunning ? handleFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? handlePromptWithStreamingBehavior : undefined}
      isStreaming={sessionBusy}
      model={displayModelValue}
      isAutoModelSelection={isAutoModelSelection}
      modelNames={modelNames}
      modelList={modelList}
      modelError={modelError}
      missingCwd={missingCwd}
      onForkMissingCwd={canForkMissingCwd ? openForkPicker : undefined}
      modelScopeWarnings={modelScopeWarnings}
      allModelList={allModelList}
      onLoadAllModels={isModelScopeActive ? loadAllModels : undefined}
      onModelChange={handleModelChange}
      modelSwitching={modelSwitching}
      defaultModel={defaultModel}
      onSetDefaultModel={handleSetDefaultModel}
      backend={backend}
      backendOptions={backendOptions}
      backendLocked={backendLocked}
      onBackendChange={handleBackendChange}
      onCompact={session || isNew ? handleCompact : undefined}
      onAbortCompaction={handleAbortCompaction}
      isCompacting={isCompacting}
      compactError={compactError}
      onDismissCompactError={dismissCompactError}
      compactResult={compactResult}
      toolPreset={toolPreset}
      onToolPresetChange={session || isNew ? handleToolPresetChange : undefined}
      thinkingLevel={thinkingLevel}
      isAutoThinkingSelection={isAutoThinkingSelection}
      autoThinkingAvailable={isNew}
      onThinkingLevelChange={session || isNew ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      savedDefaultThinkingLevel={savedDefaultThinkingLevel}
      onSetDefaultThinkingLevel={session || isNew ? handleSetDefaultThinkingLevel : undefined}
      retryInfo={retryInfo}
      queuedMessages={queuedMessages}
      inputHistory={inputHistory}
      onRecallQueue={handleRecallQueue}
      slashCommands={slashCommands}
      slashCommandsLoading={slashCommandsLoading}
      onLoadSlashCommands={loadSlashCommands}
      onBuiltinCommand={handleBuiltinSlashCommand}
      soundEnabled={soundEnabled}
      onSoundToggle={onSoundToggle}
      onAudioUnlock={unlockAudio}
      draftKey={session?.id ?? newSessionDraftKey ?? undefined}
      cwd={session?.cwd ?? newSessionCwd}
      onAttachFiles={onAttachFiles}
      contextUsage={contextUsage}
      sessionTokens={sessionStats?.tokens ?? null}
      familyUsage={familyUsage}
      autoCompactionEnabled={autoCompactionEnabled}
      onOpenSessionStats={onSessionStatsPanelOpen}
    />
  );

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-text-muted">
         {t("chat.loadingSession")}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full items-center justify-center text-red-400">
        {error}
      </div>
    );
  }

  // The live turn's process blocks stay in the same fold group as its
  // persisted steps; its answer is a row in the transcript with a stable key
  // from the first token through settling (see the live tail below), so the
  // answer never moves into the process border or remounts when the run ends.
  const streamingProcessReply = isStreaming && hasStreamingContent ? (
    <StreamingReply
      key="live-streaming-process"
      part="process"
      store={streamingStore}
      toolResults={toolResultsMap}
      modelNames={modelNames}
      cwd={messageCwd}
      onOpenFile={onOpenFile}
      onOpenSession={onOpenSession}
      onOpenSubagent={onOpenSubagent}
      subagentStatuses={subagentStatuses}
      subagentChildren={subagentChildren}
      runningToolCallIds={runningToolCallIds}
    />
  ) : null;
  let liveAnswerRendered = false;

  return (
    <div
      ref={chatRootRef}
      className="chat-content relative flex h-full min-w-0 overflow-hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] items-center justify-center bg-[rgba(37,99,235,0.06)] backdrop-blur-[1px]">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {[0, 0.8, 1.6].map((delay) => (
              <div
                key={delay}
                className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(37,99,235,0.5)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards]"
                style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
              />
            ))}
          </div>
          <svg
            width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
            className="drop-shadow-[0_6px_18px_rgba(37,99,235,0.18)]"
          >
            <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(37,99,235,0.08)" stroke="rgba(37,99,235,0.50)" strokeWidth="1.8"/>
            <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.40)" strokeWidth="1.4" strokeLinejoin="round"/>
            <circle cx="96" cy="58" r="8" fill="rgba(37,99,235,0.22)" stroke="rgba(37,99,235,0.55)" strokeWidth="1.6"/>
            <g stroke="rgba(37,99,235,0.45)" strokeWidth="1.4" strokeLinecap="round">
              <line x1="96" y1="46" x2="96" y2="43"/>
              <line x1="96" y1="70" x2="96" y2="73"/>
              <line x1="84" y1="58" x2="81" y2="58"/>
              <line x1="108" y1="58" x2="111" y2="58"/>
              <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
              <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
              <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
              <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
            </g>
          </svg>
        </div>
      )}

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Inside the transcript's box, not the whole column: the shelf ends
            above the composer and scrolls there instead of covering it (#1780). */}
        <div
          style={{
            position: "absolute",
            top: 12,
            bottom: 12,
            left: 0,
            right: 0,
            zIndex: 40,
            display: "flex",
            // Toasts live in the top-right corner
            justifyContent: "flex-end",
            padding: `0 ${CHAT_COLUMN_PADDING}px`,
            pointerEvents: "none",
          }}
        >
          <NoticeShelf notices={notices} floating onPauseChange={setNoticePaused} onClose={dismissNotice} closeLabel={t("chat.close")} />
        </div>
        {extensionDialog && (
          <ExtensionDialog key={extensionDialog.id} request={extensionDialog} waitingCount={waitingExtensionDialogCount} onRespond={respondToExtensionUi} />
        )}
        {extensionCustomUi && (
          <ExtensionCustomPanel key={extensionCustomUi.id} request={extensionCustomUi} waitingCount={waitingExtensionCustomUiCount} onInput={sendExtensionCustomInput} />
        )}
        {isEmptyNew && (
          <div className="new-session-top">
            <div className="new-session-hero-inner new-session-top-inner" style={{ maxWidth: "var(--chat-content-max-width, 820px)" }}>
              <div className="new-session-brand">
                <Image src="/icons/apple-touch-icon.png" width={40} height={40} alt="" priority className="new-session-logo" />
                <div className="new-session-brand-text">
                  <span className="new-session-brand-name">Pi Star</span>
                  <span className="new-session-meta">
                    <span>v{import.meta.env.VITE_APP_VERSION ?? "0.0.0"}</span>
                    <NewSessionUpdateLink label={(version) => t("appUpdate.releaseNotes", { version })} />
                    <span aria-hidden="true">·</span>
                    <span className="new-session-meta-pi">pi v{import.meta.env.VITE_PI_VERSION ?? "0.0.0"}</span>
                  </span>
                </div>
              </div>
              <div className="new-session-tips-section">
              <div className="new-session-tips-heading">{t("chat.tipsTitle")}</div>
              <ul className="new-session-tips">
                {tipIndices.map((index) => {
                  const tip = NEW_SESSION_TIPS[index];
                  return (
                    <li className="new-session-tip" key={tip.id}>
                      <NewSessionTipBadge tip={tip} />
                      <span className="new-session-tip-body">
                        <span className="new-session-tip-title">{t(tip.titleKey)}</span>
                        <span>{t(tip.bodyKey)}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              </div>
            </div>
          </div>
        )}
        {!isEmptyNew && <>
        <div
          ref={scrollContainerRef}
          data-chat-scroll=""
          // The message list is the one place long output has to be dragged through,
          // so it shows its scrollbar instead of hiding it behind the minimap (#788).
          // A stable gutter keeps the centred column from shifting when a short
          // session grows past one screen.
          className="scrollbar-subtle min-w-0 flex-1 overflow-x-hidden overflow-y-auto pt-4 [scrollbar-gutter:stable]"
          style={{ visibility: pendingScrollRestore ? "hidden" : undefined }}
        >
          {/* A short transcript hugs the composer instead of sitting at the top
              with a blank gap under it: the column is at least the viewport's
              height and packs its rows to the bottom. Once the conversation is
              taller than the viewport the column grows and scrolls from the top
              as before. */}
          <div style={{ minWidth: 0, padding: `0 ${CHAT_COLUMN_PADDING}px`, display: "flex", flexDirection: "column", justifyContent: "flex-end", minHeight: "100%" }}>
            {/* `transcript-rows` makes each row its own block formatting context,
                which is the shape skipping gives it; see the hook. */}
            <div ref={skipOffscreenRows} className="transcript-rows" style={{ width: "100%", minWidth: 0, maxWidth: "var(--chat-content-max-width, 820px)", margin: "0 auto" }}>
            {(() => {
              // Anchor for live-tail detection. A compaction summary or subagent
              // completion can sit after the last user message and own the
              // still-streaming segment.
              let lastAnchorIdx = -1;
              for (let i = messages.length - 1; i >= 0; i--) {
                if (isMessageGroupAnchor(messages[i]) && !isHiddenMessage(messages[i])) { lastAnchorIdx = i; break; }
              }

              const visibleRefIndexByMessage = new Map<number, number>();
              let refIdx = 0;
              messages.forEach((msg, idx) => {
                if ((isMessageGroupAnchor(msg) || msg.role === "assistant") && !isHiddenMessage(msg)) {
                  visibleRefIndexByMessage.set(idx, refIdx++);
                }
              });

              const attachVisibleRef = (idx: number, refIndex: number) => (el: HTMLDivElement | null) => {
                messageRefs.current[refIndex] = el;
              };

              const renderMessage = (idx: number, options: { attachRef?: boolean; keyPrefix?: string; messageOverride?: AgentMessage; showTimestamp?: boolean; writtenFiles?: WrittenFile[]; recoverTruncation?: boolean; turnDurationMs?: number; withNotices?: boolean; withLabels?: boolean; liveToolCalls?: boolean; showTurnChanges?: boolean; keyOverride?: string; answerSlot?: boolean; answerStore?: StreamingStore | null; answerTurnKey?: string } = {}): ReactNode => {
                const msg = options.messageOverride ?? messages[idx];
                if (isHiddenMessage(msg)) return null;
                // pi's notices.* (#1265): read from the stored message, not a turn view's copy.
                const notices = options.withNotices === false ? [] : getTranscriptNotices(messages[idx]);
                const isVisible = isMessageGroupAnchor(msg) || msg.role === "assistant";
                const currentRefIdx = visibleRefIndexByMessage.get(idx);
                // The turn's changed files belong under its answer, not under the
                // process blocks split out of the same assistant entry.
                const checkpoint = options.showTurnChanges === false
                  ? undefined
                  : entryIds[idx]
                    ? turnCheckpoints.get(entryIds[idx])
                    : undefined;
                const keyPrefix = options.keyPrefix ?? "message";
                // Not the entry id alone: a message sent or streamed in this run
                // gets its id only when the file is read again (#1184).
                const messageKey = messageKeys[idx];
                const renderKey = options.keyOverride ?? messageKey;
                let showTimestamp = false;
                if (msg.role === "assistant") {
                  showTimestamp = true;
                  for (let j = idx + 1; j < messages.length; j++) {
                    const r = messages[j].role;
                    if (r === "user") break;
                    if (r === "assistant") { showTimestamp = false; break; }
                  }
                  // Hide on the currently-streaming tail (the streaming bubble owns the live timestamp)
                  if (showTimestamp && isStreaming && idx === messages.length - 1) {
                    showTimestamp = false;
                  }
                }
                if (options.showTimestamp !== undefined) showTimestamp = options.showTimestamp;
                const liveForkEntryId = msg.role === "user"
                  ? liveUserEntryIds.get(`m:${userMessageKey(msg)}`)
                    ?? (msg.timestamp !== undefined ? liveUserEntryIds.get(`ts:${String(msg.timestamp)}`) : undefined)
                  : undefined;
                const forkEntryId = liveForkEntryId ?? entryIds[idx];
                const messageViewProps = {
                  liveToolCalls: options.liveToolCalls,
                  toolResults: toolResultsMap,
                  modelNames,
                  cwd: messageCwd,
                  onOpenFile,
                  onOpenSession,
                  missingWrittenPaths,
                  onOpenSubagent,
                  subagentStatuses,
                  subagentChildren,
                  runningToolCallIds,
                  entryId: entryIds[idx],
                  forkEntryId,
                  searchBlock: entryIds[idx] === pendingSearchScroll?.entryId ? searchBlock : undefined,
                  onFork: bashRunning || isNew ? undefined : handleFork,
                  onQuote: chatInputRef?.current ? (text: string) => chatInputRef.current?.insertQuote(text) : undefined,
                  forking: forkingEntryId === forkEntryId,
                  onEditContent: sessionBusy ? undefined : handleEditContent,
                  onCancelEdit: cancelEdit,
                  isEditing: editEntryId === entryIds[idx],
                  showTimestamp,
                  prevTimestamp: idx > 0 ? (messages[idx - 1] as AgentMessage & { timestamp?: number }).timestamp : undefined,
                  sessionId: session?.id ?? sessionIdRef.current ?? undefined,
                  writtenFiles: options.writtenFiles,
                  turnCheckpoint: checkpoint && turnSessionId
                    ? { sessionId: turnSessionId, oid: checkpoint.oid, files: checkpoint.files }
                    : undefined,
                  onOpenTurnFile,
                  onOpenArtifacts,
                  turnDurationMs: options.turnDurationMs,
                  onCompact: options.recoverTruncation ? handleCompact : undefined,
                  isCompacting: options.recoverTruncation ? isCompacting : undefined,
                  compactError: options.recoverTruncation ? compactError : undefined,
                };
                const viewKey = `${keyPrefix}-view-${renderKey}`;
                const view = options.answerSlot ? (
                  <AnswerView
                    key={viewKey}
                    store={options.answerStore ?? null}
                    message={msg}
                    {...messageViewProps}
                  />
                ) : (
                  <MessageView
                    key={viewKey}
                    message={msg}
                    {...messageViewProps}
                  />
                );
                const noticeLines = notices.length > 0 ? <TranscriptNoticeLines key={`${keyPrefix}-notices-${renderKey}`} notices={notices} /> : null;
                const labels = options.withLabels === false ? undefined : messageLabels?.[idx];
                const labelMark = labels ? <EntryLabelMark key={`${keyPrefix}-labels-${renderKey}`} labels={labels} align={msg.role === "user" ? "end" : "start"} /> : null;
                // One shape with or without notices, so lines arriving on a reload do not remount the view.
                if (!isVisible || currentRefIdx === undefined) return <Fragment key={`${keyPrefix}-${renderKey}`}>{labelMark}{view}{noticeLines}</Fragment>;
                return (
                  <div key={`${keyPrefix}-${renderKey}`} data-entry-id={entryIds[idx]} data-answer-turn={options.answerTurnKey} ref={options.attachRef === false ? undefined : attachVisibleRef(idx, currentRefIdx)}>
                    {labelMark}
                    {view}
                    {noticeLines}
                  </div>
                );
              };

              // Before the final assistant message is persisted, the streaming
              // store holds the answer. It uses the same row key and the same
              // AnswerView as the persisted row that replaces it, so the first
              // token, message_end and the settled turn are one mounted view.
              const renderLiveAnswerOnly = (renderKey: string, turnKey: string): ReactNode => (
                <div key={`message-${renderKey}`} data-answer-turn={turnKey}>
                  <AnswerView
                    key={`message-view-${renderKey}`}
                    store={streamingStore}
                    message={null}
                    toolResults={toolResultsMap}
                    modelNames={modelNames}
                    cwd={messageCwd}
                    onOpenFile={onOpenFile}
                    onOpenSession={onOpenSession}
                    missingWrittenPaths={missingWrittenPaths}
                    onOpenSubagent={onOpenSubagent}
                    subagentStatuses={subagentStatuses}
                    subagentChildren={subagentChildren}
                    runningToolCallIds={runningToolCallIds}
                    onFork={bashRunning || isNew ? undefined : handleFork}
                    onQuote={chatInputRef?.current ? (text) => chatInputRef.current?.insertQuote(text) : undefined}
                    sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                    onOpenTurnFile={onOpenTurnFile}
                    onOpenArtifacts={onOpenArtifacts}
                  />
                </div>
              );

              const rendered: ReactNode[] = [];
              for (let idx = 0; idx < messages.length;) {
                const msg = messages[idx];
                const hasAnchor = isMessageGroupAnchor(msg);
                if (!hasAnchor && idx !== 0) {
                  rendered.push(renderMessage(idx));
                  idx += 1;
                  continue;
                }

                // The first history page starts at a fixed entry count, so a turn
                // longer than that page begins without its anchor. Group the
                // leading segment anyway instead of flattening the whole turn.
                const userIdx = hasAnchor ? idx : -1;
                const groupStartIdx = hasAnchor ? idx : 0;
                let endIdx = idx + 1;
                while (endIdx < messages.length && !isMessageGroupAnchor(messages[endIdx])) endIdx += 1;

                const finalAssistantIdx = findFinalAssistantIndex(messages, userIdx, endIdx);

                // A turn's fold belongs to the persisted user entry, scoped by
                // session. The message render key can change while a live run
                // persists (long runs) and cannot be relied on for storage.
                const groupKey = messageKeys[groupStartIdx];
                const foldSessionId = session?.id ?? sessionIdRef.current ?? null;
                const anchorMessage = hasAnchor ? messages[userIdx] : undefined;
                const anchorLiveEntryId = anchorMessage?.role === "user"
                  ? liveUserEntryIds.get(`m:${userMessageKey(anchorMessage)}`)
                    ?? (anchorMessage.timestamp !== undefined ? liveUserEntryIds.get(`ts:${String(anchorMessage.timestamp)}`) : undefined)
                  : undefined;
                const persistedGroupEntryId = turnGroupEntryId(
                  hasAnchor,
                  entryIds[userIdx],
                  leadingTurnAnchorEntryId,
                  entryIds[groupStartIdx],
                );
                const foldTurnId = persistedGroupEntryId || anchorLiveEntryId || groupKey || "unknown";
                const foldKey = processFoldKey(foldSessionId, foldTurnId);
                // Anchored turns keep their message key (including a live turn's
                // alias, so the group stays mounted when it settles); a leading
                // partial turn needs the stable server anchor across prepends.
                const processGroupKey = hasAnchor ? groupKey : (persistedGroupEntryId || groupKey);

                const answerKey = `answer-${processGroupKey}`;
                const turnDurationMs = hasAnchor && entryIds[userIdx] ? getTurnDurationMs(messages, userIdx, endIdx) : undefined;
                const finalViews = finalAssistantIdx === -1
                  ? null
                  : getFinalAnswerViews(finalAnswerViewCache, messages[finalAssistantIdx] as AssistantMessage);
                const finalAnswerMessage = finalViews?.answer ?? null;
                // Each tool call is stored as its own assistant entry, so the
                // final answer alone carries no record of what the turn wrote.
                // Gather the turn's assistant blocks and derive the file list
                // from the write/edit calls among them. Artifacts belong to the
                // turn, not to whether it produced a final answer.
                const turnContent: AssistantContentBlock[] = [];
                if (finalAssistantIdx !== -1) {
                  for (let i = userIdx + 1; i <= finalAssistantIdx; i++) {
                    const m = messages[i];
                    if (m?.role === "assistant") {
                      for (const b of (m as AssistantMessage).content ?? []) turnContent.push(b);
                    }
                  }
                }
                const writtenFiles = finalViews
                  ? keepWrittenFiles(finalViews, extractTurnWrittenFiles(turnContent, toolResultsMap, messageCwd))
                  : [];

                const isLiveTail = (sessionBusy || isStreaming) && endIdx === messages.length && userIdx === lastAnchorIdx;
                if (isLiveTail) {
                  const queuedCount = (queuedMessages?.steering.length ?? 0) + (queuedMessages?.followUp.length ?? 0);
                  const livePhase = agentRunning || isCompacting || isStreaming
                    ? (phaseLabel(agentPhase, t, isCompacting, queuedCount)
                      ?? t(hasStreamingContent ? "chat.responding" : "chat.waitingModel"))
                    : undefined;
                  const liveSince = typeof anchorMessage?.timestamp === "number" ? anchorMessage.timestamp : undefined;
                  const liveKeys = liveTurnKeysRef.current;
                  liveKeys.delete(foldKey);
                  liveKeys.add(foldKey);
                  while (liveKeys.size > 32) {
                    const oldest = liveKeys.values().next().value;
                    if (oldest === undefined) break;
                    liveKeys.delete(oldest);
                  }
                  // The live turn's process steps stay in the same fold group the
                  // settled turn uses, expanded by default, so the reader can fold
                  // or peek the run while it is still going. The header carries the
                  // step currently running, so even a fully folded run still says
                  // what is happening.
                  if (hasAnchor) rendered.push(renderMessage(userIdx));
                  const liveProcessViews: ReactNode[] = [];
                  let liveMessageCount = 0;
                  let liveToolCount = 0;
                  let liveProcessRefIdx: number | undefined;
                  const processStart = hasAnchor ? userIdx + 1 : 0;
                  for (let renderIdx = processStart; renderIdx < endIdx; renderIdx++) {
                    const processMessage = messages[renderIdx];
                    if (processMessage.role === "custom") {
                      if (isHiddenCustomMessage(processMessage)) continue;
                      liveMessageCount += 1;
                      liveProcessViews.push(renderMessage(renderIdx, { attachRef: false, keyPrefix: "process", liveToolCalls: agentRunning, showTurnChanges: false }));
                      continue;
                    }
                    if (processMessage.role !== "assistant") continue;
                    const processView = renderIdx === finalAssistantIdx && finalViews ? finalViews.process : processMessage;
                    const blocks = getDisplayableAssistantBlocks(processView as AssistantMessage);
                    if (blocks.length === 0) {
                      // The final answer owns the turn's notices once it has one;
                      // its empty process copy must not put them inside the box.
                      if (renderIdx === finalAssistantIdx && finalAnswerMessage) continue;
                      const notices = getTranscriptNotices(processMessage);
                      if (notices.length > 0) liveProcessViews.push(<TranscriptNoticeLines key={`process-notices-${messageKeys[renderIdx]}`} notices={notices} />);
                      continue;
                    }
                    liveProcessRefIdx ??= visibleRefIndexByMessage.get(renderIdx);
                    liveToolCount += countToolCallBlocks(blocks);
                    liveMessageCount += 1;
                    liveProcessViews.push(renderMessage(renderIdx, {
                      attachRef: false,
                      keyPrefix: "process",
                      messageOverride: renderIdx === finalAssistantIdx && finalViews ? finalViews.process : undefined,
                      withNotices: renderIdx !== finalAssistantIdx || !finalAnswerMessage,
                      liveToolCalls: agentRunning,
                      showTurnChanges: false,
                    }));
                  }
                  // The live turn's bordered process group exists from the
                  // waiting state onward: waiting feedback and streaming
                  // process blocks render inside the same border instead of a
                  // bare status row that later gets wrapped when the first step
                  // lands. Same key as the settled group, so nothing remounts
                  // when the answer lands and the turn leaves the live tail.
                  const hasLiveBody = liveProcessViews.length > 0 || hasStreamingProcessContent;
                  // A reply that starts with answer text and has no process
                  // step yet does not need an empty process box above it.
                  if (hasLiveBody || (livePhase && !hasStreamingContent)) {
                    rendered.push(
                      <div
                        key={`process-group-${processGroupKey}`}
                        ref={liveProcessRefIdx === undefined ? undefined : (el) => { messageRefs.current[liveProcessRefIdx] = el; }}
                      >
                        <ProcessDetailsGroup
                          turnKey={foldKey}
                          legacyTurnKey={groupKey}
                          messageCount={liveMessageCount}
                          toolCallCount={liveToolCount}
                          live
                          liveStep={livePhase}
                          liveSince={liveSince}
                          hasBody={hasLiveBody}
                          defaultExpanded
                          scrollContainerRef={scrollContainerRef}
                          t={t}
                        >
                          {liveProcessViews}
                          {streamingProcessReply}
                        </ProcessDetailsGroup>
                      </div>,
                    );
                  }
                  // The answer is a transcript row with the same key from the
                  // first streamed token through settling. Between message_end
                  // and agent_settled the persisted final message already
                  // exists; it stays in this answer slot, never folded into the
                  // process group above (which would also hide it in a collapsed
                  // or peeked group and clamp the reader's scroll).
                  if (finalAssistantIdx !== -1 && finalAnswerMessage) {
                    rendered.push(renderMessage(finalAssistantIdx, {
                      messageOverride: finalAnswerMessage,
                      keyOverride: answerKey,
                      answerSlot: true,
                      answerStore: streamingStore,
                      answerTurnKey: processGroupKey,
                      writtenFiles,
                      turnDurationMs: liveProcessViews.length === 0 ? turnDurationMs : undefined,
                      recoverTruncation: endIdx === messages.length && !isStreaming && !hasAssistantAnswer(finalAnswerMessage),
                    }));
                  } else {
                    rendered.push(renderLiveAnswerOnly(answerKey, processGroupKey));
                  }
                  liveAnswerRendered = true;
                  idx = endIdx;
                  continue;
                }

                if (finalAssistantIdx === -1) {
                  for (let renderIdx = groupStartIdx; renderIdx < endIdx; renderIdx++) {
                    rendered.push(renderMessage(renderIdx));
                  }
                  idx = endIdx;
                  continue;
                }

                if (hasAnchor) rendered.push(renderMessage(userIdx));

                const processViews: ReactNode[] = [];
                // processViews also holds the notice lines of steps that show nothing else.
                let processMessageCount = 0;
                let processToolCount = 0;
                let processRefIdx: number | undefined;
                let revealProcess = false;
                // The steps' labels show above the fold, folded or not; the
                // final message's go above its answer.
                const processLabels: string[] = [];

                for (let processIdx = userIdx + 1; processIdx <= finalAssistantIdx; processIdx++) {
                  const processMessage = messages[processIdx];
                  if (processMessage.role === "custom") {
                    // Not counted either: a turn whose only extra is a hidden message has no process details.
                    if (isHiddenCustomMessage(processMessage)) continue;
                    revealProcess ||= Boolean(pendingSearchScroll && pendingSearchScroll.entryId === entryIds[processIdx]);
                    processMessageCount += 1;
                    processLabels.push(...(messageLabels?.[processIdx] ?? []));
                    processViews.push(renderMessage(processIdx, { attachRef: false, keyPrefix: "process", withLabels: false, showTurnChanges: false }));
                    continue;
                  }
                  if (processMessage.role !== "assistant") {
                    processLabels.push(...(messageLabels?.[processIdx] ?? []));
                    continue;
                  }
                  const message = processIdx === finalAssistantIdx && finalViews ? finalViews.process : processMessage;
                  // The final message's notices go under its answer when it has one.
                  const withNotices = processIdx !== finalAssistantIdx || !finalAnswerMessage;
                  if (withNotices) processLabels.push(...(messageLabels?.[processIdx] ?? []));
                  const blocks = getDisplayableAssistantBlocks(message);
                  if (blocks.length === 0) {
                    const notices = withNotices ? getTranscriptNotices(processMessage) : [];
                    if (notices.length > 0) processViews.push(<TranscriptNoticeLines key={`process-notices-${messageKeys[processIdx]}`} notices={notices} />);
                    continue;
                  }
                  processRefIdx ??= visibleRefIndexByMessage.get(processIdx);
                  processToolCount += countToolCallBlocks(blocks);
                  processMessageCount += 1;
                  revealProcess ||= Boolean(pendingSearchScroll && entryIds[processIdx] === pendingSearchScroll.entryId && (!searchBlock || blocks.includes(searchBlock)));
                  processViews.push(renderMessage(processIdx, {
                    attachRef: false,
                    keyPrefix: "process",
                    messageOverride: message,
                    showTimestamp: false,
                    withNotices,
                    withLabels: false,
                    showTurnChanges: false,
                  }));
                }

                const processLabelMark = processLabels.length > 0
                  ? <EntryLabelMark key={`process-labels-${messageKeys[groupStartIdx]}`} labels={processLabels} align="start" />
                  : null;
                // Only notice lines, from steps that show nothing else: no fold for them.
                if (processMessageCount === 0) {
                  if (processLabelMark) rendered.push(processLabelMark);
                  rendered.push(...processViews);
                } else if (processViews.length > 0) {
                  const answered = collapsesProcessDetails(finalAnswerMessage);
                  const processCacheMisses = summarizeCacheMisses(messages.slice(userIdx + 1, finalAnswerMessage ? finalAssistantIdx : finalAssistantIdx + 1));
                  const wasLive = liveTurnKeysRef.current.has(foldKey);
                  rendered.push(
                    <div
                      key={`process-group-${processGroupKey}`}
                      ref={processRefIdx === undefined ? undefined : (el) => { messageRefs.current[processRefIdx] = el; }}
                    >
                      {processLabelMark}
                      <ProcessDetailsGroup
                        turnKey={foldKey}
                        legacyTurnKey={groupKey}
                        messageCount={processMessageCount}
                        toolCallCount={processToolCount}
                        durationMs={turnDurationMs}
                        cacheMisses={processCacheMisses}
                        defaultExpanded={!answered || wasLive}
                        reveal={revealProcess}
                        scrollContainerRef={scrollContainerRef}
                        t={t}
                      >
                        {processViews}
                      </ProcessDetailsGroup>
                    </div>,
                  );
                }

                if (finalAnswerMessage) {
                  rendered.push(renderMessage(finalAssistantIdx, {
                    messageOverride: finalAnswerMessage,
                    keyOverride: answerKey,
                    answerSlot: true,
                    answerStore: null,
                    answerTurnKey: processGroupKey,
                    writtenFiles,
                    // Without process details the turn's time goes under the answer.
                    turnDurationMs: processViews.length === 0 ? turnDurationMs : undefined,
                    recoverTruncation: endIdx === messages.length && !isStreaming && !hasAssistantAnswer(finalAnswerMessage),
                  }));
                } else {
                  // A missing answer still has a turn's artifacts: show them
                  // under the process group when there is no answer slot of
                  // their own.
                  const finalEntryId = entryIds[finalAssistantIdx];
                  const checkpoint = finalEntryId ? turnCheckpoints.get(finalEntryId) : undefined;
                  const turnCheckpoint = checkpoint && turnSessionId
                    ? { sessionId: turnSessionId, oid: checkpoint.oid, files: checkpoint.files }
                    : undefined;
                  if (turnCheckpoint || writtenFiles.length > 0) {
                    rendered.push(
                      <div key={`turn-artifacts-${processGroupKey}`} style={{ marginBottom: 16 }}>
                        <TurnArtifacts
                          checkpoint={turnCheckpoint}
                          writtenFiles={writtenFiles}
                          missingPaths={missingWrittenPaths}
                          onOpenFile={onOpenFile}
                          onOpenTurnFile={onOpenTurnFile}
                          onOpenArtifacts={onOpenArtifacts}
                        />
                      </div>,
                    );
                  }
                }
                for (let renderIdx = finalAssistantIdx + 1; renderIdx < endIdx; renderIdx++) {
                  rendered.push(renderMessage(renderIdx));
                }
                idx = endIdx;
              }
              const { startIndex } = getVisibleRenderWindow(rendered.length, visibleCount);
              const hasMore = startIndex > 0 || hasEarlierMessages;
              return (
                <>
                  {hasMore && (
                     <div ref={setSentinel} className="py-3 text-center text-xs text-text-muted">
                       {t("chat.loadEarlier")}
                    </div>
                  )}
                  {rendered.slice(startIndex)}
                </>
              );
            })()}
            {!liveAnswerRendered && isStreaming && hasStreamingContent && (
              <div key="message-answer-live-fallback">
                <AnswerView
                  key="message-view-answer-live-fallback"
                  store={streamingStore}
                  message={null}
                  toolResults={toolResultsMap}
                  modelNames={modelNames}
                  cwd={messageCwd}
                  onOpenFile={onOpenFile}
                  onOpenSession={onOpenSession}
                  missingWrittenPaths={missingWrittenPaths}
                  onOpenSubagent={onOpenSubagent}
                  subagentStatuses={subagentStatuses}
                  subagentChildren={subagentChildren}
                  runningToolCallIds={runningToolCallIds}
                  onFork={bashRunning || isNew ? undefined : handleFork}
                  onQuote={chatInputRef?.current ? (text) => chatInputRef.current?.insertQuote(text) : undefined}
                  sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                  onOpenTurnFile={onOpenTurnFile}
                  onOpenArtifacts={onOpenArtifacts}
                />
              </div>
            )}

            {bashRunning && !pendingBash && (
              <div className="py-2 text-[13px] text-text-muted">
                 <span className="animate-[pulse_1.5s_infinite]">{t("chat.runningCommand")}</span>
              </div>
            )}

            {pendingBash && (
              <MessageView
                message={{
                  role: "bashExecution",
                  command: pendingBash.command,
                  output: "",
                  excludeFromContext: pendingBash.excludeFromContext,
                } as BashExecutionMessage}
                sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                onOpenSubagent={onOpenSubagent}
              />
            )}

            </div>
          </div>
        </div>
        </>}
      </div>

      <QuoteSelectionPopover
        enabled={quoteSelectionEnabled}
        rootRef={messageContentRef}
        chatInputRef={chatInputRef}
        sourceSessionId={sessionIdRef.current ?? session?.id}
        onAskInNewChat={onAskInNewChat}
        bashRunning={bashRunning}
        unlockAudio={unlockAudio}
      />

      <div className="relative flex min-h-0 flex-col">
        {!isEmptyNew && (
          <div
            style={{
              position: "absolute",
              bottom: "100%",
              left: 0,
              // Centred over the transcript's column: the scrollbar's gutter stays out.
              right: "var(--chat-scrollbar, 0px)",
              display: "flex",
              justifyContent: "center",
              paddingBottom: 10,
              pointerEvents: "none",
              zIndex: 20,
            }}
          >
            <button
              type="button"
              className={`chat-scroll-to-bottom${active && showScrollToBottom && !pendingScrollRestore ? " is-visible" : ""}`}
              title={t("chat.scrollToLatest")}
              aria-label={t("chat.scrollToLatest")}
              onClick={() => scrollToLatest()}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12l7 7 7-7" />
              </svg>
            </button>
          </div>
        )}
        {/* The project/worktree row right above the composer, on the
            composer's left edge (.new-session-context in app/globals.css; the
            side padding and width are inline here). The brand moved to the
            top of an empty new session, with the usage tips. */}
        {isEmptyNew && (
          <div className="new-session-hero" style={{ paddingLeft: 16, paddingRight: 16 }}>
            <div className="new-session-hero-inner" style={{ maxWidth: "var(--chat-content-max-width, 820px)" }}>
              {newSessionContextBar}
            </div>
          </div>
        )}
        {chatInputElement}
        <ExtensionStatusBar
          statuses={extensionStatuses}
          widgets={extensionWidgets}
          onCommand={handleSend}
          commandsDisabled={sessionBusy}
        />
      </div>
      </div>
      {/* The chat's history rail and inline outline: real layout columns on the
          right, so opening the outline shrinks the chat instead of covering it. */}
      {!isMobile && !pendingScrollRestore && !isEmptyNew && (
        <ChatMinimap
          messages={messages}
          getStreamingMessage={getStreamingMessage}
          scrollContainer={scrollContainerRef}
          messageRefs={messageRefs}
          onRevealHistory={revealHistoryForMinimap}
          onLoadEarlier={hasEarlierMessages && historyCursor ? loadEarlierForMinimap : undefined}
          loadingEarlier={loadingEarlier}
          turnsBefore={earlierTurnCount}
          messageLabels={messageLabels}
        />
      )}
      {forkPickerOpen && (
        <DirectoryPicker
          busy={forkPickerBusy}
          error={forkPickerError}
          onCancel={() => {
            setForkPickerOpen(false);
            setForkPickerError(null);
          }}
          onSelect={(path) => {
            setForkPickerError(null);
            setForkPickerBusy(true);
            void forkIntoCwd(path).then((error) => {
              setForkPickerBusy(false);
              if (error) setForkPickerError(error);
              else setForkPickerOpen(false);
            });
          }}
        />
      )}
    </div>
  );
}

/**
 * The streaming message of an optional store. A settled answer row keeps the
 * same component mounted and passes no store, so its DOM is not torn down when
 * the live store clears.
 */
function useOptionalStreamingMessage(store: StreamingStore | null | undefined): AssistantMessage | null {
  const [message, setMessage] = useState<AssistantMessage | null>(() => (
    store ? selectStreamingMessage(store.getState()) : null
  ));
  useLayoutEffect(() => {
    if (!store) {
      setMessage(null);
      return;
    }
    const update = () => setMessage(selectStreamingMessage(store.getState()));
    update();
    return store.subscribe(update);
  }, [store]);
  return store ? message : null;
}

type AnswerViewProps = Omit<ComponentProps<typeof MessageView>, "message" | "isStreaming" | "showStreamingMetrics"> & {
  store?: StreamingStore | null;
  message?: AgentMessage | null;
};

/**
 * A turn's answer, whether still streaming from the live store or already the
 * persisted final assistant message. Both cases render the same MessageView, so
 * message_end swaps its props instead of unmounting the markdown DOM.
 */
const AnswerView = memo(function AnswerView({ store, message, ...props }: AnswerViewProps) {
  const streamingMessage = useOptionalStreamingMessage(store);
  const copyRef = useRef<{ blocks: AssistantContentBlock[]; message: AssistantMessage } | null>(null);
  let active: AssistantMessage | null = message?.role === "assistant" ? message as AssistantMessage : null;
  let streaming = false;
  if (streamingMessage) {
    const { answerBlocks } = splitFinalAssistantBlocks(streamingMessage, { isStreaming: true });
    if (answerBlocks.length === 0) {
      copyRef.current = null;
    } else {
      const previous = copyRef.current;
      const unchanged = previous
        && previous.message.provider === streamingMessage.provider
        && previous.message.model === streamingMessage.model
        && previous.message.timestamp === streamingMessage.timestamp
        && previous.blocks.length === answerBlocks.length
        && previous.blocks.every((block, index) => block === answerBlocks[index]);
      if (!unchanged) {
        copyRef.current = { blocks: answerBlocks, message: { ...streamingMessage, content: answerBlocks } };
      }
      active = copyRef.current!.message;
      streaming = true;
    }
  }
  if (!active) return null;
  return (
    <MessageView
      {...props}
      message={active}
      isStreaming={streaming}
      showStreamingMetrics={streaming}
    />
  );
});

// One part of the reply being streamed: a chunk re-renders only these views,
// and its process and answer copies keep stable objects while the other part
// grows so its memoized MessageView can skip the work.
const StreamingReply = memo(function StreamingReply({ part, store, toolResults, modelNames, cwd, onOpenFile, onOpenSession, onOpenSubagent, subagentStatuses, subagentChildren, runningToolCallIds }: {
  part: "process" | "answer";
  store: StreamingStore;
  toolResults: Map<string, ToolResultMessage>;
  modelNames: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** Open a session quoted by a `#` reference. */
  onOpenSession?: (sessionId: string) => void;
  onOpenSubagent?: (sessionId: string, label: string) => void;
  subagentStatuses?: Readonly<Record<string, SubagentSessionStatus>>;
  subagentChildren?: readonly SubagentChildSummary[];
  runningToolCallIds?: ReadonlySet<string>;
}) {
  const message = useStreamingSelector(store, selectStreamingMessage);
  const copyRef = useRef<{ blocks: AssistantContentBlock[]; message: AssistantMessage } | null>(null);
  if (!message) {
    copyRef.current = null;
    return null;
  }
  const split = splitFinalAssistantBlocks(message, { isStreaming: true });
  const blocks = part === "process" ? split.processBlocks : split.answerBlocks;
  if (blocks.length === 0) {
    copyRef.current = null;
    return null;
  }
  const previous = copyRef.current;
  const unchanged = previous
    && previous.message.provider === message.provider
    && previous.message.model === message.model
    && previous.message.timestamp === message.timestamp
    && previous.blocks.length === blocks.length
    && previous.blocks.every((block, index) => block === blocks[index]);
  if (!unchanged) {
    copyRef.current = { blocks, message: { ...message, content: blocks } };
  }
  // The reply's token count and rate are one set of live metrics: once answer
  // blocks exist the answer view carries them and the process view drops them,
  // so a streaming answer does not show two counters and speed badges.
  const showStreamingMetrics = part === "answer" || split.answerBlocks.length === 0;
  return <MessageView message={copyRef.current!.message} toolResults={toolResults} isStreaming showStreamingMetrics={showStreamingMetrics} modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSession={onOpenSession} onOpenSubagent={onOpenSubagent} subagentStatuses={subagentStatuses} subagentChildren={subagentChildren} runningToolCallIds={runningToolCallIds} />;
});

// A one-line notice is exactly as tall as its entrance animation pins it, and
// its line sits dead centre: the two 1px borders, a 21px line box (14px at
// line-height 1.5) and this padding twice add up to 60px. Letting the card's
// min-height take the leftover instead leaves the top-aligned text 4.5px above
// the centre, since the rest of the leftover stays under it.
const NOTICE_MIN_HEIGHT_PX = 60;
const NOTICE_LINE_BOX_PX = 21;
const NOTICE_TEXT_PADDING_Y_PX = (NOTICE_MIN_HEIGHT_PX - 2 - NOTICE_LINE_BOX_PX) / 2;
// Toast 整体高度上限；文本区高度上限 = 整体上限 - 上下边框（全局 box-sizing: border-box，
// 文本区的 max-height 已包含它自己的上下 padding，不能再减一次）
const NOTICE_MAX_HEIGHT_PX = 500;
const NOTICE_TEXT_MAX_HEIGHT_PX = NOTICE_MAX_HEIGHT_PX - 2;

function NoticeShelf({ notices, floating = false, onPauseChange, onClose, closeLabel }: {
  notices: NoticeItem[];
  floating?: boolean;
  onPauseChange?: Dispatch<SetStateAction<string | null>>;
  onClose: (id: string) => void;
  closeLabel: string;
}) {
  if (notices.length === 0) return null;
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        // Right-anchored: every toast's right edge aligns here, widths extend leftward
        alignItems: "flex-end",
        marginBottom: floating ? 0 : 10,
        // Never taller than the box it floats in, the transcript's above the
        // composer: a stack that does not fit scrolls there (#1780). The scroll
        // box clips, so its padding keeps the cards' shadows inside it.
        ...(floating ? {
          maxHeight: "100%",
          overflowY: "auto",
          overscrollBehavior: "contain",
          scrollbarWidth: "thin",
          padding: "4px 12px 24px",
          marginTop: -4,
          marginLeft: -12,
          marginRight: -12,
        } as const : {}),
      }}
    >
      {notices.map((notice, index) => {
        const color = notice.type === "error"
          ? "var(--danger)"
          : notice.type === "warning"
            ? "var(--warning)"
            : notice.type === "success"
              ? "#10b981"
              : "var(--accent)";
        // A notice lets go of its own hold only: the pointer may already rest on another.
        const letGo = () => onPauseChange?.((held) => (held === notice.id ? null : held));
        return (
          <div
            key={notice.id}
            className="notice-shelf-item"
            onMouseEnter={() => onPauseChange?.(notice.id)}
            // A click focuses the text too, but its focus holds no notice: it stays when the
            // pointer leaves, and the notice would never go. The keyboard's does, and so does
            // a tap where nothing hovers: a phone has no other way to keep one for reading.
            onMouseLeave={(event) => {
              if (!event.currentTarget.querySelector(":focus-visible")) letGo();
            }}
            onFocus={(event) => {
              if (event.target.matches(":focus-visible") || !window.matchMedia?.("(hover: hover)").matches) onPauseChange?.(notice.id);
            }}
            onBlur={(event) => {
              if (!event.currentTarget.matches(":hover")) letGo();
            }}
            style={{
              display: "flex",
              // Top-align children so the type dot sits by the first line on multi-line toasts
              alignItems: "flex-start",
              gap: 10,
              minHeight: NOTICE_MIN_HEIGHT_PX,
              height: "auto",
              // 整体高度上限：超出后由文本区内部滚动承担（见下方 span 的 overflowY），
              // 容器自身保持 hidden，小圆点固定在顶部不随文本滚动
              maxHeight: NOTICE_MAX_HEIGHT_PX,
              // The floating wrapper is pointerEvents:"none" (click-through by design),
              // so the toast itself must opt back into interactivity or hover events never reach it
              pointerEvents: "auto",
              marginBottom: index === notices.length - 1 ? 0 : 6,
              // Each card keeps its height; the shelf scrolls instead of squeezing them
              flexShrink: 0,
              overflow: "hidden",
              borderRadius: 14,
              border: "1px solid color-mix(in srgb, var(--border) 70%, transparent)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              width: "fit-content",
              maxWidth: "min(100%, 620px)",
              boxShadow: floating
                ? "0 1px 2px rgba(15,23,42,0.05), 0 10px 28px -14px rgba(15,23,42,0.24)"
                : "0 1px 2px rgba(15,23,42,0.04), 0 8px 24px -12px rgba(15,23,42,0.10)",
              fontSize: 14,
              lineHeight: 1.5,
              transformOrigin: "top right",
              // Use backwards fill for the entrance animation so height styles return to
              // inline styles once it finishes; otherwise the keyframe's fixed 60px would
              // stick around in fill mode and permanently clamp the expanded toast
              animation: notice.exiting
                ? "notice-shelf-out 0.18s ease-in forwards"
                : "notice-shelf-in 0.18s ease-out backwards",
              padding: "0 12px",
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                background: color,
                flexShrink: 0,
                // Align with the optical center of the first text line: the text's
                // vertical padding + (21px line box - 7px dot) / 2
                marginTop: NOTICE_TEXT_PADDING_Y_PX + 7,
              }}
            />
            {/* Full text by default: pre-line preserves \n (nowrap/normal collapse
                newlines into spaces) and long lines wrap instead of truncating;
                content taller than the cap scrolls inside the text area */}
            <span
              tabIndex={0}
              style={{ padding: `${NOTICE_TEXT_PADDING_Y_PX}px 0`, minWidth: 0, maxWidth: "100%", maxHeight: NOTICE_TEXT_MAX_HEIGHT_PX, overflowY: "auto", scrollbarWidth: "thin", whiteSpace: "pre-line", wordBreak: "break-word" }}
            >
              {splitNoticeText(notice.message).map((part, partIndex) => part.kind === "art" ? (
                // A terminal QR code or bar (#755): every space kept, rows touching, and a
                // font stack whose first font has the blocks too (the bundled Noto subset
                // has none, so spaces and blocks would come from fonts of different widths).
                <span
                  key={partIndex}
                  style={{
                    display: "inline-block",
                    verticalAlign: "top",
                    maxWidth: "100%",
                    overflowX: "auto",
                    whiteSpace: "pre",
                    fontFamily: "Menlo, Consolas, 'DejaVu Sans Mono', monospace",
                    lineHeight: 1,
                    color: "var(--text)",
                  }}
                >
                  {part.text}
                </span>
              ) : part.text)}
            </span>
            <button
              type="button"
              className="notice-shelf-close"
              aria-label={closeLabel}
              title={closeLabel}
              onClick={() => onClose(notice.id)}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

type ExtensionDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;

function getExtensionDialogSummary(request: ExtensionDialogRequest): string | undefined {
  if (request.method === "select" && request.options.length > 0) return stripAnsi(request.options[0]);
  if (request.method === "confirm") {
    const firstLine = stripAnsi(request.message).split("\n").find((line) => line.trim());
    return firstLine?.trim();
  }
  return undefined;
}

/** "+N more": requests of the same kind queued behind the one on screen, each shown once that one closes. */
function ExtensionWaitingCount({ count }: { count: number }) {
  const { t } = useI18n();
  if (count <= 0) return null;
  return (
    <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", whiteSpace: "nowrap", flexShrink: 0 }}>
      {t("chat.extensionMoreWaiting", { count })}
    </span>
  );
}

/** Corner brackets pointing outward; when expanded they point inward (restore). */
function ExtensionSizeIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {expanded
        ? <path d="M3.5 1v2.5H1M6.5 1v2.5H9M6.5 9v-2.5H9M3.5 9v-2.5H1" />
        : <path d="M1 3.5V1h2.5M6.5 1H9v2.5M9 6.5V9H6.5M3.5 9H1V6.5" />}
    </svg>
  );
}

function ExtensionDialog({
  request,
  waitingCount,
  onRespond,
}: {
  request: ExtensionDialogRequest;
  /** Further dialogs queued behind this one; each opens after this one is answered. */
  waitingCount: number;
  onRespond: (request: ExtensionDialogRequest, response: { value: string } | { confirmed: boolean } | { cancelled: true }) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(request.method === "editor" ? request.prefill ?? "" : "");
  const [collapsed, setCollapsed] = useState(false);
  // Dialogs open at the historical width and grow only when their own content cannot
  // fit (a code block or table that would scroll sideways), so no extension has to ask
  // for room. The maximize button is the user's own override for this dialog (#947).
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [fitWidth, setFitWidth] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const toggleFull = useCallback(() => setFull((prev) => !prev), []);
  const [now, setNow] = useState(() => Date.now());
  const focusFirstOption = useCallback((element: HTMLDivElement | null) => element?.focus(), []);
  const summary = getExtensionDialogSummary(request);
  const remainingSeconds = request.expiresAt === undefined
    ? null
    : Math.max(0, Math.ceil((request.expiresAt - now) / 1000));

  useLayoutEffect(() => {
    if (collapsed) return;
    const dialog = dialogRef.current;
    const title = titleRef.current;
    const body = bodyRef.current;
    if (!dialog || !title || !body) return;
    let disposed = false;
    const fit = () => {
      if (disposed) return;
      // The title is Markdown too, and `select` has no message: its table or fence is often there.
      const blocks = [title, body].flatMap((part) => Array.from(part.querySelectorAll<HTMLElement>("pre, .markdown-table-wrap")));
      if (blocks.length === 0) return;
      // Code fences wrap their long lines; measured unwrapped, they still widen
      // the dialog as far as the screen allows and wrap only past that. The
      // class is an attribute change, which the observer below does not watch.
      dialog.classList.add("extension-dialog-measuring");
      const overflows = blocks.map((block) => block.scrollWidth - block.clientWidth);
      dialog.classList.remove("extension-dialog-measuring");
      const needed = fitExtensionDialogWidth(dialog.offsetWidth, overflows);
      // Only ever grow: shrinking again would make the dialog jump while it is read.
      if (needed !== null) setFitWidth((prev) => (prev !== null && prev >= needed ? prev : needed));
    };
    fit();
    // Highlighted code replaces its plain fallback after the first paint, and a web
    // font can change glyph widths once it arrives.
    // Not the whole dialog: its header's countdown changes every second.
    const mutations = new MutationObserver(fit);
    mutations.observe(title, { childList: true, subtree: true, characterData: true });
    mutations.observe(body, { childList: true, subtree: true, characterData: true });
    void document.fonts?.ready.then(fit);
    return () => {
      disposed = true;
      mutations.disconnect();
    };
  }, [collapsed]);

  useEffect(() => {
    if (request.expiresAt === undefined) return;
    // The server closes expired requests via extension_ui_closed.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request.expiresAt]);

  const countdown = remainingSeconds !== null && (
    <span style={{ fontSize: 11, color: "var(--text-dim)", whiteSpace: "nowrap", flexShrink: 0 }}>
      {t("chat.extensionExpiresIn", { seconds: remainingSeconds })}
    </span>
  );

  const submitValue = () => {
    if (request.method === "confirm") {
      onRespond(request, { confirmed: true });
    } else {
      onRespond(request, { value });
    }
  };

  return (
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onRespond(request, { cancelled: true });
      }}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 90,
        display: "flex",
        alignItems: collapsed ? "flex-start" : "center",
        justifyContent: "center",
        padding: 20,
        pointerEvents: "none",
      }}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          style={{
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
            gap: 10,
            maxWidth: "min(560px, 100%)",
            width: "100%",
            padding: "10px 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.18)",
            color: "var(--text)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", flexShrink: 0 }}>
            {t("chat.extensionPending")}
          </span>
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {stripAnsi(request.title)}
          </span>
          {summary && (
            <span style={{ fontSize: 12, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "34%", flexShrink: 1 }}>
              {summary}
            </span>
          )}
          <ExtensionWaitingCount count={waitingCount} />
          {countdown}
          <span style={{ fontSize: 12, color: "var(--text-muted)", flexShrink: 0 }}>
            {t("chat.extensionExpand")}
          </span>
        </button>
      ) : (
      <div
        ref={dialogRef}
        role="dialog"
        aria-label={stripAnsi(request.title)}
        style={{
          pointerEvents: "auto",
          // "Full" fills the content region above the composer: the overlay is inset:0 with
          // 20px padding, so 100% keeps that breathing room without covering the input.
          width: full ? "100%" : `min(${fitWidth ?? EXTENSION_DIALOG_BASE_WIDTH}px, 100%)`,
          maxHeight: full ? "100%" : "min(760px, 100%)",
          display: "flex",
          flexDirection: "column",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
          overflow: "hidden",
        }}
      >
        <div style={{ flexShrink: 1, minHeight: 0, display: "flex", alignItems: "flex-start", gap: 8, padding: "12px 14px", borderBottom: "1px solid var(--border)", maxHeight: "50vh", overflowY: "auto" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {/* select/input/editor have no separate message field, so extensions put
                multi-line text, tables and fences here. Markdown like the confirm message
                and the options, with every line break and indent kept as pi's TUI shows them. */}
            <div ref={titleRef} style={{ color: "var(--text)", overflowWrap: "anywhere" }}>
              <MarkdownBody className="extension-dialog-title" keepTextLayout>{stripAnsi(request.title)}</MarkdownBody>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 3, color: "var(--text-dim)", fontSize: 11, fontFamily: "var(--font-mono)" }}>
              <span>{t("chat.extensionRequest")}</span>
              <ExtensionWaitingCount count={waitingCount} />
              {countdown}
            </div>
          </div>
          <button
            type="button"
            onClick={toggleFull}
            title={full ? t("chat.extensionRestoreSize") : t("chat.extensionMaximize")}
            aria-label={full ? t("chat.extensionRestoreSize") : t("chat.extensionMaximize")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 28,
              height: 28,
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <ExtensionSizeIcon expanded={full} />
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-expanded={true}
            title={t("chat.extensionCollapse")}
            aria-label={t("chat.extensionCollapse")}
            style={{
              display: "grid",
              placeItems: "center",
              width: 28,
              height: 28,
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg-panel)",
              color: "var(--text-muted)",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          </button>
        </div>

        <div
          ref={bodyRef}
          style={{
            padding: 14,
            flex: "1 1 auto", minHeight: 0, overflowY: "auto",
          }}
        >
          {request.method === "confirm" && (
            <MarkdownBody>{stripAnsi(request.message)}</MarkdownBody>
          )}
          {request.method === "select" && (
            <div
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(event.key)) return;
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-extension-option]"));
                const index = buttons.indexOf(event.target as HTMLElement);
                if (index < 0) return;
                event.preventDefault();
                const next = event.key === "Home" ? 0
                  : event.key === "End" ? buttons.length - 1
                  : (index + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
                buttons[next].focus({ preventScroll: true });
                buttons[next].scrollIntoView({ block: "nearest" });
              }}
              style={{ display: "grid", gap: 8 }}
            >
              {request.options.map((option, index) => (
                <div
                  key={option}
                  role="button"
                  tabIndex={0}
                  data-extension-option
                  aria-label={stripAnsi(option)}
                  ref={index === 0 ? focusFirstOption : undefined}
                  onClick={() => onRespond(request, { value: option })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onRespond(request, { value: option });
                  }}
                  style={{
                    width: "100%",
                    padding: "9px 10px",
                    borderRadius: 7,
                    border: "1px solid var(--border)",
                    background: "var(--bg-panel)",
                    color: "var(--text)",
                    cursor: "pointer",
                    textAlign: "left",
                    fontSize: 13,
                    overflowWrap: "anywhere",
                    // Match the scroller's padding so keyboard navigation never parks the
                    // option flush against the edge, where whole-pixel scroll snapping and
                    // overflow clipping cut off its focus ring.
                    scrollMargin: 14,
                  }}
                >
                  <div inert>
                    <MarkdownBody>{stripAnsi(option)}</MarkdownBody>
                  </div>
                </div>
              ))}
            </div>
          )}
          {request.method === "input" && (
            <input
              autoFocus
              value={value}
              placeholder={request.placeholder}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submitValue();
              }}
              style={{
                width: "100%",
                padding: "9px 10px",
                borderRadius: 7,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                outline: "none",
                fontSize: 13,
              }}
            />
          )}
          {request.method === "editor" && (
            <textarea
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) submitValue();
              }}
              style={{
                width: "100%",
                minHeight: 220,
                padding: 10,
                borderRadius: 7,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                outline: "none",
                resize: "vertical",
                fontSize: 13,
                lineHeight: 1.55,
                fontFamily: "var(--font-mono)",
              }}
            />
          )}
        </div>

        <div style={{ flexShrink: 0, display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 14px", borderTop: "1px solid var(--border)", background: "var(--bg-panel)" }}>
          <button
            autoFocus={request.method === "confirm" || (request.method === "select" && request.options.length === 0)}
            onClick={() => onRespond(request, { cancelled: true })}
            style={{
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              background: "var(--bg)",
              color: "var(--text-muted)",
              cursor: "pointer",
            }}
          >
             {t("chat.cancel")}
          </button>
          {request.method === "confirm" ? (
            <button
              onClick={submitValue}
              style={{
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "var(--accent-contrast)",
                cursor: "pointer",
              }}
            >
               {t("chat.confirm")}
            </button>
          ) : request.method !== "select" ? (
            <button
              onClick={submitValue}
              style={{
                padding: "6px 10px",
                borderRadius: 6,
                border: "1px solid var(--accent)",
                background: "var(--accent)",
                color: "var(--accent-contrast)",
                cursor: "pointer",
              }}
            >
               {t("chat.submit")}
            </button>
          ) : null}
        </div>
      </div>
      )}
    </div>
  );
}

type ExtensionCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;

function ExtensionCustomPanel({
  request,
  waitingCount,
  onInput,
}: {
  request: ExtensionCustomRequest;
  /** Further custom panels queued behind this one; each opens after this one closes. */
  waitingCount: number;
  onInput: (request: ExtensionCustomRequest, data: string) => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const [collapsed, setCollapsed] = useState(false);
  const displayLines = normalizeCustomPanelLines(request.lines);
  const summary = displayLines.map(stripAnsi).find((line) => line.trim())?.trim();

  // On a phone keep the soft keyboard closed when the panel opens; a tap on
  // the panel still focuses the input for typing.
  useEffect(() => {
    if (!collapsed && !isMobile) inputRef.current?.focus();
  }, [collapsed, isMobile]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 95,
        display: "flex",
        alignItems: collapsed ? "flex-start" : "center",
        justifyContent: "center",
        padding: 20,
        pointerEvents: "none",
      }}
    >
      {collapsed ? (
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          style={{
            pointerEvents: "auto",
            display: "flex",
            alignItems: "center",
            gap: 10,
            maxWidth: "min(920px, 100%)",
            width: "100%",
            padding: "10px 12px",
            border: "1px solid var(--border)",
            borderRadius: 8,
            background: "var(--bg)",
            boxShadow: "0 12px 32px rgba(0,0,0,0.18)",
            color: "var(--text)",
            cursor: "pointer",
            textAlign: "left",
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 650, color: "var(--accent)", flexShrink: 0 }}>
            {t("chat.extensionPending")}
          </span>
          <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 }}>
            {t("chat.extensionPanel")}
          </span>
          {summary && (
            <span style={{ fontSize: 12, color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "34%", flexShrink: 1 }}>
              {summary}
            </span>
          )}
          <ExtensionWaitingCount count={waitingCount} />
          <span style={{ fontSize: 12, color: "var(--text-muted)", flexShrink: 0 }}>
            {t("chat.extensionExpand")}
          </span>
        </button>
      ) : (
      <div
        role="dialog"
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("button")) inputRef.current?.focus();
        }}
        style={{
          pointerEvents: "auto",
          position: "relative",
          // The extension already wrapped its lines to the width it asked for; show them
          // whole when that is wider than the usual 920px instead of scrolling sideways.
          width: "max-content",
          minWidth: "min(920px, 100%)",
          maxWidth: "100%",
          maxHeight: "min(760px, 100%)",
          display: "flex",
          flexDirection: "column",
          border: "1px solid var(--border)",
          borderRadius: 8,
          background: "var(--bg)",
          boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
          overflow: "hidden",
          outline: "none",
        }}
      >
        <textarea
          ref={inputRef}
           aria-label={t("chat.extensionInput")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return;
            const data = toTerminalKeyData(event);
            if (!data) return;
            event.preventDefault();
            event.stopPropagation();
            onInput(request, data);
          }}
          onInput={(event) => {
            if (composingRef.current || event.nativeEvent.isComposing) return;
            const text = event.currentTarget.value;
            event.currentTarget.value = "";
            if (text) onInput(request, text);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            const input = event.currentTarget;
            queueMicrotask(() => {
              const text = input.value;
              input.value = "";
              if (text) onInput(request, text);
            });
          }}
          onPaste={(event) => {
            event.preventDefault();
            const text = event.clipboardData.getData("text");
            if (text) onInput(request, asBracketedPaste(text));
          }}
          style={{
            position: "absolute",
            width: 1,
            height: 1,
            padding: 0,
            border: 0,
            opacity: 0,
            pointerEvents: "none",
          }}
        />
        <div style={{ flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", borderBottom: "1px solid var(--border)" }}>
           <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 650 }}>{t("chat.extensionPanel")}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ExtensionWaitingCount count={waitingCount} />
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-expanded={true}
              title={t("chat.extensionCollapse")}
              aria-label={t("chat.extensionCollapse")}
              style={{
                display: "grid",
                placeItems: "center",
                width: 28,
                height: 28,
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text-muted)",
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="2 3.5 5 6.5 8 3.5" />
              </svg>
            </button>
            <button
              // A TUI component gets Esc: pi's cancel key, the one extensions listen
              // for (pi-system-prompt closes on Esc or q, not Ctrl+C). One that ignores
              // it stays open, so its keys go back to it.
              onClick={() => {
                onInput(request, "\x1b");
                inputRef.current?.focus();
              }}
              style={{
                padding: "5px 9px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text-muted)",
                cursor: "pointer",
                fontSize: 12,
              }}
            >
               {t("chat.close")}
            </button>
          </div>
        </div>
        <pre
          style={{
            margin: 0,
            padding: 14,
            minHeight: 0,
            overflow: "auto",
            background: "var(--bg-panel)",
            color: "var(--text)",
            fontFamily: "var(--font-mono)",
            fontSize: 13,
            lineHeight: 1.45,
            whiteSpace: "pre",
          }}
        >
          <AnsiText text={displayLines.join("\n")} cells />
        </pre>
      </div>
      )}
    </div>
  );
}
