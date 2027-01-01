"use client";

import { useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import { useHighlightedSegments } from "@/hooks/useHighlightedSegments";
import { useDiffOptions } from "@/lib/diff-options";
import {
  endFileDraft,
  getFileDraft,
  isFileDraftDirty,
  markFileDraftConflict,
  markFileDraftSaved,
  replaceFileDraft,
  setFileDraftText,
  startFileDraft,
  useFileDraft,
} from "@/lib/file-edit-drafts";
import type { FileEditRead } from "@/lib/api-types";
import { copyText } from "@/lib/clipboard";
import { FileEditor } from "./FileEditor";
import { DiffOptionsMenu } from "./DiffOptionsMenu";
import { DiffFileBody } from "./GitDiffView";
import { FoldGlyph } from "./DiffFoldGlyph";
import { ImageDiff } from "./GitWorkspace";
import { CodeViewIcon } from "./SidebarIcons";
import {
  DOCX_PREVIEW_MAX_BYTES,
  HTML_PREVIEW_MAX_BYTES,
  getFileExt,
  isAudioPath,
  isDocumentPreviewPath,
  isImagePath,
  isVideoPath,
} from "@/lib/file-types";
import { encodeFilePathForApi, getFileDirectory, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { fileVersion, fileVersionChanged } from "@/lib/file-version";
import { htmlPreviewDocument } from "@/lib/html-preview-document";
import { useAgentRunning } from "@/hooks/useAgentRunning";
import { pageId } from "@/lib/page-debug";
import { subscribe } from "@/lib/stream-bus";
import { parsePdfPageFragment, resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLineRange, type FileLinkTarget } from "@/lib/file-links";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import { isExternalMarkdownHref, jumpToMarkdownFragment, markdownAppUrlTransform, markdownPreviewRehypePlugins, markdownPreviewRemarkPlugins, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown";
import { CodeBlock, MermaidBlock } from "./MermaidBlock";
import { DatasetViewer } from "./DatasetViewer";
import { isDatasetPath } from "@/lib/dataset-types";
import { FrontmatterCard } from "./FrontmatterCard";
import { MarkdownContentsButton } from "./MarkdownContentsButton";
import {
  DIFF_CONTEXT_MAX,
  DIFF_CONTEXT_START,
  NO_GAPS_OPEN,
  parseUnifiedPatch,
  revealGap,
  type DiffFold,
  type ExpandGapHandler,
  type GapReveal,
  type SplitDiffFile,
} from "@/lib/patch";
import type { CheckpointDiffSource, GitFileDiffResponse } from "@/lib/git-types";
import { useI18n } from "@/hooks/useI18n";
import { useMathPlugins } from "@/hooks/useMathPlugins";
import { useShortcuts } from "@/hooks/shortcuts-context";
import {
  resolveInitialFileDisplayMode,
  resolveInitialWrapLines,
  type FileViewerDisplayMode as DisplayMode,
  type FileViewerState,
} from "@/lib/file-viewer-state";
import type { MessageKey } from "@/lib/i18n/types";

export type { FileViewerState } from "@/lib/file-viewer-state";

interface Props {
  filePath: string;
  cwd?: string;
  sourceSessionId?: string | null;
  /** Show a turn's checkpoint diff instead of the Git worktree diff. */
  diffSource?: CheckpointDiffSource;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  /** Insert this file's relative path into the chat input (a mention). */
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  /** Switch to the main Code view with this file open (the artifacts pane). */
  onOpenInCode?: () => void;
  /** Bumped by the code view's refresh action; re-reads the file in place. */
  refreshKey?: number;
  gitRefreshKey?: number;
  initialDisplayMode?: DisplayMode;
  /** PDF page to open on first render (`#page=N` from a markdown link). */
  initialPage?: number;
  /** Source lines to show and mark on first render (`:42`, `:10-20` from a link). */
  initialLines?: FileLineRange;
  initialState?: FileViewerState;
  onStateChange?: (state: FileViewerState) => void;
  watchEnabled?: boolean;
}

/** Run `reload` when an external refresh key changes, never on first mount. */
function useExternalRefresh(refreshKey: number | undefined, reload: () => void): void {
  const seenRef = useRef(refreshKey);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    if (refreshKey === undefined || refreshKey === seenRef.current) return;
    seenRef.current = refreshKey;
    reloadRef.current();
  }, [refreshKey]);
}

interface FileData {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
  // A NUL in the first bytes (lib/text-preview.ts): no text view, only the download.
  binary?: boolean;
  // An HTML file's directory as a capability URL: the base its preview's
  // relative and root-absolute assets resolve through.
  previewBase?: string;
}

interface CachedFileData {
  data: FileData;
  chars: number;
}

const FILE_DATA_CACHE_LIMIT = 24;
const FILE_DATA_CACHE_CHARS = 16_000_000;
const fileDataCache = new Map<string, CachedFileData>();
let fileDataCacheChars = 0;

function fileDataCacheKey(filePath: string, sourceSessionId?: string | null): string {
  return `${sourceSessionId ?? ""}\u0000${filePath}`;
}

function readFileDataCache(filePath: string, sourceSessionId?: string | null): FileData | null {
  const key = fileDataCacheKey(filePath, sourceSessionId);
  const entry = fileDataCache.get(key);
  if (!entry) return null;
  fileDataCache.delete(key);
  fileDataCache.set(key, entry);
  return entry.data;
}

function writeFileDataCache(filePath: string, sourceSessionId: string | null | undefined, data: FileData): void {
  const key = fileDataCacheKey(filePath, sourceSessionId);
  const previous = fileDataCache.get(key);
  if (previous) {
    fileDataCacheChars -= previous.chars;
    fileDataCache.delete(key);
  }
  const chars = data.content.length;
  fileDataCache.set(key, { data, chars });
  fileDataCacheChars += chars;
  while (fileDataCache.size > FILE_DATA_CACHE_LIMIT || fileDataCacheChars > FILE_DATA_CACHE_CHARS) {
    const oldest = fileDataCache.keys().next().value;
    if (oldest === undefined) break;
    const entry = fileDataCache.get(oldest);
    fileDataCache.delete(oldest);
    if (entry) fileDataCacheChars -= entry.chars;
  }
}

interface CachedGitDiff {
  value: GitFileDiffResponse | null;
  storedAt: number;
}

const GIT_DIFF_CACHE_LIMIT = 48;
const GIT_DIFF_CACHE_TTL_MS = 60_000;
const gitDiffCache = new Map<string, CachedGitDiff>();

function readGitDiffCache(
  url: string,
  immutable: boolean,
): { hit: boolean; value: GitFileDiffResponse | null } {
  const entry = gitDiffCache.get(url);
  if (!entry) return { hit: false, value: null };
  if (!immutable && Date.now() - entry.storedAt > GIT_DIFF_CACHE_TTL_MS) {
    gitDiffCache.delete(url);
    return { hit: false, value: null };
  }
  // Refresh insertion order so the least recently used entry is evicted first.
  gitDiffCache.delete(url);
  gitDiffCache.set(url, entry);
  return { hit: true, value: entry.value };
}

function writeGitDiffCache(url: string, value: GitFileDiffResponse | null): void {
  const previous = gitDiffCache.get(url);
  if (previous) gitDiffCache.delete(url);
  gitDiffCache.set(url, { value, storedAt: Date.now() });
  while (gitDiffCache.size > GIT_DIFF_CACHE_LIMIT) {
    const oldest = gitDiffCache.keys().next().value;
    if (oldest === undefined) break;
    gitDiffCache.delete(oldest);
  }
}

function buildGitDiffUrl(
  path: string,
  context: number,
  cwd: string | undefined,
  diffSource: CheckpointDiffSource | undefined,
  hideWhitespace: boolean,
): string {
  if (diffSource) {
    const params = new URLSearchParams({ rev: diffSource.oid, path, context: String(context) });
    if (hideWhitespace) params.set("whitespace", "ignore");
    return `/api/sessions/${encodeURIComponent(diffSource.sessionId)}/checkpoints/diff?${params.toString()}`;
  }
  const params = new URLSearchParams({ cwd: cwd ?? "", path, context: String(context) });
  if (hideWhitespace) params.set("whitespace", "ignore");
  return `/api/git/diff?${params.toString()}`;
}

const SOURCE_HIGHLIGHT_MAX_LINES = 10_000;
// The sticky gutter is repositioned by the browser on every scroll event. Keep
// it for short views; a 10,000-row file scrolls with a plain gutter instead.
const SOURCE_PINNED_MAX_LINES = 1_000;

const EDIT_BLOCK_KEYS: Record<string, MessageKey> = {
  size: "files.notEditableSize",
  encoding: "files.notEditableEncoding",
  binary: "files.notEditableBinary",
  symlink: "files.notEditableSymlink",
  access: "files.notEditableAccess",
};

const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 13,
  lineHeight: 1.6,
};

// `lineHeight` is FILE_CODE_STYLE's 13px * 1.6, so both columns share one line
// box; a code-font change must move it with fontSize.
const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  width: 48,
  minWidth: 48,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--code-punctuation)",
  background: "var(--code-gutter-bg)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "20.8px",
  flexShrink: 0,
  verticalAlign: "top",
};

// The gutter stays put while a wide line scrolls sideways: `position: sticky`
// against the viewer's own scrolling box (`.file-viewer-content`; the
// highlighted <pre> sets `overflow: visible`, so it is the nearest scroller in
// every view). It has room to travel because every row spans the widest line
// (the <pre> or wrapper is `width: max-content` and a row is `min-width:
// 100%`), so no line's number scrolls away behind its text.
// The browser repositions every sticky number on each scroll, vertical too, so
// only views of at most SOURCE_HIGHLIGHT_MAX_LINES rows pin it: the highlighted
// Source view and a diff that short. Pinned, a 24,000-line log in the plain
// fallback scrolled with 50-67 ms frames; it and longer diffs keep the plain
// gutter.
const FILE_PINNED_LINE_NUMBER_STYLE: CSSProperties = {
  ...FILE_LINE_NUMBER_STYLE,
  position: "sticky",
  left: 0,
  zIndex: 1,
};

interface SelectedLineRange {
  startLine: number;
  endLine: number;
}

const FILE_SOURCE_LINE_CONTENT_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
};

/** The class of a source row: a row among the lines a link pointed at is marked. */
function sourceLineClassName(lineNumber: number, targetLines: FileLineRange | undefined): string {
  return targetLines && lineNumber >= targetLines.start && lineNumber <= targetLines.end
    ? "file-source-line is-link-target"
    : "file-source-line";
}

/**
 * Scroll the viewer's own box to a link's lines: a range that fits is centred,
 * a longer one starts a line below the top. Never `scrollIntoView()`, which
 * also scrolls the panel's `overflow: hidden` ancestors. False while the first
 * line is not rendered (not loaded yet, or past the end of the file).
 */
function scrollToSourceLines(content: HTMLElement, lines: FileLineRange): boolean {
  const row = (line: number) => content.querySelector<HTMLElement>(`.file-source-line[data-line-number="${line}"]`);
  const first = row(lines.start);
  if (!first) return false;
  const last = row(lines.end) ?? first;
  const box = content.getBoundingClientRect();
  const top = first.getBoundingClientRect().top - box.top + content.scrollTop;
  const height = last.getBoundingClientRect().bottom - box.top + content.scrollTop - top;
  const room = content.clientHeight;
  content.scrollTop = Math.max(0, height <= room ? top - (room - height) / 2 : top - first.offsetHeight);
  content.scrollLeft = 0;
  return true;
}

/**
 * One flex row per source line. `htmlLines` is the worker's escaped markup; a
 * null value renders the raw line while the worker is still tokenising (or for
 * a file large enough to keep the plain fallback).
 */
function sourceRows(
  lines: string[],
  htmlLines: string[] | null,
  lineNumberStyle: CSSProperties,
  wrapLines: boolean,
  targetLines?: FileLineRange,
): ReactNode[] {
  return lines.map((line, lineIndex) => {
    const contentStyle: CSSProperties = {
      ...FILE_SOURCE_LINE_CONTENT_STYLE,
      overflowWrap: wrapLines ? "anywhere" : "normal",
      whiteSpace: wrapLines ? "pre-wrap" : "pre",
    };
    return (
      <span
        className={sourceLineClassName(lineIndex + 1, targetLines)}
        data-line-number={lineIndex + 1}
        key={`source-line-${lineIndex}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        <span aria-hidden="true" className="code-gutter" style={lineNumberStyle}>
          {lineIndex + 1}
        </span>
        {htmlLines !== null ? (
          <span
            className="file-source-line-content"
            style={contentStyle}
            dangerouslySetInnerHTML={{ __html: htmlLines[lineIndex] ?? "" }}
          />
        ) : (
          <span className="file-source-line-content" style={contentStyle}>{line}</span>
        )}
      </span>
    );
  });
}

function MentionIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}

function closestSourceLine(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE
    ? node as Element
    : node.parentElement;
  return element?.closest<HTMLElement>(".file-source-line[data-line-number]") ?? null;
}

function getSelectedSourceLineRange(root: HTMLElement, selection: Selection | null): SelectedLineRange | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  let startElement = closestSourceLine(range.startContainer);
  let endElement = closestSourceLine(range.endContainer);
  if (!startElement || !endElement || !root.contains(startElement) || !root.contains(endElement)) return null;

  let startLine = Number(startElement.dataset.lineNumber);
  let endLine = Number(endElement.dataset.lineNumber);
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) return null;

  if (startLine < endLine) {
    // Browser ranges can start at the end of the preceding line or end at the
    // start of the following line. Exclude either boundary line when none of
    // its source text is actually selected.
    const startContent = startElement.querySelector<HTMLElement>(".file-source-line-content");
    if (startContent?.contains(range.startContainer)) {
      const selectedSuffix = document.createRange();
      selectedSuffix.selectNodeContents(startContent);
      selectedSuffix.setStart(range.startContainer, range.startOffset);
      if (selectedSuffix.toString().length === 0) {
        const nextLine = startElement.nextElementSibling;
        if (nextLine instanceof HTMLElement && nextLine.matches(".file-source-line[data-line-number]")) {
          startElement = nextLine;
          startLine = Number(startElement.dataset.lineNumber);
        }
      }
    }

    const endContent = endElement.querySelector<HTMLElement>(".file-source-line-content");
    if (endContent?.contains(range.endContainer)) {
      const selectedPrefix = document.createRange();
      selectedPrefix.selectNodeContents(endContent);
      selectedPrefix.setEnd(range.endContainer, range.endOffset);
      if (selectedPrefix.toString().length === 0) {
        const previousLine = endElement.previousElementSibling;
        if (previousLine instanceof HTMLElement && previousLine.matches(".file-source-line[data-line-number]")) {
          endElement = previousLine;
          endLine = Number(endElement.dataset.lineNumber);
        }
      }
    }
  }

  if (startLine > endLine) return null;
  return { startLine, endLine };
}

function getFileApiUrl(
  filePath: string,
  type: "read" | "download" | "meta" | "preview" | "watch",
  sourceSessionId?: string | null,
  params: Record<string, string | number | undefined> = {},
): string {
  const encoded = encodeFilePathForApi(filePath);
  const searchParams = new URLSearchParams({ type });
  if (sourceSessionId) searchParams.set("sessionId", sourceSessionId);
  // A watch is a stream: the page that holds it, for the Debug panel's connected pages.
  if (type === "watch") searchParams.set("holder", pageId());
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) searchParams.set(key, String(value));
  }
  return `/api/files/${encoded}?${searchParams.toString()}`;
}

function OpenInCodeButton({ onOpenInCode }: { onOpenInCode?: () => void }) {
  const { t } = useI18n();
  if (!onOpenInCode) return null;
  return (
    <button
      type="button"
      onClick={onOpenInCode}
      title={t("artifacts.openInCode")}
      aria-label={t("artifacts.openInCode")}
      className="file-viewer-icon-button"
    >
      <CodeViewIcon size={14} />
    </button>
  );
}

function DownloadLink({ filePath, sourceSessionId }: { filePath: string; sourceSessionId?: string | null }) {
  const { t } = useI18n();
  return (
    <a
      href={getFileApiUrl(filePath, "download", sourceSessionId)}
      download={getFileName(filePath)}
      title={t("i18n.downloadFile")}
      aria-label={t("i18n.downloadFile")}
      className="file-viewer-icon-button"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
    </a>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Whether a patch changes any line, or only moves context around. */
function patchHasChanges(files: readonly SplitDiffFile[]): boolean {
  return files.some((file) => file.rows.some((row) => (
    row.type === "line" && (row.left.type === "removed" || row.right.type === "added")
  )));
}

/**
 * The diff in the display the Diff Options chose: one column, or the old file
 * beside the new one — the rows the Git panel draws, so a file looks and behaves
 * the same wherever its diff is read. A run of unchanged lines opens from its
 * banner row, and `wrapLines` soft-wraps a unified row instead of scrolling
 * sideways.
 */
function DiffView({
  patch,
  widePatch,
  fold,
  wrapLines,
  onExpandContext,
}: {
  patch: string;
  widePatch: string | null;
  fold: DiffFold;
  wrapLines: boolean;
  onExpandContext: ExpandGapHandler;
}) {
  const { t } = useI18n();
  const files = useMemo(() => parseUnifiedPatch(patch), [patch]);
  const wideFiles = useMemo(() => (widePatch ? parseUnifiedPatch(widePatch) : null), [widePatch]);
  if (!files || files.length === 0 || !patchHasChanges(files)) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }
  return (
    <div
      className="file-diff-view"
      style={{
        width: wrapLines ? "100%" : "max-content",
        minWidth: "100%",
        background: "var(--code-bg)",
        ...FILE_CODE_STYLE,
      }}
    >
      {files.map((file, index) => (
        <div
          key={`${file.newPath ?? file.oldPath ?? "diff"}:${index}`}
          style={{ borderTop: index ? "1px solid var(--border)" : undefined }}
        >
          <DiffFileBody
            file={file}
            wide={wideFiles?.[index] ?? null}
            fold={fold}
            onExpandContext={onExpandContext}
            wrap={wrapLines}
          />
        </div>
      ))}
    </div>
  );
}

function CheckpointImageViewer({
  filePath,
  diffSource,
  cwd,
  sourceSessionId,
  refreshKey,
}: {
  filePath: string;
  diffSource: CheckpointDiffSource;
  cwd?: string;
  sourceSessionId?: string | null;
  refreshKey?: number;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<string | null>(null);
  const [originalPath, setOriginalPath] = useState<string | null>(null);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setResolved(false);
    const params = new URLSearchParams({ rev: diffSource.oid });
    fetch(`/api/sessions/${encodeURIComponent(diffSource.sessionId)}/checkpoints/status?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((response) => response.ok ? response.json() : null)
      .then((data: { files?: Array<{ filePath: string; status: string; originalPath?: string | null }> } | null) => {
        if (controller.signal.aborted) return;
        const file = data?.files?.find((entry) => entry.filePath === filePath);
        setStatus(file?.status ?? null);
        setOriginalPath(file?.originalPath ?? null);
        setResolved(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolved(true);
      });
    return () => controller.abort();
  }, [diffSource.oid, diffSource.sessionId, filePath, refreshKey]);

  if (!resolved) {
    return <ImageViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} />;
  }
  const url = (side: "before" | "after", path: string) => {
    const params = new URLSearchParams({ rev: diffSource.oid, path, side });
    return `/api/sessions/${encodeURIComponent(diffSource.sessionId)}/checkpoints/blob?${params.toString()}`;
  };
  const before = status === "added" || status === "untracked"
    ? null
    : url("before", originalPath ?? filePath);
  const after = status === "deleted" ? null : url("after", filePath);
  return (
    <ImageDiff
      before={before ? { src: before, label: t("git.imageDeleted") } : null}
      after={after ? { src: after, label: t("git.imageAdded") } : null}
      t={t}
    />
  );
}

function ImageViewer({ filePath, cwd, sourceSessionId, refreshKey, watchEnabled = true, onOpenInCode }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  useExternalRefresh(refreshKey, () => setBust((value) => value + 1));
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setNaturalSize(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const unsubscribe = subscribe(`file:${filePath}`, (event) => {
      const data = event as { type?: string; size?: number; mtime?: string };
      if (data.type === "connected") {

        setWatching(true);
        synchronize();
        return;
      }
      if (data.type !== "change") return;

        syncRequestRef.current += 1;
        shownVersionRef.current = null;
          const d = data;
          shownVersionRef.current = fileVersion(d);
          if (typeof d.size === "number") setSize(d.size);

        setNaturalSize(null);
        setError(null);
        setBust((b) => b + 1);
    }, {
      onError: () => setWatching(false),
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [filePath, sourceSessionId, watchEnabled]);

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined);

  const formatSizeStr = size != null ? formatSize(size) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "image"}</span>
        {naturalSize && <span>{naturalSize.w} × {naturalSize.h}</span>}
        {formatSizeStr && <span>{formatSizeStr}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--success)" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <OpenInCodeButton onOpenInCode={onOpenInCode} />
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
      </div>
      <div
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        {error ? (
          <div style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={filePath}
            onLoad={(e) => {
              const img = e.currentTarget;
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onError={() => setError(t("files.imageLoadFailed"))}
            style={{
              maxWidth: "100%",
              maxHeight: "100%",
              objectFit: "contain",
              boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
            }}
          />
        )}
      </div>
    </div>
  );
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function AudioViewer({ filePath, cwd, sourceSessionId, refreshKey, watchEnabled = true, onOpenInCode }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  useExternalRefresh(refreshKey, () => setBust((value) => value + 1));
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setDuration(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const unsubscribe = subscribe(`file:${filePath}`, (event) => {
      const data = event as { type?: string; size?: number; mtime?: string };
      if (data.type === "connected") {

        setWatching(true);
        synchronize();
        return;
      }
      if (data.type !== "change") return;

        syncRequestRef.current += 1;
        shownVersionRef.current = null;
          const d = data;
          shownVersionRef.current = fileVersion(d);
          if (typeof d.size === "number") setSize(d.size);

        setDuration(null);
        setError(null);
        setBust((b) => b + 1);
    }, {
      onError: () => setWatching(false),
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [filePath, sourceSessionId, watchEnabled]);

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "audio"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--success)" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <OpenInCodeButton onOpenInCode={onOpenInCode} />
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
        }}
      >
        <div style={{ width: "min(680px, 100%)" }}>
          {error && (
            <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <audio
            key={src}
            controls
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError(t("files.audioLoadFailed"))}
            style={{ width: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function VideoViewer({ filePath, cwd, sourceSessionId, refreshKey, watchEnabled = true, onOpenInCode }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  useExternalRefresh(refreshKey, () => setBust((value) => value + 1));
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setDuration(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const unsubscribe = subscribe(`file:${filePath}`, (event) => {
      const data = event as { type?: string; size?: number; mtime?: string };
      if (data.type === "connected") {

        setWatching(true);
        synchronize();
        return;
      }
      if (data.type !== "change") return;

        syncRequestRef.current += 1;
        shownVersionRef.current = null;
          const d = data;
          shownVersionRef.current = fileVersion(d);
          if (typeof d.size === "number") setSize(d.size);

        setDuration(null);
        setError(null);
        setBust((b) => b + 1);
    }, {
      onError: () => setWatching(false),
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [filePath, sourceSessionId, watchEnabled]);

  const src = getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext || "video"}</span>
        {duration != null && <span>{formatDuration(duration)}</span>}
        {size != null && <span>{formatSize(size)}</span>}
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)" }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--success)" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
        <OpenInCodeButton onOpenInCode={onOpenInCode} />
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
      </div>
      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
          minHeight: 0,
        }}
      >
        <div style={{ width: "min(960px, 100%)", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          {error && (
            <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <video
            key={src}
            controls
            playsInline
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError(t("files.videoLoadFailed"))}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function DocumentViewer({ filePath, cwd, sourceSessionId, refreshKey, initialPage, watchEnabled = true, onOpenInCode }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  useExternalRefresh(refreshKey, () => setBust((value) => value + 1));
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileExt(filePath);
  const isPdf = ext === "pdf";
  const pageFragment = isPdf && initialPage && initialPage > 0 ? `#page=${initialPage}` : "";
  const previewUrl = isPdf
    ? `${getFileApiUrl(filePath, "read", sourceSessionId, bust ? { v: bust } : undefined)}${pageFragment}`
    : getFileApiUrl(filePath, "preview", sourceSessionId, bust ? { v: bust } : undefined);

  useEffect(() => {
    setBust(0);
    setSize(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;

    let active = true;
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
          }
        }
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
    };
  }, [filePath, isPdf, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((r) => r.json())
        .then((d: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (d.error) {
            setError(d.error);
            return;
          }
          if (typeof d.size === "number") {
            setSize(d.size);
            if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
              setError("DOCX too large for preview (>10MB)");
              return;
            }
          }
          setError(null);
          const version = fileVersion(d);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const unsubscribe = subscribe(`file:${filePath}`, (event) => {
      const data = event as { type?: string; size?: number; mtime?: string };
      if (data.type === "connected") {

        setWatching(true);
        synchronize();
        return;
      }
      if (data.type !== "change") return;

        syncRequestRef.current += 1;
        shownVersionRef.current = null;
          const d = data;
          shownVersionRef.current = fileVersion(d);
          if (typeof d.size === "number") {
            setSize(d.size);
            if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
              setError("DOCX too large for preview (>10MB)");
              return;
            }
          }

        setError(null);
        setBust((b) => b + 1);
    }, {
      onError: () => setWatching(false),
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [filePath, isPdf, sourceSessionId, watchEnabled]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "4px 16px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span style={{ marginLeft: "auto" }}>{ext === "docx" ? "docx preview" : "pdf"}</span>
        {size != null && <span>{formatSize(size)}</span>}
        <OpenInCodeButton onOpenInCode={onOpenInCode} />
        <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />
        <span
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ display: "flex", alignItems: "center", gap: 4, color: watching ? "var(--success)" : "var(--text-dim)", flexShrink: 0 }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: watching ? "var(--success)" : "var(--border)",
              display: "inline-block",
              boxShadow: watching ? "0 0 4px var(--success)" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
        {error ? (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--danger)", fontSize: 13, textAlign: "center" }}>
            {error}
          </div>
        ) : (
          <iframe
            key={previewUrl}
            src={previewUrl}
            sandbox={isPdf ? undefined : "allow-same-origin"}
            title={t("i18n.previewFile", { file: getFileName(filePath) })}
            style={{ width: "100%", height: "100%", border: "none", background: isPdf ? "var(--bg)" : "#eef1f5" }}
          />
        )}
      </div>
    </div>
  );
}

/** Warm a checkpoint diff before the reader opens it (chip hover). */
export function prefetchCheckpointDiff(sessionId: string, oid: string, path: string): void {
  const url = buildGitDiffUrl(path, DIFF_CONTEXT_START, undefined, { sessionId, oid }, false);
  if (readGitDiffCache(url, true).hit) return;
  void fetch(url)
    .then(async (response) => {
      if (!response.ok) return;
      const next = await response.json() as GitFileDiffResponse & { error?: string };
      writeGitDiffCache(url, next);
    })
    .catch(() => {
      // A failed prefetch leaves the real open request to report the error.
    });
}

export function FileViewer({
  filePath,
  cwd,
  sourceSessionId,
  diffSource,
  onOpenFile,
  onMentionLines,
  onAtMention,
  onOpenInCode,
  refreshKey,
  gitRefreshKey,
  initialDisplayMode,
  initialState,
  initialPage,
  initialLines,
  onStateChange,
  watchEnabled: watchRequested = true,
}: Props) {
  const watchEnabled = watchRequested;
  if (isImagePath(filePath)) {
    if (diffSource) {
      return <CheckpointImageViewer filePath={filePath} diffSource={diffSource} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} />;
    }
    return <ImageViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} watchEnabled={watchEnabled} onOpenInCode={onOpenInCode} />;
  }
  if (isAudioPath(filePath)) {
    return <AudioViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} watchEnabled={watchEnabled} onOpenInCode={onOpenInCode} />;
  }
  if (isVideoPath(filePath)) {
    return <VideoViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} watchEnabled={watchEnabled} onOpenInCode={onOpenInCode} />;
  }
  if (isDocumentPreviewPath(filePath)) {
    return <DocumentViewer filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} refreshKey={refreshKey} initialPage={initialPage} watchEnabled={watchEnabled} onOpenInCode={onOpenInCode} />;
  }
  return (
    <TextFileViewer
      filePath={filePath}
      cwd={cwd}
      sourceSessionId={sourceSessionId}
      diffSource={diffSource}
      onOpenFile={onOpenFile}
      onMentionLines={onMentionLines}
      onAtMention={onAtMention}
      onOpenInCode={onOpenInCode}
      refreshKey={refreshKey}
      gitRefreshKey={gitRefreshKey}
      initialDisplayMode={initialDisplayMode}
      initialLines={initialLines}
      initialState={initialState}
      onStateChange={onStateChange}
      watchEnabled={watchEnabled}
    />
  );
}

function TextFileViewer({
  filePath,
  cwd,
  sourceSessionId,
  diffSource,
  onOpenFile,
  onMentionLines,
  onAtMention,
  onOpenInCode,
  refreshKey,
  gitRefreshKey,
  initialDisplayMode,
  initialLines,
  initialState,
  onStateChange,
  watchEnabled = true,
}: Props) {
  const { t } = useI18n();
  const shortcuts = useShortcuts();
  const diffOptions = useDiffOptions();
  const [initialCache] = useState(() => {
    const data = readFileDataCache(filePath, sourceSessionId);
    const canDiff = Boolean(cwd || diffSource);
    const diffUrl = canDiff
      ? buildGitDiffUrl(filePath, DIFF_CONTEXT_START, cwd ?? undefined, diffSource, diffOptions.hideWhitespace)
      : "";
    const diff = canDiff
      ? readGitDiffCache(diffUrl, Boolean(diffSource))
      : { hit: false, value: null };
    return { data, diffUrl, diff };
  });
  const [data, setData] = useState<FileData | null>(initialCache.data);
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(initialCache.diff.value);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffResolved, setGitDiffResolved] = useState(initialCache.diff.hit);
  // What the reader opened in the diff: the runs of unchanged lines, whether the
  // whole file is open, and the widest patch those runs fill from — the file
  // viewer's copy of what the Git panel keeps per tab.
  const [diffOpened, setDiffOpened] = useState<ReadonlyMap<string, GapReveal>>(NO_GAPS_OPEN);
  const [diffAllOpen, setDiffAllOpen] = useState(false);
  const [diffWidePatch, setDiffWidePatch] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialCache.data === null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestedInitialDisplayMode = resolveInitialFileDisplayMode(initialState, initialDisplayMode);
  const initialWrapLines = resolveInitialWrapLines(initialState, filePath);
  const initialScrollTop = initialState?.scrollTop ?? 0;
  const initialScrollLeft = initialState?.scrollLeft ?? 0;
  const [displayMode, setDisplayMode] = useState<DisplayMode>(requestedInitialDisplayMode);
  const [wrapLines, setWrapLines] = useState(initialWrapLines);
  const draft = useFileDraft(filePath);
  const editing = draft !== undefined;
  const agentRunning = useAgentRunning(editing);
  const [startingEdit, setStartingEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftCopied, setDraftCopied] = useState(false);
  const [focusEditor, setFocusEditor] = useState(false);
  const confirmedExternalRef = useRef(new Set<string>());
  const [watching, setWatching] = useState(false);
  const contentRequestRef = useRef(0);
  // The version of the content on screen; a reconnect that finds it unchanged
  // keeps what is loaded (Load more chunks, scroll, highlighting).
  const shownVersionRef = useRef<string | null>(null);
  const gitDiffRequestRef = useRef(0);
  const gitDiffKeyRef = useRef(initialCache.diffUrl);
  const diffWideRequestRef = useRef(0);
  // A press on a run's arrow is anchored: the lines it opens go in beside the
  // arrow, so the arrow itself must not move under the pointer.
  const diffRevealAnchorRef = useRef<{ selector: string; top: number } | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const markdownPreviewRef = useRef<HTMLDivElement | null>(null);
  const autoDiffAppliedRef = useRef(false);
  const defaultPreviewEligibleRef = useRef(
    initialState === undefined && initialDisplayMode === undefined,
  );
  const scrollRestorePendingRef = useRef(true);
  const viewerStateRef = useRef<FileViewerState>({
    displayMode: requestedInitialDisplayMode,
    wrapLines: initialWrapLines,
    scrollTop: initialScrollTop,
    scrollLeft: initialScrollLeft,
  });
  const onStateChangeRef = useRef(onStateChange);
  // The lines a link opened this viewer at, kept for its life: the tab forgets
  // them once the viewer reports its state, so a later remount restores the
  // reader's own scroll instead of jumping back.
  const [targetLines] = useState(initialLines);
  const [selectedLineRange, setSelectedLineRange] = useState<SelectedLineRange | null>(null);
  // Whole file for an HTML preview whose source view is still chunked.
  const [htmlFull, setHtmlFull] = useState<{ text?: string; error?: string } | null>(null);

  onStateChangeRef.current = onStateChange;

  const updateDisplayMode = useCallback((nextDisplayMode: DisplayMode) => {
    viewerStateRef.current.displayMode = nextDisplayMode;
    setDisplayMode(nextDisplayMode);
  }, []);

  const toggleWrapLines = useCallback(() => {
    setWrapLines((current) => {
      const next = !current;
      viewerStateRef.current.wrapLines = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const nextState: FileViewerState = {
      displayMode: requestedInitialDisplayMode,
      wrapLines: initialWrapLines,
      scrollTop: initialScrollTop,
      scrollLeft: initialScrollLeft,
    };

    viewerStateRef.current = nextState;
    scrollRestorePendingRef.current = true;
    autoDiffAppliedRef.current = false;
    setDisplayMode(requestedInitialDisplayMode);
    setWrapLines(initialWrapLines);

    return () => {
      onStateChangeRef.current?.({ ...viewerStateRef.current });
    };
  }, [
    filePath,
    sourceSessionId,
    requestedInitialDisplayMode,
    initialWrapLines,
    initialScrollTop,
    initialScrollLeft,
  ]);

  const fetchContent = useCallback((filePath: string, offset = 0) => {
    const requestId = ++contentRequestRef.current;
    return fetch(getFileApiUrl(filePath, "read", sourceSessionId, { offset: offset || undefined }))
      .then((r) => r.json())
      .then((d: FileData & { mtime?: string; error?: string }) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error) {
          setError(d.error);
          return null;
        }
        shownVersionRef.current = fileVersion(d);
        setError(null);
        if (offset) {
          setData((current) => {
            const next = current ? { ...d, content: current.content + d.content } : d;
            writeFileDataCache(filePath, sourceSessionId, next);
            return next;
          });
        } else {
          setData(d);
          writeFileDataCache(filePath, sourceSessionId, d);
        }
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
        setError(String(e));
        return null;
      });
  }, [sourceSessionId]);

  // The same file's diff at any context the backend will cut: three lines for the
  // view itself, the widest one for the runs a reader opens.
  const gitDiffUrl = useCallback((targetPath: string, context: number) => (
    buildGitDiffUrl(
      targetPath,
      context,
      cwd ?? undefined,
      diffSource,
      diffOptions.hideWhitespace,
    )
  ), [cwd, diffSource, diffOptions.hideWhitespace]);

  const fetchGitDiff = useCallback(async (
    targetPath: string,
    options: { force?: boolean } = {},
  ) => {
    const url = gitDiffUrl(targetPath, DIFF_CONTEXT_START);
    const requestId = ++gitDiffRequestRef.current;
    if (!cwd && !diffSource) {
      gitDiffKeyRef.current = url;
      setGitDiff(null);
      setGitDiffLoading(false);
      setGitDiffResolved(true);
      return;
    }
    const cached = options.force
      ? { hit: false, value: null }
      : readGitDiffCache(url, Boolean(diffSource));
    if (cached.hit) {
      gitDiffKeyRef.current = url;
      setGitDiff(cached.value);
      setDiffWidePatch(null);
      setGitDiffLoading(false);
      setGitDiffResolved(true);
      return;
    }
    if (gitDiffKeyRef.current !== url) {
      gitDiffKeyRef.current = url;
      setGitDiff(null);
      setDiffWidePatch(null);
      setGitDiffResolved(false);
    }
    setGitDiffLoading(true);

    try {
      const response = await fetch(url);
      const next = await response.json() as GitFileDiffResponse & { error?: string };
      if (requestId !== gitDiffRequestRef.current) return;
      // Keep an unsupported answer too: its `kind` tells a whitespace-only
      // change (no_changes) from a file that is not in a repository.
      const value = response.ok ? next : null;
      setGitDiff(value);
      if (response.ok) writeGitDiffCache(url, value);
      // A re-read may have moved the lines a wide patch was fetched for.
      setDiffWidePatch(null);
    } catch {
      if (requestId === gitDiffRequestRef.current) setGitDiff(null);
    } finally {
      if (requestId === gitDiffRequestRef.current) {
        setGitDiffLoading(false);
        setGitDiffResolved(true);
      }
    }
  }, [cwd, diffSource, gitDiffUrl]);

  useEffect(() => {
    setSaveError(null);
    setDraftCopied(false);
    setFocusEditor(false);
  }, [filePath]);

  // Another file, another revision, another whitespace filter: what was opened in
  // the last diff does not carry over to this one.
  useEffect(() => {
    setDiffOpened(NO_GAPS_OPEN);
    setDiffAllOpen(false);
    setDiffWidePatch(null);
  }, [filePath, diffSource?.oid, diffSource?.sessionId, diffOptions.hideWhitespace]);

  const readEditInfo = useCallback(async (): Promise<FileEditRead> => {
    const response = await fetch(`/api/files/${encodeFilePathForApi(filePath)}?type=edit`);
    const data = await response.json() as FileEditRead & { error?: string };
    if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  }, [filePath]);

  const startEditing = useCallback(async () => {
    if (startingEdit || getFileDraft(filePath)) return;
    setStartingEdit(true);
    setSaveError(null);
    try {
      const info = await readEditInfo();
      if (!info.editable) {
        setSaveError(t(EDIT_BLOCK_KEYS[info.reason ?? "access"] ?? "files.notEditableAccess"));
        return;
      }
      if (info.external && !confirmedExternalRef.current.has(filePath)) {
        if (!window.confirm(t("files.editOutsideConfirm", { file: getFileName(filePath) }))) return;
        confirmedExternalRef.current.add(filePath);
      }
      startFileDraft(filePath, {
        text: info.text ?? "",
        base: info.sha256 ?? "",
        returnMode: displayMode,
        lineEnding: info.lineEnding === "crlf" ? "crlf" : "lf",
        mixedLineEndings: info.mixedLineEndings === true,
        external: info.external === true,
      });
      setFocusEditor(true);
    } catch (cause) {
      setSaveError(t("files.editFailed", { error: cause instanceof Error ? cause.message : String(cause) }));
    } finally {
      setStartingEdit(false);
    }
  }, [displayMode, filePath, readEditInfo, startingEdit, t]);

  const saveDraft = useCallback(async () => {
    const current = getFileDraft(filePath);
    if (!current || savingRef.current || current.conflict) return;
    if (!isFileDraftDirty(current)) return;
    const text = current.text;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const query = current.external ? "?type=write&confirmExternal=1" : "?type=write";
      const response = await fetch(`/api/files/${encodeFilePathForApi(filePath)}${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, base: current.base }),
      });
      const data = await response.json() as { sha256?: string; error?: string };
      if (response.status === 409) {
        markFileDraftConflict(filePath);
        return;
      }
      if (!response.ok || !data.sha256) {
        setSaveError(t("files.saveFailed", { error: data.error ?? `HTTP ${response.status}` }));
        return;
      }
      // Stay in the editor: the draft's base moves to the bytes just written.
      markFileDraftSaved(filePath, text, data.sha256);
      void fetchContent(filePath);
      void fetchGitDiff(filePath, { force: true });
    } catch (cause) {
      setSaveError(t("files.saveFailed", { error: cause instanceof Error ? cause.message : String(cause) }));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [fetchContent, fetchGitDiff, filePath, t]);

  const cancelEditing = useCallback(() => {
    const current = getFileDraft(filePath);
    if (current && isFileDraftDirty(current)
      && !window.confirm(t("files.discardEdit", { file: getFileName(filePath) }))) {
      return;
    }
    endFileDraft(filePath);
    setSaveError(null);
    setDraftCopied(false);
    setFocusEditor(false);
    if (current) updateDisplayMode(current.returnMode);
  }, [filePath, t, updateDisplayMode]);

  const reloadDraft = useCallback(async () => {
    const current = getFileDraft(filePath);
    if (!current) return;
    if (isFileDraftDirty(current)
      && !window.confirm(t("files.discardEdit", { file: getFileName(filePath) }))) {
      return;
    }
    try {
      const info = await readEditInfo();
      if (!info.editable) {
        endFileDraft(filePath);
        updateDisplayMode(current.returnMode);
        return;
      }
      replaceFileDraft(filePath, {
        text: info.text ?? "",
        base: info.sha256 ?? "",
        returnMode: current.returnMode,
        lineEnding: info.lineEnding === "crlf" ? "crlf" : "lf",
        mixedLineEndings: info.mixedLineEndings === true,
        external: info.external === true,
      });
      setSaveError(null);
    } catch (cause) {
      setSaveError(t("files.editFailed", { error: cause instanceof Error ? cause.message : String(cause) }));
    }
  }, [filePath, readEditInfo, t, updateDisplayMode]);

  const copyDraft = useCallback(() => {
    const current = getFileDraft(filePath);
    if (!current) return;
    copyText(current.text).then(() => setDraftCopied(true), () => setDraftCopied(false));
  }, [filePath]);

  useExternalRefresh(refreshKey, () => { void fetchContent(filePath); });

  // Reset and load the file itself when its identity changes. Live watching is
  // managed separately so pausing it never clears the displayed content.
  useEffect(() => {
    let active = true;
    const cached = readFileDataCache(filePath, sourceSessionId);
    setData(cached);
    setLoading(cached === null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;

    fetchContent(filePath).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [filePath, fetchContent, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (!watchEnabled) return;

    let active = true;
    // A watch event while editing must not reload over the draft; it only
    // tells the editor the file changed, so the next save gets a 409.
    const checkDraftConflict = () => {
      const current = getFileDraft(filePath);
      if (!current || current.conflict) return;
      void fetch(`/api/files/${encodeFilePathForApi(filePath)}?type=edit`)
        .then((response) => response.json())
        .then((info: FileEditRead) => {
          if (!active) return;
          if (!info.editable || info.sha256 !== current.base) markFileDraftConflict(filePath);
        })
        .catch(() => {});
    };
    const synchronize = () => {
      void fetchContent(filePath);
      void fetchGitDiff(filePath, { force: true });
      checkDraftConflict();
    };

    const unsubscribe = subscribe(`file:${filePath}`, (event) => {
      const data = event as { type?: string; size?: number; mtime?: string };
      if (data.type === "connected") {

        setWatching(true);
        // The server emits connected only after its watcher exists. Reading now
        // closes the gap between the last snapshot and live events, unless the
        // file on screen is still the one on disk (a reconnect). The diff is read
        // again either way: a commit made meanwhile changes it, not the file.
        const shown = shownVersionRef.current;
        if (shown === null) {
          synchronize();
          return;
        }
        fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
          .then((response) => response.json())
          .then((meta: { size?: number; mtime?: string }) => {
            if (!active) return;
            if (fileVersionChanged(shownVersionRef.current, fileVersion(meta))) synchronize();
          })
          .catch(() => {
            if (active) synchronize();
          });
        return;
      }
      if (data.type !== "change") return;
        synchronize();
    }, {
      onError: () => setWatching(false),
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [filePath, fetchContent, fetchGitDiff, sourceSessionId, watchEnabled]);

  const lastGitRefreshKeyRef = useRef(gitRefreshKey);
  useEffect(() => {
    const force = gitRefreshKey !== lastGitRefreshKeyRef.current;
    lastGitRefreshKeyRef.current = gitRefreshKey;
    void fetchGitDiff(filePath, { force });
  }, [fetchGitDiff, filePath, gitRefreshKey]);

  const isBinary = data?.binary === true;
  const isDataset = !isBinary && isDatasetPath(filePath);

  useEffect(() => {
    // HTML gets the same rendered-first treatment as markdown: a generated page
    // is usually more useful viewed than read as source. Both have a preview
    // mode already; the source tab stays one click away. A restored choice or
    // explicit mode hint always wins over this default. A CSV/TSV file opens
    // as its table, even while only its first chunk is loaded.
    if (
      defaultPreviewEligibleRef.current
      && data
      && !data.binary
      && (
        isDataset
        || (data.language === "markdown" && !data.truncated)
        || (data.language === "html" && (!data.truncated || data.size <= HTML_PREVIEW_MAX_BYTES))
      )
    ) {
      defaultPreviewEligibleRef.current = false;
      updateDisplayMode("preview");
    }
  }, [data, isDataset, updateDisplayMode]);

  // Large HTML: the source view loads 256 KB chunks, but a half document cannot
  // render, so the preview fetches the whole file once. A new `data` (watch
  // change, reload) refetches it; the previous page stays up meanwhile, so a
  // live change does not flash "Loading".
  const needsHtmlFull = displayMode === "preview"
    && data?.language === "html"
    && data.truncated
    && data.size <= HTML_PREVIEW_MAX_BYTES;
  useEffect(() => {
    if (!needsHtmlFull) {
      setHtmlFull(null);
      return;
    }
    const controller = new AbortController();
    fetch(getFileApiUrl(filePath, "download", sourceSessionId), { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setHtmlFull({ text: await r.text() });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setHtmlFull({ error: String(e) });
      });
    return () => controller.abort();
  }, [needsHtmlFull, data, filePath, sourceSessionId]);

  const hasGitDiff = gitDiff?.supported === true && typeof gitDiff.patch === "string";
  // Hiding whitespace can empty the diff; keep the diff (and its options) then.
  const canShowDiff = hasGitDiff
    || (diffOptions.hideWhitespace && gitDiffResolved && gitDiff?.kind === "no_changes");
  const isDeletedDiff = hasGitDiff && gitDiff.status === "deleted";

  const openDiffGap = useCallback<ExpandGapHandler>((gap, direction, button) => {
    const key = button?.getAttribute("data-gap-key");
    const way = button?.getAttribute("data-gap-way");
    diffRevealAnchorRef.current = key && way && button
      ? { selector: `[data-gap-key="${key}"][data-gap-way="${way}"]`, top: button.getBoundingClientRect().top }
      : null;
    setDiffAllOpen(false);
    setDiffOpened((current) => revealGap(current, gap, direction));
  }, []);

  const diffAnyRunOpen = diffOpened.size > 0 || diffAllOpen;
  const toggleDiffAll = useCallback(() => {
    setDiffAllOpen(!diffAnyRunOpen);
    setDiffOpened(NO_GAPS_OPEN);
  }, [diffAnyRunOpen]);

  // The rows a press opens arrive a frame or two later — the wider patch they are
  // cut from is fetched first — so the anchor waits for them: the first render
  // that moves the arrow is the one that opened its run, and the scroll follows.
  useLayoutEffect(() => {
    const anchor = diffRevealAnchorRef.current;
    if (!anchor) return;
    const button = contentRef.current?.querySelector<HTMLElement>(anchor.selector);
    if (!button) {
      diffRevealAnchorRef.current = null;
      return;
    }
    const shift = button.getBoundingClientRect().top - anchor.top;
    if (Math.abs(shift) < 1) return;
    diffRevealAnchorRef.current = null;
    if (contentRef.current) contentRef.current.scrollTop += shift;
  });

  // The patch an opened run is filled from: the same file, widest context. Until
  // it lands the runs keep the rows they have rather than blanking the pane.
  const wantsWideDiff = diffAnyRunOpen && diffWidePatch === null && canShowDiff && !gitDiffLoading;
  useEffect(() => {
    if (!wantsWideDiff) return;
    const requestId = ++diffWideRequestRef.current;
    fetch(gitDiffUrl(filePath, DIFF_CONTEXT_MAX))
      .then((response) => (response.ok ? response.json() as Promise<GitFileDiffResponse> : null))
      .then((next) => {
        if (requestId === diffWideRequestRef.current) setDiffWidePatch(next?.patch ?? null);
      })
      .catch(() => {
        if (requestId === diffWideRequestRef.current) setDiffWidePatch(null);
      });
  }, [wantsWideDiff, gitDiffUrl, filePath]);

  // The patch on screen was cut with the context the request asked for; the fold
  // needs that width to give the file's tail its own gap row.
  const diffFold = useMemo<DiffFold>(
    () => ({ width: DIFF_CONTEXT_START, opened: diffOpened, all: diffAllOpen }),
    [diffOpened, diffAllOpen],
  );

  useEffect(() => {
    // With whitespace hidden, an empty diff is the answer the user asked for;
    // keep the diff (and its options) rather than dropping back to Source.
    if (gitDiffResolved && !canShowDiff && displayMode === "diff") {
      updateDisplayMode("source");
    }
  }, [canShowDiff, displayMode, gitDiffResolved, updateDisplayMode]);

  // Wait for the git request before restoring diff mode so the unresolved
  // placeholder cannot immediately demote it back to source.
  useEffect(() => {
    if (requestedInitialDisplayMode === "diff" && canShowDiff && !autoDiffAppliedRef.current) {
      autoDiffAppliedRef.current = true;
      updateDisplayMode("diff");
    }
  }, [requestedInitialDisplayMode, canShowDiff, updateDisplayMode]);

  const frontmatter = useMemo(
    () => (data?.language === "markdown" ? splitMarkdownMetadata(data.content) : null),
    [data],
  );

  const markdownPreview = useMemo(
    () => (frontmatter ? normalizeDisplayMath(frontmatter.body) : ""),
    [frontmatter],
  );
  const markdownPreviewPlugins = useMathPlugins(markdownPreviewRehypePlugins);

  const viewerContent = data?.content ?? "";
  const sourceLines = useMemo(() => viewerContent.split("\n"), [viewerContent]);
  const language = data?.language ?? "text";
  const isHtml = !isBinary && language === "html";
  const isMarkdown = !isBinary && language === "markdown";
  // A table shows a loaded prefix too, without its cut last record; an HTML
  // preview fetches the whole file up to HTML_PREVIEW_MAX_BYTES.
  const hasPreview = isDataset || (isHtml
    ? !!data && (!data.truncated || data.size <= HTML_PREVIEW_MAX_BYTES)
    : isMarkdown && !data?.truncated);
  const effectiveDisplayMode = isDeletedDiff ? "diff" : displayMode;
  const rawHtml = data?.truncated ? htmlFull?.text : viewerContent;
  const htmlPreview = useMemo(
    () => isHtml && effectiveDisplayMode === "preview"
      ? htmlPreviewDocument(rawHtml ?? "", data?.previewBase)
      : "",
    [isHtml, effectiveDisplayMode, rawHtml, data?.previewBase],
  );
  // A partly loaded HTML file previews whole, so Load more belongs to its source view.
  const showLoadMore = !!data?.truncated
    && !(isHtml && effectiveDisplayMode === "preview")
    && !(isDataset && effectiveDisplayMode === "preview");

  const canHighlightSource = !isBinary
    && language !== "text"
    && language !== "pdf"
    && language !== "word";
  const useLightweightSource = (sourceLines.length > SOURCE_HIGHLIGHT_MAX_LINES || !canHighlightSource)
    && !(effectiveDisplayMode === "diff" && hasGitDiff)
    && !(effectiveDisplayMode === "preview" && hasPreview);
  const sourceSegments = useMemo(() => [viewerContent], [viewerContent]);
  const highlightedSegments = useHighlightedSegments(
    sourceSegments,
    language,
    canHighlightSource
      && sourceLines.length <= SOURCE_HIGHLIGHT_MAX_LINES
      && effectiveDisplayMode === "source",
  );
  const highlightedSourceLines = highlightedSegments?.[0] ?? null;
  const sourceLineNumberStyle = sourceLines.length <= SOURCE_PINNED_MAX_LINES
    ? FILE_PINNED_LINE_NUMBER_STYLE
    : FILE_LINE_NUMBER_STYLE;
  const sourceViewStyle = useMemo<CSSProperties>(() => ({
    margin: 0,
    padding: 0,
    border: 0,
    backgroundColor: "var(--code-bg)",
    color: "var(--code-fg)",
    ...FILE_CODE_STYLE,
    width: wrapLines ? "100%" : "max-content",
    minWidth: "100%",
    minHeight: "100%",
    overflow: "visible",
  }), [wrapLines]);

  // The worker returns escaped per-line markup. Cache the rendered rows so
  // unrelated re-renders (panel open/close, selection changes) reuse them.
  const highlightedSource = useMemo(
    () => (
      <div
        className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
        style={sourceViewStyle}
      >
        {sourceRows(sourceLines, highlightedSourceLines, sourceLineNumberStyle, wrapLines, targetLines)}
      </div>
    ),
    [highlightedSourceLines, sourceLines, sourceLineNumberStyle, sourceViewStyle, targetLines, wrapLines],
  );
  const lightweightSourceLines = useMemo(
    () => useLightweightSource ? (
      <div className="file-source-view is-lightweight" style={sourceViewStyle}>
        {sourceRows(sourceLines, null, FILE_LINE_NUMBER_STYLE, wrapLines, targetLines)}
      </div>
    ) : null,
    [sourceLines, sourceViewStyle, targetLines, useLightweightSource, wrapLines],
  );

  useEffect(() => {
    const updateSelectedLineRange = () => {
      const root = contentRef.current;
      setSelectedLineRange((current) => {
        const next = onMentionLines && displayMode === "source" && root
          ? getSelectedSourceLineRange(root, window.getSelection())
          : null;
        // Skip no-op updates: selectionchange fires continuously while dragging,
        // and a fresh-but-equal range object would re-render the whole viewer.
        if (current === null && next === null) return current;
        if (current && next && current.startLine === next.startLine && current.endLine === next.endLine) return current;
        return next;
      });
    };

    updateSelectedLineRange();
    if (!onMentionLines || displayMode !== "source") return;

    document.addEventListener("selectionchange", updateSelectedLineRange);
    return () => document.removeEventListener("selectionchange", updateSelectedLineRange);
  }, [data?.content, displayMode, onMentionLines]);

  const mentionLineRange = useCallback((lineRange: SelectedLineRange | null) => {
    if (!onMentionLines || !lineRange) return;
    onMentionLines(
      getRelativeFilePath(filePath, cwd),
      lineRange.startLine,
      lineRange.endLine,
    );
  }, [cwd, filePath, onMentionLines]);

  useEffect(() => {
    if (!onMentionLines || displayMode !== "source") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !shortcuts.matches("editor.mentionLines", event)) return;

      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;

      const root = contentRef.current;
      const lineRange = root ? getSelectedSourceLineRange(root, window.getSelection()) : null;
      if (!lineRange) return;

      event.preventDefault();
      mentionLineRange(lineRange);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [displayMode, mentionLineRange, onMentionLines, shortcuts]);

  useEffect(() => {
    if (!scrollRestorePendingRef.current || loading) return;
    if (error && !isDeletedDiff) return;
    if (requestedInitialDisplayMode === "diff" && !gitDiffResolved) return;
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && displayMode !== "diff") return;

    const content = contentRef.current;
    if (!content) return;

    // A link's lines take the place of the saved scroll. A line not loaded yet
    // waits for the chunks the effect above fetches; one past the end of the
    // file opens at the top.
    if (targetLines && displayMode === "source" && !isBinary) {
      if (scrollToSourceLines(content, targetLines)) {
        scrollRestorePendingRef.current = false;
        return;
      }
      if (data?.truncated) return;
    }

    content.scrollTop = viewerStateRef.current.scrollTop;
    content.scrollLeft = viewerStateRef.current.scrollLeft;
    scrollRestorePendingRef.current = false;
  }, [
    data?.content,
    data?.truncated,
    displayMode,
    error,
    gitDiffResolved,
    hasGitDiff,
    isBinary,
    isDeletedDiff,
    loading,
    requestedInitialDisplayMode,
    targetLines,
  ]);

  // Load more by itself until a link's first line is loaded whole. A chunk
  // that failed stops it: each failure ends `loadingMore`, which would fire
  // this again with the same offset, hundreds of requests a second.
  const targetLineLoaded = !targetLines || !data?.truncated || sourceLines.length > targetLines.start;
  useEffect(() => {
    if (targetLineLoaded || error || !scrollRestorePendingRef.current || loadingMore || !data?.truncated) return;
    setLoadingMore(true);
    void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
  }, [data, error, fetchContent, filePath, loadingMore, targetLineLoaded]);

  // A tab opened for its diff waits for the patch instead of showing the file it
  // is a diff of. The content read is fast and the checkpoint patch is not, so
  // the full file used to land first and read as the wrong view having loaded.
  if (loading || (requestedInitialDisplayMode === "diff" && !gitDiffResolved)) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
        {t("i18n.loading")}
      </div>
    );
  }

  if (error && !isDeletedDiff) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--danger)", fontSize: 13 }}>
        {error}
      </div>
    );
  }

  if (!data && !isDeletedDiff) return null;

  const content = viewerContent;
  const markdownDirectory = getFileDirectory(filePath);
  const lines = sourceLines;
  const displayModes: DisplayMode[] = isDeletedDiff
    ? ["diff"]
    : [
        "source",
        ...(hasPreview ? ["preview" as const] : []),
        ...(canShowDiff ? ["diff" as const] : []),
      ];
  const metadata = isDeletedDiff
    ? t("files.deleted")
    : isBinary
      ? `${t("files.binary")} · ${formatSize(data!.size)}`
      : `${language} · ${lines.length} lines · ${formatSize(data!.size)}`;

  return (
    <div className="file-viewer-shell" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", position: "relative" }}>
      <div
        className="file-viewer-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: 11,
          color: "var(--text-dim)",
          background: "var(--bg)",
          flexShrink: 0,
        }}
      >
        <span className="file-viewer-path" style={{ fontFamily: "var(--font-mono)" }} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>

        <span className="file-viewer-meta" title={metadata}>{metadata}</span>
        {!isDeletedDiff && (
          <span
            title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
            aria-label={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
            className="file-viewer-live-indicator"
            style={{
              background: watching ? "var(--success)" : "var(--border)",
              boxShadow: watching ? "0 0 4px var(--success)" : "none",
            }}
          />
        )}

        <div className="file-viewer-controls">
          {editing && draft && (
            <div className="file-viewer-mode-switch">
              <button
                type="button"
                onClick={cancelEditing}
                className="file-viewer-mode-button"
                style={{ background: "transparent", color: "var(--text-muted)" }}
              >
                {isFileDraftDirty(draft) ? t("files.cancelEdit") : t("files.done")}
              </button>
              <button
                type="button"
                onClick={() => void saveDraft()}
                disabled={saving || draft.conflict || !isFileDraftDirty(draft)}
                title={draft.conflict ? t("files.changedOnDisk") : undefined}
                className="file-viewer-mode-button"
                style={{
                  background: isFileDraftDirty(draft) && !draft.conflict ? "var(--accent)" : "transparent",
                  color: draft.conflict ? "var(--text-dim)" : isFileDraftDirty(draft) ? "var(--accent-contrast)" : "var(--text-muted)",
                  cursor: draft.conflict ? "not-allowed" : undefined,
                }}
              >
                {saving ? t("files.saving") : t("files.save")}
              </button>
            </div>
          )}
          {!editing && displayModes.length > 1 && (
            <div className="file-viewer-mode-switch" aria-label={t("i18n.fileViewMode")}>
              {displayModes.map((mode) => {
                const active = effectiveDisplayMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateDisplayMode(mode)}
                    title={mode === "diff" ? t("i18n.compareHead") : undefined}
                    aria-pressed={active}
                    className="file-viewer-mode-button"
                    style={{
                      background: active ? "var(--bg-selected)" : "transparent",
                      color: active ? "var(--text)" : "var(--text-muted)",
                    }}
                  >
                    {mode === "source"
                      ? t("i18n.source")
                      : mode === "preview"
                        ? t("i18n.preview")
                        : t("i18n.diff")}
                  </button>
                );
              })}
            </div>
          )}

          <div className="file-viewer-actions">
            {!editing && !isBinary && !isDeletedDiff && (
              <button
                type="button"
                onClick={() => void startEditing()}
                disabled={startingEdit}
                title={t("files.edit")}
                aria-label={t("files.edit")}
                className="file-viewer-icon-button"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
            )}
            {!editing && (onAtMention || onMentionLines) && (
              <button
                type="button"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  // Mention selected lines when a range is active (and line
                  // mention is wired up); otherwise fall back to a whole-file
                  // mention. Same button, behavior follows the selection.
                  if (selectedLineRange && onMentionLines) {
                    mentionLineRange(selectedLineRange);
                  } else {
                    onAtMention?.(getRelativeFilePath(filePath, cwd), false);
                  }
                }}
                title={
                  selectedLineRange && onMentionLines
                    ? `${t("i18n.mentionSelectedLines")} (L${selectedLineRange.startLine}${selectedLineRange.startLine !== selectedLineRange.endLine ? `-L${selectedLineRange.endLine}` : ""})`
                    : t("files.insertPath")
                }
                aria-label={t("files.mention")}
                disabled={!onAtMention && !onMentionLines}
                className="file-viewer-icon-button"
              >
                <MentionIcon />
              </button>
            )}
            {!editing && effectiveDisplayMode === "diff" && canShowDiff && (
              <>
                <button
                  type="button"
                  onClick={toggleDiffAll}
                  disabled={!hasGitDiff}
                  aria-pressed={diffAnyRunOpen}
                  title={diffAnyRunOpen ? t("diff.collapseAll") : t("diff.expandAll")}
                  aria-label={diffAnyRunOpen ? t("diff.collapseAll") : t("diff.expandAll")}
                  className="file-viewer-icon-button"
                  style={diffAnyRunOpen ? { color: "var(--accent)", borderColor: "var(--accent)" } : undefined}
                >
                  <FoldGlyph way={diffAnyRunOpen ? "unfold" : "fold"} />
                </button>
                <DiffOptionsMenu />
              </>
            )}
            {(editing || effectiveDisplayMode === "source" || (effectiveDisplayMode === "diff" && diffOptions.display === "unified")) && !isBinary && (
              <>
                <button
                  type="button"
                  onClick={toggleWrapLines}
                  title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                  aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                  aria-pressed={wrapLines}
                  className="file-viewer-icon-button"
                  style={{
                    background: wrapLines ? "var(--bg-selected)" : "transparent",
                    color: wrapLines ? "var(--text)" : "var(--text-muted)",
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 6h18" />
                    <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
                    <path d="m16 16-2 2 2 2" />
                    <path d="M3 18h7" />
                  </svg>
                </button>
              </>
            )}
          </div>

          {isMarkdown && !editing && effectiveDisplayMode === "preview" && (
            <MarkdownContentsButton rootRef={markdownPreviewRef} source={markdownPreview} plugins={markdownPreviewPlugins} />
          )}
          {!isDeletedDiff && <OpenInCodeButton onOpenInCode={onOpenInCode} />}
          {!isDeletedDiff && <DownloadLink filePath={filePath} sourceSessionId={sourceSessionId} />}
        </div>
      </div>

      {showLoadMore && data?.truncated && (
        <div
          className="file-viewer-load-more"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "5px 8px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            color: "var(--text-dim)",
            fontSize: 11,
          }}
        >
          <span>{formatSize(data.nextOffset)} / {formatSize(data.size)}</span>
          <button
            type="button"
            className="file-viewer-mode-button"
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
            }}
          >
            {loadingMore ? t("i18n.loading") : t("i18n.loadMore")}
          </button>
        </div>
      )}

      {!editing && saveError && (
        <div className="file-editor-notice" role="alert">{saveError}</div>
      )}

      {/* Content area */}
      <div
        ref={contentRef}
        className="file-viewer-content"
        onScroll={(event) => {
          viewerStateRef.current.scrollTop = event.currentTarget.scrollTop;
          viewerStateRef.current.scrollLeft = event.currentTarget.scrollLeft;
        }}
        style={editing || (isDataset && effectiveDisplayMode === "preview")
          ? { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", background: "var(--bg)" }
          : { flex: 1, overflow: "auto", background: "var(--bg)", paddingBottom: showLoadMore ? 48 : undefined }}
      >
        {editing && draft ? (
          <>
            {(draft.conflict || saveError) && (
              <div className="file-editor-notice" role="status">
                <span>{draft.conflict ? t("files.changedOnDisk") : saveError}</span>
                {draft.conflict && (
                  <div className="file-viewer-mode-switch">
                    <button type="button" className="file-viewer-mode-button" onClick={() => void reloadDraft()}>
                      {t("files.reloadFromDisk")}
                    </button>
                    <button type="button" className="file-viewer-mode-button" onClick={copyDraft}>
                      {draftCopied ? t("files.copied") : t("files.copyText")}
                    </button>
                  </div>
                )}
              </div>
            )}
            {agentRunning && !draft.conflict && (
              <div className="file-editor-notice" role="status">
                {t("files.agentRunningWarning")}
              </div>
            )}
            {draft.mixedLineEndings && !draft.conflict && (
              <div className="file-editor-notice" role="status">
                {t("files.mixedLineEndings", { ending: draft.lineEnding === "crlf" ? "CRLF" : "LF" })}
              </div>
            )}
            {draft.external && <div className="file-editor-badge">{t("files.outsideProject")}</div>}
            <FileEditor
              filePath={filePath}
              draft={draft}
              label={getFileName(filePath)}
              wrapLines={wrapLines}
              focusOnMount={focusEditor}
              onChange={(text) => setFileDraftText(filePath, text)}
              onSave={() => void saveDraft()}
            />
          </>
        ) : effectiveDisplayMode === "diff" && canShowDiff ? (
          <DiffView
            patch={gitDiff?.patch ?? ""}
            widePatch={diffWidePatch}
            fold={diffFold}
            wrapLines={wrapLines}
            onExpandContext={openDiffGap}
          />
        ) : isHtml && effectiveDisplayMode === "preview" && data?.truncated && !htmlFull?.text ? (
          <div style={{ padding: 24, color: "var(--text-dim)", fontSize: 12 }}>
            {htmlFull?.error ?? t("i18n.loading")}
          </div>
        ) : isHtml && effectiveDisplayMode === "preview" ? (
          <iframe
            srcDoc={htmlPreview}
            sandbox="allow-scripts"
            style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
             title={t("i18n.htmlPreview")}
          />
        ) : isMarkdown && effectiveDisplayMode === "preview" ? (
          <div
            ref={markdownPreviewRef}
            className="markdown-body markdown-file-preview"
            style={{ padding: "24px 32px" }}
          >
            {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
            <ReactMarkdown
              remarkPlugins={markdownPreviewRemarkPlugins}
              rehypePlugins={markdownPreviewPlugins}
              urlTransform={onOpenFile ? markdownUrlTransform : markdownAppUrlTransform}
              components={{
                code({ className, children, ...props }) {
                  const lang = className?.replace("language-", "").toLowerCase() ?? "";
                  const raw = String(children);
                  const isBlock = className?.includes("language-") || raw.includes("\n");
                  if (isBlock) {
                    if (lang === "mermaid") {
                      return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
                    }
                    return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
                  }
                  return (
                    <code className={className} {...props}>
                      {children}
                    </code>
                  );
                },
                pre({ children }) {
                  // Render the code block directly — CodeBlock provides its own wrapping.
                  // For non-mermaid blocks, pass through to default pre rendering.
                  return <>{children}</>;
                },
                a({ href, children, ...props }) {
                  delete props.node;
                  const link = onOpenFile
                    ? resolveLocalFileLink(href, markdownDirectory, cwd ?? markdownDirectory)
                    : null;
                  const linkedFile = link?.path ?? null;
                  if (!linkedFile || !onOpenFile || !link) {
                    // Like chat links: a web or app link must not replace Pi Web.
                    return isExternalMarkdownHref(href)
                      ? <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>
                      : <a href={href} {...props} onClick={jumpToMarkdownFragment}>{children}</a>;
                  }

                  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
                    if (!shouldOpenLocalFileInApp(event)) return;
                    event.preventDefault();
                    onOpenFile(linkedFile, link.target);
                  };

                  return <a href={href} {...props} onClick={handleClick}>{children}</a>;
                },
                img({ src, alt, ...props }) {
                  delete props.node;
                  const imagePath = typeof src === "string"
                    ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
                    : null;
                  const imageSrc = imagePath
                    ? getFileApiUrl(imagePath, "read", sourceSessionId)
                    : src;
                  // Dynamic local paths are served directly by the file API.
                  // eslint-disable-next-line @next/next/no-img-element
                  return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
                },
              }}
            >
              {markdownPreview}
            </ReactMarkdown>
          </div>
        ) : isDataset && effectiveDisplayMode === "preview" ? (
          <DatasetViewer
            root={cwd ?? getFileDirectory(filePath)}
            path={filePath}
            active={watchEnabled}
            refreshToken={data}
          />
        ) : isBinary ? (
          // Decoded bytes are noise; opening a file never downloads it on its own (#1401).
          <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
            <span>{t("files.binaryNoPreview")}</span>
            <a
              href={getFileApiUrl(filePath, "download", sourceSessionId)}
              download={getFileName(filePath)}
              className="file-viewer-mode-button"
              style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", textDecoration: "none" }}
            >
              {t("files.download")}
            </a>
          </div>
        ) : useLightweightSource ? (
          lightweightSourceLines
        ) : (
          highlightedSource
        )}
      </div>
    </div>
  );
}
