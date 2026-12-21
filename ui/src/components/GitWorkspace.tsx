"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { useShortcutCommand } from "@/hooks/shortcuts-context";
import { FileStatusIcon } from "./FileStatusIcon";
import { apiFetch } from "@/lib/api-fetch";
import type {
  GitCommitDetail,
  GitCommitFile,
  GitCommitRangeDetail,
  GitFileDiffResponse,
  GitFileStatus,
  GitHistoryCommit,
  GitRepo,
  GitStatusResponse,
} from "@/lib/git-types";
import {
  commitSelectionRange,
  historySelectionKey,
  type GitTab,
  type GitWorkspaceState,
} from "@/lib/git-workspace";
import {
  changesTabKey,
  closeDiffTab,
  historyTabKey,
  neighbourTab,
  openDiffTab,
  tabLabel,
  type DiffTab,
} from "@/lib/diff-tabs";
import { TabBar } from "./TabBar";
import { GitDiffView } from "./GitDiffView";
import { FoldGlyph } from "./DiffFoldGlyph";
import { DiffOptionsMenu } from "./DiffOptionsMenu";
import { useDiffOptions } from "@/lib/diff-options";
import {
  DIFF_CONTEXT_MAX,
  DIFF_CONTEXT_START,
  NO_GAPS_OPEN,
  revealGap,
  type DiffFold,
  type GapDirection,
  type GapReveal,
  type SplitDiffGap,
} from "@/lib/patch";
import { ImagePreview } from "./ImagePreview";
import { getFileExt, isImagePath } from "@/lib/file-types";
import { useContextMenu } from "@/hooks/useContextMenu.js";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { filePathMenuItems } from "@/lib/context-menu/file-menu.js";
import { GIT_LEGACY_WIDTH_KEYS, gitPanelStorageKey } from "@/lib/git-panel-layout";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";
import { ChevronIcon, FolderIcon } from "./SidebarIcons";

interface Props {
  /** The project key: what the view's state and drag widths are remembered by. */
  projectRoot: string | null;
  state: GitWorkspaceState;
  active: boolean;
  isMobile: boolean;
  onChange: (state: GitWorkspaceState) => void;
}

// One sidebar holds the tabs, the changed files and the commit list, so its
// width is shared by both tabs instead of jumping when the tab changes. It opens
// wide enough for a grouped path plus its `+n -n` counts without the name
// ellipsising; the drag still takes it down to `SIDEBAR_MIN` and past it up to
// `SIDEBAR_MAX`.
const SIDEBAR_WIDTH = 360;
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 640;
const COMMIT_FILE_WIDTH = 260;
const COMMIT_FILE_MIN = 180;
const COMMIT_FILE_MAX = 520;

/** A rail may grow until it would squeeze the diff pane below `reserved`. */
function railMaxWidth(
  container: HTMLElement | null,
  reserved: number,
  min: number,
  max: number,
): number {
  const available = (container?.clientWidth ?? window.innerWidth) - reserved;
  return Math.max(min, Math.min(max, available));
}

// `git diff` ships three context lines, enough for the diff itself. The first
// click on a gap fetches the same file with the widest context the backend
// allows (`DIFF_CONTEXT_MAX`), and from then on opening a run is a local
// decision: re-folding that patch keeps every other run where it was instead of
// re-cutting the file's hunks under the pointer.

/** What one open tab has expanded, so it comes back as the reader left it. */
interface TabView {
  gaps: ReadonlyMap<string, GapReveal>;
  all: boolean;
  /** The file's patch with the widest context, the source its runs fill from. */
  wide: string | null;
}

const EMPTY_TAB_VIEW: TabView = { gaps: NO_GAPS_OPEN, all: false, wide: null };
// A tab's view holds that file's widest patch, so the ones kept for files that
// are no longer open are capped rather than grown with every file looked at.
const MAX_TAB_VIEWS = 24;
// A click and the double click it may turn out to be: the second press of a
// double click arrives within this, and a slower one is a click of its own.
const DOUBLE_CLICK_MS = 600;

function pruneViews(views: Record<string, TabView>, open: readonly DiffTab[]): Record<string, TabView> {
  const keys = Object.keys(views);
  if (keys.length <= MAX_TAB_VIEWS) return views;
  const kept = new Set(open.map((tab) => tab.key));
  const next = { ...views };
  for (const key of keys) {
    if (Object.keys(next).length <= MAX_TAB_VIEWS) break;
    if (!kept.has(key)) delete next[key];
  }
  return next;
}

/** A changed file as the rail names it: its path, or `old → new` when renamed. */
function changesFileLabel(
  root: string | null,
  status: GitStatusResponse | null,
  path: string,
): string {
  const file = status?.files.find((item) => item.filePath === path);
  return renameLabel(root, file?.originalPath, path) ?? relativePath(root, path);
}

/** What a tab shows, as one string: what a change of selection is compared by. */
function selectionIdentity(tab: DiffTab): string {
  return tab.kind === "changes"
    ? `changes\0${tab.path}`
    : `history\0${historySelectionKey(tab.shas)}\0${tab.path}`;
}

function stateSelectionIdentity(state: GitWorkspaceState): string | null {
  if (state.tab === "changes") {
    return state.selectedFilePath ? `changes\0${state.selectedFilePath}` : null;
  }
  const selection = historySelectionKey(state.selectedCommitShas);
  return selection && state.selectedCommitFilePath
    ? `history\0${selection}\0${state.selectedCommitFilePath}`
    : null;
}

function isChanged(value: string | undefined): boolean {
  const text = (value ?? "").trim();
  return text !== "" && text !== "." && text !== "?";
}

function sameRepoPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalize(a) === normalize(b);
}

function relativePath(root: string | null, path: string): string {
  if (!root) return path;
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normalizedPath = path.replace(/\\/g, "/");
  return normalizedPath.startsWith(`${normalizedRoot}/`)
    ? normalizedPath.slice(normalizedRoot.length + 1)
    : normalizedPath;
}

/** `old → new` for a rename; null when the path did not move. */
function renameLabel(
  root: string | null,
  originalPath: string | null | undefined,
  path: string,
): string | null {
  if (!originalPath || originalPath === path) return null;
  return `${relativePath(root, originalPath)} → ${relativePath(root, path)}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    let message = `${fallback} (HTTP ${response.status})`;
    try {
      const body = await response.json() as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Keep the status-based message.
    }
    throw new Error(message);
  }
  return response.json() as Promise<T>;
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 26,
        height: 26,
        padding: 0,
        border: "none",
        borderRadius: 5,
        background: "transparent",
        color: "var(--text-muted)",
        cursor: "pointer",
        flexShrink: 0,
      }}
      onMouseEnter={(event) => { event.currentTarget.style.color = "var(--text)"; }}
      onMouseLeave={(event) => { event.currentTarget.style.color = "var(--text-muted)"; }}
    >
      {children}
    </button>
  );
}

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.6-6.4" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 7, padding: 24, color: "var(--text-muted)", textAlign: "center" }}>
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.6 }} aria-hidden="true">
        <circle cx="12" cy="5" r="2.5" />
        <circle cx="6" cy="18" r="2.5" />
        <circle cx="18" cy="18" r="2.5" />
        <path d="M12 7.5v4a6.5 6.5 0 0 1-6 6.5M12 11.5a6.5 6.5 0 0 1 6 6.5" />
      </svg>
      <div style={{ fontSize: 14, color: "var(--text)" }}>{title}</div>
      {hint && <div style={{ fontSize: 12, maxWidth: 420 }}>{hint}</div>}
    </div>
  );
}

function SectionHeader({ label, count }: { label: string; count: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, height: 24, padding: "0 10px", color: "var(--text-dim)", fontSize: 10, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase" }}>
      <span>{label}</span>
      <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{count}</span>
    </div>
  );
}

const LIST_PAGE = 200;
const DIR_PAGE = 200;

interface DirectoryExpansion {
  files: GitFileStatus[];
  expanded: boolean;
  loading: boolean;
  truncated: boolean;
  error: string | null;
  visible: number;
}

function diffEmptyLabel(
  diff: GitFileDiffResponse | null,
  t: ReturnType<typeof useI18n>["t"],
): string {
  switch (diff?.kind) {
    case "binary":
      return t("git.diffBinary");
    case "too_large":
      return t("git.diffTooLarge");
    case "directory":
      return t("git.diffDirectory");
    case "no_changes":
      return t("git.diffNoChanges");
    case "unsupported":
      return t("git.diffUnsupported");
    default:
      return diff?.supported ? t("git.noTextDiff") : t("git.selectFileHint");
  }
}

const IMAGE_CHECKERBOARD = {
  backgroundImage:
    "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
} as const;

/** GitHub Desktop captions image panes with pixel dimensions and the encoded
 *  size, so read the size from the blob response's Content-Length. */
function useImageBytes(src: string | null): number | null {
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    setBytes(null);
    if (!src) return;
    const controller = new AbortController();
    apiFetch(src, { method: "HEAD", signal: controller.signal, lane: "background" })
      .then((response) => {
        const length = Number(response.headers.get("content-length"));
        if (Number.isFinite(length) && length >= 0) setBytes(length);
      })
      .catch(() => {
        // The image itself reports load failures; the size is optional.
      });
    return () => controller.abort();
  }, [src]);
  return bytes;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(2)} ${units[unit]}`;
}

function GitImageSide({
  src,
  label,
  tone,
  bytes,
  t,
  compact,
  wide,
}: {
  src: string;
  label: string;
  tone: "added" | "deleted";
  bytes: number | null;
  t: ReturnType<typeof useI18n>["t"];
  compact: boolean;
  wide: boolean;
}) {
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    setDimensions(null);
  }, [src]);
  const parts: string[] = [];
  if (dimensions) parts.push(`W: ${dimensions.width}px`, `H: ${dimensions.height}px`);
  if (bytes !== null) parts.push(`${t("git.imageSize")}: ${formatBytes(bytes)}`);
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        flex: "1 1 280px",
        minWidth: 0,
        maxWidth: compact || wide ? "100%" : "calc(50% - 8px)",
      }}
    >
      <div style={{ textAlign: "center", color: tone === "added" ? "var(--success)" : "var(--danger)", fontSize: 11, fontWeight: 600 }}>
        {label}
      </div>
      <div
        style={{
          ...IMAGE_CHECKERBOARD,
          border: "1px solid var(--border)",
          borderRadius: 6,
          padding: compact ? 6 : 10,
          minHeight: compact ? 80 : 160,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {failed ? (
          <span style={{ color: "var(--danger)", fontSize: 12 }}>{t("git.imageLoadFailed")}</span>
        ) : (
          <ImagePreview src={src} alt={label}>
            <img
              src={src}
              alt={label}
              onLoad={(event) => {
                const image = event.currentTarget;
                setDimensions({ width: image.naturalWidth, height: image.naturalHeight });
              }}
              onError={() => setFailed(true)}
              style={{
                display: "block",
                maxWidth: "100%",
                maxHeight: compact ? "22vh" : "46vh",
                objectFit: "contain",
              }}
            />
          </ImagePreview>
        )}
      </div>
      <div
        style={{
          minHeight: 15,
          textAlign: "center",
          color: "var(--text-muted)",
          fontFamily: "var(--font-mono)",
          fontSize: 11,
        }}
      >
        {parts.join(" | ")}
      </div>
    </div>
  );
}

interface ImageDiffPane {
  src: string;
  label: string;
}

/** The shared before/after image layout: red "Deleted" over the left image,
 *  green "Added" over the right one, dimensions and byte sizes beneath, and
 *  the size delta centred at the bottom (GitHub Desktop's image diff). */
export function ImageDiff({
  before,
  after,
  t,
  compact = false,
}: {
  before: ImageDiffPane | null;
  after: ImageDiffPane | null;
  t: ReturnType<typeof useI18n>["t"];
  compact?: boolean;
}) {
  const beforeBytes = useImageBytes(before?.src ?? null);
  const afterBytes = useImageBytes(after?.src ?? null);
  const single = !before || !after;
  const delta =
    beforeBytes !== null && afterBytes !== null ? afterBytes - beforeBytes : null;
  const percent =
    beforeBytes && afterBytes !== null ? Math.round((afterBytes / beforeBytes) * 100) : null;
  return (
    <div
      style={{
        height: compact ? "auto" : "100%",
        overflow: "auto",
        background: "var(--bg)",
        padding: compact ? 10 : 16,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-start",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: compact ? 10 : 12,
          margin: "auto 0",
          width: "100%",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: compact ? 10 : 16,
            alignItems: "flex-start",
            justifyContent: "center",
          }}
        >
          {before && (
            <GitImageSide src={before.src} label={before.label} tone="deleted" bytes={beforeBytes} t={t} compact={compact} wide={single} />
          )}
          {after && (
            <GitImageSide src={after.src} label={after.label} tone="added" bytes={afterBytes} t={t} compact={compact} wide={single} />
          )}
        </div>
        {!compact && delta !== null && percent !== null && (
          <div
            style={{
              textAlign: "center",
              color: delta >= 0 ? "var(--success)" : "var(--danger)",
              fontFamily: "var(--font-mono)",
              fontSize: 11,
            }}
          >
            {t("git.imageDiffStat", {
              delta: `${delta >= 0 ? "+" : "-"}${formatBytes(Math.abs(delta))}`,
              percent,
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function GitBlobUrl(root: string | null, filePath: string, rev: string): string | null {
  if (!root) return null;
  const params = new URLSearchParams({ cwd: root, path: filePath, rev });
  return `/api/git/blob?${params.toString()}`;
}

/** Binary images still get a before/after preview instead of only "binary". */
function GitImageDiff({
  root,
  filePath,
  oldPath,
  scope,
  status,
  t,
  compact = false,
}: {
  root: string | null;
  filePath: string;
  /** A rename's source path (absolute), so the old version still loads. */
  oldPath?: string | null;
  scope: "staged" | "unstaged" | "all";
  status?: string;
  t: ReturnType<typeof useI18n>["t"];
  compact?: boolean;
}) {
  const added = status === "added" || status === "untracked";
  const deleted = status === "deleted";
  const beforeRev = added ? null : scope === "unstaged" ? "index" : "head";
  const afterRev = deleted ? null : scope === "staged" ? "index" : "worktree";
  // An unstaged diff compares against the index, which already holds the new
  // path; only the HEAD-based scopes have the old path to read.
  const beforePath = scope === "unstaged" ? filePath : oldPath || filePath;
  const before = beforeRev ? GitBlobUrl(root, beforePath, beforeRev) : null;
  const after = afterRev ? GitBlobUrl(root, filePath, afterRev) : null;
  return (
    <ImageDiff
      before={before ? { src: before, label: t("git.imageDeleted") } : null}
      after={after ? { src: after, label: t("git.imageAdded") } : null}
      t={t}
      compact={compact}
    />
  );
}

/** An image file's before/after preview inside a commit or a commit range. */
function GitCommitImageDiff({
  root,
  beforeRev,
  afterRev,
  filePath,
  oldPath,
  t,
  compact = false,
}: {
  root: string | null;
  beforeRev: string | null;
  afterRev: string | null;
  filePath: string;
  oldPath?: string | null;
  t: ReturnType<typeof useI18n>["t"];
  compact?: boolean;
}) {
  const beforePath = oldPath || filePath;
  const url = (rev: string, path: string) => {
    if (!root) return null;
    const params = new URLSearchParams({ cwd: root, rev, path });
    return `/api/git/commit-blob?${params.toString()}`;
  };
  const before = beforeRev ? url(beforeRev, beforePath) : null;
  const after = afterRev ? url(afterRev, filePath) : null;
  return (
    <ImageDiff
      before={before ? { src: before, label: t("git.imageDeleted") } : null}
      after={after ? { src: after, label: t("git.imageAdded") } : null}
      t={t}
      compact={compact}
    />
  );
}

/** SVG diffs are text in Git but images in the browser; let the user keep
 *  both the rendered before/after and the source diff in view. */
function GitSvgDiff({
  root,
  filePath,
  oldPath,
  scope,
  status,
  patch,
  truncated,
  widePatch,
  fold,
  onExpandContext,
  t,
}: {
  root: string | null;
  filePath: string;
  oldPath?: string | null;
  scope: "staged" | "unstaged" | "all";
  status?: string;
  patch: string | null;
  truncated?: boolean;
  widePatch: string | null;
  fold: DiffFold;
  onExpandContext?: (gap: SplitDiffGap, direction: GapDirection) => void;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const [mode, setMode] = useState<"both" | "code" | "preview">("both");
  useEffect(() => {
    setMode("both");
  }, [filePath]);
  const modes: Array<{ id: typeof mode; label: string }> = [
    { id: "both", label: t("git.diffBoth") },
    { id: "code", label: t("git.diffCode") },
    { id: "preview", label: t("git.diffPreview") },
  ];
  return (
    <div style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div
        role="group"
        aria-label={t("git.diffPreview")}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          padding: "4px 8px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          flexShrink: 0,
        }}
      >
        <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>SVG</span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
          {modes.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={mode === item.id}
              onClick={() => setMode(item.id)}
              style={{
                padding: "3px 7px",
                border: "none",
                borderRadius: 4,
                background: mode === item.id ? "var(--bg-selected)" : "transparent",
                color: mode === item.id ? "var(--text)" : "var(--text-muted)",
                cursor: "pointer",
                fontSize: 10,
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      {mode === "preview" ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <GitImageDiff root={root} filePath={filePath} oldPath={oldPath} scope={scope} status={status} t={t} />
        </div>
      ) : mode === "code" ? (
        <div style={{ flex: 1, minHeight: 0 }}>
          <GitDiffView
            patch={patch}
            emptyLabel={t("git.noTextDiff")}
            widePatch={widePatch}
            fold={fold}
            onExpandContext={onExpandContext}
            truncated={truncated}
          />
        </div>
      ) : (
        <>
          <div style={{ flex: "0 0 auto", maxHeight: "44%", overflow: "auto", borderBottom: "1px solid var(--border)" }}>
            <GitImageDiff
              root={root}
              filePath={filePath}
              oldPath={oldPath}
              scope={scope}
              status={status}
              t={t}
              compact
            />
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <GitDiffView
              patch={patch}
              emptyLabel={t("git.noTextDiff")}
              widePatch={widePatch}
              fold={fold}
              onExpandContext={onExpandContext}
              truncated={truncated}
            />
          </div>
        </>
      )}
    </div>
  );
}

function ChangesRail({
  root,
  status,
  selectedFile,
  dirExpansion,
  visibleLimit,
  onSelectFile,
  onToggleDirectory,
  onShowMoreDirectory,
  onShowMore,
  loading,
  t,
}: {
  root: string | null;
  status: GitStatusResponse | null;
  selectedFile: { path: string; scope: "staged" | "unstaged" | "all" } | null;
  dirExpansion: Record<string, DirectoryExpansion>;
  visibleLimit: number;
  onSelectFile: (path: string, scope: "staged" | "unstaged" | "all", pin?: boolean) => void;
  onToggleDirectory: (path: string) => void;
  onShowMoreDirectory: (path: string) => void;
  onShowMore: () => void;
  loading: boolean;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const groups = useMemo(() => {
    const staged: GitFileStatus[] = [];
    const unstaged: GitFileStatus[] = [];
    const untracked: GitFileStatus[] = [];
    const conflicts: GitFileStatus[] = [];
    for (const file of status?.files ?? []) {
      if (file.status === "conflict") {
        conflicts.push(file);
        continue;
      }
      if (file.status === "untracked") {
        untracked.push(file);
        continue;
      }
      if (isChanged(file.indexStatus)) staged.push(file);
      if (isChanged(file.worktreeStatus)) unstaged.push(file);
    }
    return { staged, unstaged, untracked, conflicts };
  }, [status]);

  const total = status?.files.length ?? 0;
  const empty = !loading && total === 0;
  const activeGroups = [groups.conflicts, groups.staged, groups.unstaged, groups.untracked]
    .filter((group) => group.length > 0).length;
  const showSectionHeaders = activeGroups > 1;
  const summaryCount = status?.filesTruncated ? `${total}+` : total;
  const hasMore = [groups.conflicts, groups.staged, groups.unstaged, groups.untracked]
    .some((group) => group.length > visibleLimit);

  const renderUntracked = (file: GitFileStatus) => {
    if (file.kind !== "directory") {
      return (
        <ChangeRow
          key={`untracked:${file.filePath}`}
          file={file}
          root={root}
          scope="unstaged"
          selectedFile={selectedFile}
          onSelectFile={onSelectFile}
        />
      );
    }
    const expansion = dirExpansion[file.filePath];
    return (
      <div key={`directory:${file.filePath}`}>
        <ChangeRow
          file={file}
          root={root}
          scope="unstaged"
          selectedFile={selectedFile}
          onSelectFile={onSelectFile}
          isDirectory
          expanded={expansion?.expanded ?? false}
          dirLoading={expansion?.loading ?? false}
          onToggle={() => onToggleDirectory(file.filePath)}
        />
        {expansion?.expanded && (
          <div>
            {expansion.files.slice(0, expansion.visible).map((child) => (
              <ChangeRow
                key={`untracked-child:${child.filePath}`}
                file={child}
                root={root}
                scope="unstaged"
                selectedFile={selectedFile}
                onSelectFile={onSelectFile}
                indent={1}
              />
            ))}
            {!expansion.loading && !expansion.error && expansion.files.length === 0 && (
              <div style={{ padding: "4px 10px 4px 28px", color: "var(--text-muted)", fontSize: 10 }}>
                {t("git.dirEmpty")}
              </div>
            )}
            {expansion.error && (
              <div style={{ display: "flex", gap: 8, padding: "4px 10px 4px 28px", color: "var(--danger)", fontSize: 10 }}>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{expansion.error}</span>
                <button type="button" onClick={() => onToggleDirectory(file.filePath)} style={{ border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", fontSize: 10 }}>
                  {t("git.retry")}
                </button>
              </div>
            )}
            {!expansion.error && expansion.files.length > expansion.visible && (
              <button type="button" onClick={() => onShowMoreDirectory(file.filePath)} style={{ display: "block", width: "100%", padding: "4px 10px 4px 28px", border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", textAlign: "left", fontSize: 10 }}>
                {t("git.showMore")}
              </button>
            )}
            {expansion.truncated && (
              <div style={{ padding: "2px 10px 4px 28px", color: "var(--text-muted)", fontSize: 10 }}>
                {t("git.dirTruncated")}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="git-file-rail" style={{ paddingBottom: 8 }}>
      {!empty && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 30, padding: "0 10px", color: "var(--text-muted)", fontSize: 11 }}>
          {status?.untrackedTruncated
            ? t("git.changedItems", { count: summaryCount })
            : t("git.changedFiles", { count: summaryCount })}
        </div>
      )}
      {status?.filesTruncated && (
        <div
          role="status"
          style={{
            padding: "8px 10px",
            borderBottom: "1px solid var(--border)",
            color: "var(--text-muted)",
            fontSize: 10,
            lineHeight: 1.5,
          }}
        >
          {status.untrackedTruncated
            ? t("git.untrackedTruncated")
            : t("git.filesTruncated", { count: total })}
        </div>
      )}
      {loading && total === 0 ? (
        <div style={{ padding: 12, color: "var(--text-dim)", fontSize: 11 }}>{t("git.loading")}</div>
      ) : empty ? (
        <div style={{ padding: 20, color: "var(--text-muted)", fontSize: 12, textAlign: "center", lineHeight: 1.6 }}>
          {t("git.noChanges")}
        </div>
      ) : (
        <>
          {groups.conflicts.length > 0 && (
            <div>
              {showSectionHeaders && <SectionHeader label={t("git.conflicts")} count={groups.conflicts.length} />}
              {groups.conflicts.slice(0, visibleLimit).map((file) => (
                <ChangeRow key={`conflict:${file.filePath}`} file={file} root={root} scope="all" selectedFile={selectedFile} onSelectFile={onSelectFile} />
              ))}
            </div>
          )}
          {groups.staged.length > 0 && (
            <div>
              {showSectionHeaders && <SectionHeader label={t("git.staged")} count={groups.staged.length} />}
              {groups.staged.slice(0, visibleLimit).map((file) => (
                <ChangeRow key={`staged:${file.filePath}`} file={file} root={root} scope="staged" selectedFile={selectedFile} onSelectFile={onSelectFile} />
              ))}
            </div>
          )}
          {groups.unstaged.length > 0 && (
            <div>
              {showSectionHeaders && <SectionHeader label={t("git.unstaged")} count={groups.unstaged.length} />}
              {groups.unstaged.slice(0, visibleLimit).map((file) => (
                <ChangeRow key={`unstaged:${file.filePath}`} file={file} root={root} scope="unstaged" selectedFile={selectedFile} onSelectFile={onSelectFile} />
              ))}
            </div>
          )}
          {groups.untracked.length > 0 && (
            <div>
              {showSectionHeaders && <SectionHeader label={t("git.untracked")} count={groups.untracked.length} />}
              {groups.untracked.slice(0, visibleLimit).map(renderUntracked)}
            </div>
          )}
          {hasMore && (
            <button
              type="button"
              onClick={onShowMore}
              style={{ display: "block", width: "100%", padding: "6px 10px", border: "none", background: "transparent", color: "var(--accent)", cursor: "pointer", textAlign: "left", fontSize: 10 }}
            >
              {t("git.showMore")}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function ChangesPane({
  root,
  status,
  selectedFile,
  diff,
  diffLoading,
  widePatch,
  fold,
  onExpandContext,
  diffHeader,
  t,
}: {
  root: string | null;
  status: GitStatusResponse | null;
  selectedFile: { path: string; scope: "staged" | "unstaged" | "all" } | null;
  diff: GitFileDiffResponse | null;
  diffLoading: boolean;
  widePatch: string | null;
  fold: DiffFold;
  onExpandContext?: (gap: SplitDiffGap, direction: GapDirection) => void;
  /** The open files, drawn directly above the diff. */
  diffHeader?: React.ReactNode;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const selectedOriginalPath = selectedFile
    ? status?.files.find((file) => file.filePath === selectedFile.path)?.originalPath
    : null;
  const selectedOriginalAbsolute = selectedOriginalPath && root
    ? `${root.replace(/[\\/]+$/, "")}/${selectedOriginalPath}`
    : null;

  return (
    <div style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
      {diffHeader}
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
      {selectedFile ? (
        !diffLoading
          && getFileExt(selectedFile.path) === "svg"
          && diff?.supported
          && diff.kind === "text" ? (
          <GitSvgDiff
            root={root}
            filePath={selectedFile.path}
            oldPath={selectedOriginalAbsolute}
            scope={selectedFile.scope}
            status={diff.status}
            patch={diff.patch ?? null}
            truncated={diff.truncated}
            widePatch={widePatch}
            fold={fold}
            onExpandContext={onExpandContext}
            t={t}
          />
        ) : !diffLoading
          && isImagePath(selectedFile.path)
          && (diff?.kind === "binary" || diff?.kind === "too_large") ? (
          <GitImageDiff
            root={root}
            filePath={selectedFile.path}
            oldPath={selectedOriginalAbsolute}
            scope={selectedFile.scope}
            status={diff?.status}
            t={t}
          />
        ) : (
          <GitDiffView
            patch={diff?.supported ? diff.patch ?? null : null}
            emptyLabel={diffEmptyLabel(diff, t)}
            widePatch={widePatch}
            fold={fold}
            onExpandContext={onExpandContext}
            loading={diffLoading}
            truncated={diff?.truncated}
          />
        )
      ) : (
        <EmptyState title={t("git.selectFile")} hint={t("git.selectFileHint")} />
      )}
      </div>
    </div>
  );
}

function ChangeRow({
  file,
  root,
  scope,
  selectedFile,
  onSelectFile,
  isDirectory = false,
  expanded = false,
  dirLoading = false,
  onToggle,
  indent = 0,
}: {
  file: GitFileStatus;
  root: string | null;
  scope: "staged" | "unstaged" | "all";
  selectedFile: { path: string; scope: "staged" | "unstaged" | "all" } | null;
  onSelectFile: (path: string, scope: "staged" | "unstaged" | "all", pin?: boolean) => void;
  isDirectory?: boolean;
  expanded?: boolean;
  dirLoading?: boolean;
  onToggle?: () => void;
  indent?: number;
}) {
  const menu = useContextMenu();
  const { t } = useI18n();
  const path = relativePath(root, file.filePath);
  const directory = isDirectory || file.kind === "directory";
  const label = directory ? `${path}/` : renameLabel(root, file.originalPath, file.filePath) ?? path;
  const selected = !directory && selectedFile?.path === file.filePath && selectedFile.scope === scope;
  const openMenu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    menu.open({
      anchor: { kind: "point", x: event.clientX, y: event.clientY },
      items: filePathMenuItems({ absolute: file.filePath, relative: path, t }),
      ariaLabel: label,
    });
  };
  return (
    <button
      type="button"
      data-context-menu="git-file"
      onContextMenu={openMenu}
      onClick={() => {
        if (directory) onToggle?.();
        else onSelectFile(file.filePath, scope);
      }}
      onDoubleClick={() => {
        if (!directory) onSelectFile(file.filePath, scope, true);
      }}
      aria-expanded={directory ? expanded : undefined}
      title={label}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        minHeight: 30,
        padding: `4px 8px 4px ${8 + indent * 14}px`,
        border: "none",
        borderLeft: selected ? "2px solid var(--accent)" : "2px solid transparent",
        background: selected ? "var(--bg-selected)" : "transparent",
        color: "var(--text)",
        cursor: "pointer",
        textAlign: "left",
        fontSize: 11,
      }}
      onMouseEnter={(event) => { if (!selected) event.currentTarget.style.background = "var(--bg-hover)"; }}
      onMouseLeave={(event) => { if (!selected) event.currentTarget.style.background = "transparent"; }}
    >
      <span style={{ width: 10, flexShrink: 0, color: "var(--text-dim)", fontSize: 9, textAlign: "center" }}>
        {directory ? (dirLoading ? "…" : expanded ? "▾" : "▸") : ""}
      </span>
      <span style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {label}
      </span>
      <FileStatusIcon status={file.status} />
    </button>
  );
}

function HistoryRail({
  commits,
  selectedCommitShas,
  loading,
  pushTarget,
  onSelectCommit,
  t,
}: {
  commits: GitHistoryCommit[];
  /** Newest first; more than one is a Shift-clicked range. */
  selectedCommitShas: string[];
  loading: boolean;
  /** The remote-tracking ref a push would update, e.g. `origin/main`. */
  pushTarget: string | null;
  /** `extend` is true for a Shift-click, which grows the run from the anchor. */
  onSelectCommit: (sha: string, extend: boolean) => void;
  t: ReturnType<typeof useI18n>["t"];
}) {
  if (loading && commits.length === 0) {
    return <div style={{ padding: 12, color: "var(--text-dim)", fontSize: 11 }}>{t("git.loading")}</div>;
  }
  if (commits.length === 0) {
    return <div style={{ padding: 20, color: "var(--text-muted)", fontSize: 12, textAlign: "center" }}>{t("git.noCommits")}</div>;
  }
  return (
    <div className="git-commit-rail">
      {commits.map((commit) => {
        const selected = selectedCommitShas.includes(commit.sha);
        return (
          <button
            key={commit.sha}
            type="button"
            aria-selected={selected}
            onClick={(event) => onSelectCommit(commit.sha, event.shiftKey)}
            title={commit.subject}
            style={{
              display: "block",
              width: "100%",
              padding: "7px 10px",
              border: "none",
              borderLeft: selected ? "2px solid var(--accent)" : "2px solid transparent",
              borderBottom: "1px solid var(--border)",
              background: selected ? "var(--bg-selected)" : "transparent",
              color: "var(--text)",
              cursor: "pointer",
              textAlign: "left",
            }}
            onMouseEnter={(event) => { if (!selected) event.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(event) => { if (!selected) event.currentTarget.style.background = "transparent"; }}
          >
            <div style={{ display: "flex", alignItems: "baseline", gap: 7, minWidth: 0 }}>
              <span style={{ flexShrink: 0, color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 10 }}>{commit.shortSha}</span>
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11 }}>{commit.subject}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3, minWidth: 0, color: "var(--text-dim)", fontSize: 10 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{commit.author}</span>
              <span>·</span>
              <span style={{ flexShrink: 0 }}>{formatDate(commit.date)}</span>
              {(commit.refs.length > 0 || commit.unpushed) && (
                <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  {commit.refs.length > 0 && <span style={{ color: "var(--accent)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{commit.refs.join(", ")}</span>}
                  {commit.unpushed && (
                    <span
                      role="img"
                      title={t("git.notPushed", { target: pushTarget ?? "origin" })}
                      aria-label={t("git.notPushed", { target: pushTarget ?? "origin" })}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 4,
                        height: 20,
                        padding: "0 8px",
                        borderRadius: 999,
                        background: "var(--accent)",
                        color: "var(--accent-contrast)",
                        fontSize: 10,
                        fontWeight: 700,
                        lineHeight: 1,
                        flexShrink: 0,
                      }}
                    >
                      <ArrowUp size={13} strokeWidth={2.5} aria-hidden="true" />
                      {t("git.unpushed")}
                    </span>
                  )}
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function HistoryPane({
  root,
  projectRoot,
  selection,
  detail,
  range,
  rangeCommits,
  selectedFilePath,
  commitDiff,
  widePatch,
  fold,
  onExpandContext,
  onSelectFile,
  diffHeader,
  isMobile,
  t,
}: {
  root: string | null;
  /** The Git view's project, which the column width is remembered by. */
  projectRoot: string | null;
  /** The selected commits, newest first. More than one is a run. */
  selection: string[];
  detail: GitCommitDetail | null;
  range: GitCommitRangeDetail | null;
  /** The selected commits as the rail lists them, for the range's header. */
  rangeCommits: GitHistoryCommit[];
  selectedFilePath: string | null;
  commitDiff: string | null;
  widePatch: string | null;
  fold: DiffFold;
  onExpandContext?: (gap: SplitDiffGap, direction: GapDirection) => void;
  onSelectFile: (file: GitCommitFile, pin?: boolean) => void;
  /** The open files, drawn directly above the diff. */
  diffHeader?: React.ReactNode;
  isMobile: boolean;
  t: ReturnType<typeof useI18n>["t"];
}) {
  const menu = useContextMenu();
  const rangeMode = selection.length > 1;
  const files = range?.files ?? detail?.files ?? [];
  const totals = range
    ? { additions: range.additions, deletions: range.deletions }
    : detail ? { additions: detail.additions, deletions: detail.deletions } : null;
  const selectedFile = files.find((file) => file.path === selectedFilePath) ?? null;
  const oldestSha = selection[selection.length - 1] ?? null;
  const newestSha = selection[0] ?? null;
  const oldestShort = rangeCommits[rangeCommits.length - 1]?.shortSha ?? oldestSha?.slice(0, 7) ?? "";
  const newestShort = rangeCommits[0]?.shortSha ?? newestSha?.slice(0, 7) ?? "";
  // Long commit bodies used to push the diff off screen. The header is capped
  // by default and gets a drag handle; double-click returns it to the cap.
  const [messageHeight, setMessageHeight] = useState<number | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const messageResizeRef = useRef<{ startY: number; startHeight: number; maxHeight: number } | null>(null);
  const filesRowRef = useRef<HTMLDivElement>(null);
  const fileListWidthRef = useRef(COMMIT_FILE_WIDTH);
  const fileListResizer = useResizablePanel({
    ariaLabel: t("git.resizeCommitFiles"),
    cssVariable: "--git-commit-file-width",
    defaultWidth: COMMIT_FILE_WIDTH,
    getMaxWidth: () => railMaxWidth(filesRowRef.current, 320, COMMIT_FILE_MIN, COMMIT_FILE_MAX),
    growthDirection: "right",
    maxWidth: COMMIT_FILE_MAX,
    minWidth: COMMIT_FILE_MIN,
    persistClamp: false,
    storageKey: gitPanelStorageKey("commit-file", projectRoot),
    fallbackStorageKey: GIT_LEGACY_WIDTH_KEYS["commit-file"],
    widthRef: fileListWidthRef,
  });

  useEffect(() => {
    setMessageHeight(null);
  }, [historySelectionKey(selection)]);

  const startMessageResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const header = messageRef.current;
    const pane = header?.parentElement;
    if (!header || !pane) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    messageResizeRef.current = {
      startY: event.clientY,
      startHeight: header.getBoundingClientRect().height,
      maxHeight: Math.max(120, pane.getBoundingClientRect().height * 0.72),
    };
  };
  const moveMessageResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = messageResizeRef.current;
    if (!drag) return;
    setMessageHeight(Math.round(Math.min(drag.maxHeight, Math.max(52, drag.startHeight + event.clientY - drag.startY))));
  };
  const finishMessageResize = (event: React.PointerEvent<HTMLDivElement>) => {
    messageResizeRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Capture may already be released.
    }
  };

  if (selection.length === 0) {
    return <EmptyState title={t("git.selectCommit")} hint={t("git.selectCommitHint")} />;
  }
  if (!detail && !range) {
    return <div style={{ padding: 16, color: "var(--text-dim)", fontSize: 12 }}>{t("git.loading")}</div>;
  }

  return (
    <div style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div
        ref={messageRef}
        style={{
          flexShrink: 0,
          height: messageHeight ?? "auto",
          maxHeight: messageHeight === null ? "40%" : "72%",
          overflowY: "auto",
          padding: "10px 14px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
        }}
      >
        {rangeMode && range ? (
          <>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
              {t("git.commitsSelected", { count: selection.length })}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 5, color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)" }}>
              <span>{oldestShort} → {newestShort}</span>
              <span style={{ color: "var(--success)" }}>+{range.additions}</span>
              <span style={{ color: "var(--danger)" }}>-{range.deletions}</span>
            </div>
            {rangeCommits.length > 1 && (
              <pre style={{ margin: "8px 0 0", color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 11, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {rangeCommits.map((commit) => `${commit.shortSha} ${commit.subject}`).join("\n")}
              </pre>
            )}
          </>
        ) : detail ? (
          <>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{detail.subject}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 5, color: "var(--text-dim)", fontSize: 10, fontFamily: "var(--font-mono)" }}>
              <span>{detail.shortSha}</span>
              <span>{detail.author}</span>
              <span>{formatDate(detail.date)}</span>
              <span style={{ color: "var(--success)" }}>+{detail.additions}</span>
              <span style={{ color: "var(--danger)" }}>-{detail.deletions}</span>
            </div>
            {detail.body && detail.body.trim() !== detail.subject && (
              <pre style={{ margin: "8px 0 0", color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 11, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {detail.body}
              </pre>
            )}
          </>
        ) : null}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("git.resizeCommitMessage")}
        title={t("git.resizeCommitMessage")}
        tabIndex={0}
        onPointerDown={startMessageResize}
        onPointerMove={moveMessageResize}
        onPointerUp={finishMessageResize}
        onPointerCancel={finishMessageResize}
        onLostPointerCapture={() => { messageResizeRef.current = null; }}
        onDoubleClick={() => setMessageHeight(null)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          const header = messageRef.current;
          const pane = header?.parentElement;
          if (!header || !pane) return;
          event.preventDefault();
          const current = header.getBoundingClientRect().height;
          const max = Math.max(120, pane.getBoundingClientRect().height * 0.72);
          const next = current + (event.key === "ArrowUp" ? -24 : 24);
          setMessageHeight(Math.round(Math.min(max, Math.max(52, next))));
        }}
        onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
        onMouseLeave={(event) => { event.currentTarget.style.background = "var(--bg-panel)"; }}
        style={{
          position: "relative",
          flex: "0 0 6px",
          cursor: "row-resize",
          touchAction: "none",
          background: "var(--bg-panel)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 2,
            left: "50%",
            width: 34,
            height: 2,
            borderRadius: 1,
            background: "var(--border)",
            transform: "translateX(-50%)",
          }}
        />
      </div>
      <div ref={filesRowRef} style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: isMobile ? "column" : "row" }}>
        <div
          ref={fileListResizer.panelRef}
          style={{
            "--git-commit-file-width": `${fileListResizer.width}px`,
            width: isMobile ? "100%" : "var(--git-commit-file-width)",
            minWidth: isMobile ? 0 : "var(--git-commit-file-width)",
            maxHeight: isMobile ? 160 : undefined,
            overflow: "auto",
            borderRight: isMobile ? undefined : "1px solid var(--border)",
            borderBottom: isMobile ? "1px solid var(--border)" : undefined,
            background: "var(--bg-panel)",
            flexShrink: 0,
          } as React.CSSProperties}
        >
          <div style={{ display: "flex", alignItems: "center", height: 30, padding: "0 10px", color: "var(--text-muted)", fontSize: 11 }}>
            <span style={{ flex: 1, minWidth: 0 }} />
            <span style={{ flexShrink: 0 }}>{t("git.changedFiles", { count: files.length })}</span>
            <span style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 5, fontFamily: "var(--font-mono)", fontSize: 9 }}>
              {totals && (
                <>
                  <span style={{ color: "var(--success)" }}>+{totals.additions}</span>
                  <span style={{ color: "var(--danger)" }}>-{totals.deletions}</span>
                </>
              )}
            </span>
          </div>
          {files.map((file) => {
            const selected = selectedFile?.path === file.path;
            const label = renameLabel(root, file.oldPath, file.path) ?? relativePath(root, file.path);
            return (
              <button
                key={file.path}
                type="button"
                data-context-menu="git-file"
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  menu.open({
                    anchor: { kind: "point", x: event.clientX, y: event.clientY },
                    items: filePathMenuItems({
                      absolute: file.path,
                      relative: relativePath(root, file.path),
                      t,
                    }),
                    ariaLabel: file.path,
                  });
                }}
                onClick={() => onSelectFile(file)}
                onDoubleClick={() => onSelectFile(file, true)}
                title={label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 7,
                  width: "100%",
                  minHeight: 28,
                  padding: "3px 8px 3px 10px",
                  border: "none",
                  borderLeft: selected ? "2px solid var(--accent)" : "2px solid transparent",
                  background: selected ? "var(--bg-selected)" : "transparent",
                  color: "var(--text)",
                  cursor: "pointer",
                  textAlign: "left",
                  fontSize: 11,
                }}
              >
                <FileStatusIcon status={file.status} />
                <span style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
                {!file.binary && (
                  <span style={{ flexShrink: 0, fontFamily: "var(--font-mono)", fontSize: 9 }}>
                    <span style={{ color: "var(--success)" }}>+{file.additions}</span>{" "}
                    <span style={{ color: "var(--danger)" }}>-{file.deletions}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {!isMobile && (
          <div
            {...fileListResizer.separatorProps}
            className={`panel-resize-handle git-rail-resize-handle${fileListResizer.isResizing ? " is-resizing" : ""}`}
            data-resize-handle="git-commit-files"
          />
        )}
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {diffHeader}
          <div style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          {selectedFile && selectedFile.binary && isImagePath(selectedFile.path) ? (
            <GitCommitImageDiff
              root={root}
              beforeRev={selectedFile.status === "added"
                ? null
                : range ? range.base ?? null : detail?.parents[0] ?? null}
              afterRev={selectedFile.status === "deleted"
                ? null
                : range?.newest ?? detail?.sha ?? null}
              filePath={selectedFile.path}
              oldPath={selectedFile.oldPath}
              t={t}
            />
          ) : (
            <GitDiffView
              patch={commitDiff}
              emptyLabel={selectedFile?.binary ? t("git.binaryDiff") : t("git.noTextDiff")}
              widePatch={widePatch}
              fold={fold}
              onExpandContext={onExpandContext}
            />
          )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The project-scoped Git browser shown in the centre column. */
export function GitWorkspace({ projectRoot, state, active, isMobile, onChange }: Props) {
  const { t } = useI18n();
  const [repos, setRepos] = useState<GitRepo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [status, setStatus] = useState<GitStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [diff, setDiff] = useState<GitFileDiffResponse | null>(null);
  // The files opened in the pane, and which one the diff below is showing.
  const [tabs, setTabs] = useState<DiffTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // What each open tab has expanded: its own runs, whether the whole file is
  // open, and the wider patch those runs are filled from. Kept per tab so
  // coming back to a file finds it as it was left, and outliving the tab so a
  // file glanced at and closed opens again where it stopped.
  const [views, setViews] = useState<Record<string, TabView>>({});
  const [commits, setCommits] = useState<GitHistoryCommit[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [rangeDetail, setRangeDetail] = useState<GitCommitRangeDetail | null>(null);
  const [commitDiff, setCommitDiff] = useState<string | null>(null);
  // The commit a Shift-click grows the run from: the one the reader last
  // selected without Shift. It outlives re-renders but not the app.
  const commitAnchorRef = useRef<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [dirExpansion, setDirExpansion] = useState<Record<string, DirectoryExpansion>>({});
  const [visibleLimit, setVisibleLimit] = useState(LIST_PAGE);
  // The repository list above the tabs: the current repository, and the ones
  // the scan found under this project to switch to.
  const [repoMenu, setRepoMenu] = useState<SidebarMenuAnchor | null>(null);
  const repoButtonRef = useRef<HTMLButtonElement>(null);
  const diffCacheRef = useRef(new Map<string, GitFileDiffResponse>());
  // What the diff on screen belongs to, so a wider patch for the same file can
  // keep it rather than blanking the pane and scrolling back to the top.
  const shownDiffBaseRef = useRef<string | null>(null);
  const diffRef = useRef(diff);
  diffRef.current = diff;
  const diffOptions = useDiffOptions();
  const dirExpansionRef = useRef(dirExpansion);
  dirExpansionRef.current = dirExpansion;
  const stateRef = useRef(state);
  stateRef.current = state;
  // The selection as one string, so effects follow a change of commits rather
  // than the identity of the array.
  const commitSelection = historySelectionKey(state.selectedCommitShas);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  // The selection the strip last opened or closed a tab for: a change of it
  // that did not come from the strip still has to open one.
  const syncedSelectionRef = useRef<string | null>(null);
  // The preview tab the last single click took the place of. A double click
  // arrives as a click, a click and then the double: by the time it can pin the
  // tab, the preview it was opened beside is already gone, so it is put back.
  const replacedPreviewRef = useRef<{ tab: DiffTab; index: number; at: number } | null>(null);

  // The sidebar is one resizable column: its tab header and whichever rail is
  // showing (changed files or commits) share the width, so a drag on one tab is
  // still in place after switching tabs.
  const bodyRef = useRef<HTMLDivElement>(null);
  const sidebarWidthRef = useRef(SIDEBAR_WIDTH);
  const sidebarResizer = useResizablePanel({
    ariaLabel: t("layout.resizeSidebar"),
    cssVariable: "--git-sidebar-width",
    defaultWidth: SIDEBAR_WIDTH,
    getMaxWidth: () => railMaxWidth(bodyRef.current, 340, SIDEBAR_MIN, SIDEBAR_MAX),
    growthDirection: "right",
    maxWidth: SIDEBAR_MAX,
    minWidth: SIDEBAR_MIN,
    // A short window shows less without overwriting the project's own width.
    persistClamp: false,
    storageKey: gitPanelStorageKey("sidebar", projectRoot),
    fallbackStorageKey: GIT_LEGACY_WIDTH_KEYS.sidebar,
    widthRef: sidebarWidthRef,
  });

  // A press on a run's arrow is anchored: the lines it opens go in beside the
  // arrow, so the arrow itself must not move under the pointer.
  const revealAnchorRef = useRef<{ selector: string; top: number } | null>(null);
  const anchorReveal = useCallback((button: HTMLElement | null | undefined) => {
    const key = button?.getAttribute("data-gap-key");
    const way = button?.getAttribute("data-gap-way");
    revealAnchorRef.current = key && way && button
      ? { selector: `[data-gap-key="${key}"][data-gap-way="${way}"]`, top: button.getBoundingClientRect().top }
      : null;
  }, []);
  // Each tab remembers where it was scrolled to, so switching back lands on the
  // same lines rather than the top of the file.
  const diffPaneRef = useRef<HTMLDivElement>(null);
  const scrollMemoryRef = useRef(new Map<string, number>());
  const pendingScrollRef = useRef<{ key: string; top: number } | null>(null);
  // The tab whose patch is on screen: a scroll position may only be put back
  // once the rows it was taken from are the ones rendered again.
  const renderedTabRef = useRef<string | null>(null);
  const diffScroller = useCallback((): HTMLElement | null => (
    diffPaneRef.current?.querySelector<HTMLElement>('[data-context-menu="diff"]') ?? null
  ), []);
  const rememberScroll = useCallback(() => {
    const scroller = diffScroller();
    const key = activeKeyRef.current;
    if (scroller && key) scrollMemoryRef.current.set(key, scroller.scrollTop);
  }, [diffScroller]);

  // The tab on screen, and the runs it has open: the pane and the toolbar both
  // read the view of the tab the reader is looking at, so switching tabs takes
  // the expansion with it instead of starting over.
  const paneTabs = useMemo(() => tabs.filter((tab) => tab.kind === state.tab), [tabs, state.tab]);
  const activeTab = paneTabs.find((tab) => tab.key === activeKey) ?? null;
  const activeView = (activeTab ? views[activeTab.key] : undefined) ?? EMPTY_TAB_VIEW;
  const patchView = useCallback((key: string | null, change: (view: TabView) => TabView) => {
    if (!key) return;
    setViews((prev) => pruneViews({ ...prev, [key]: change(prev[key] ?? EMPTY_TAB_VIEW) }, tabsRef.current));
  }, []);
  const openGap = useCallback((gap: SplitDiffGap, direction: GapDirection, button?: HTMLElement | null) => {
    anchorReveal(button);
    patchView(activeKeyRef.current, (view) => ({
      ...view,
      all: false,
      gaps: revealGap(view.gaps, gap, direction),
    }));
  }, [anchorReveal, patchView]);
  // The rows a press opens arrive a frame or two later — the wider patch they
  // are cut from is fetched first — so the anchor waits for them: the first
  // render that moves the arrow is the one that opened its run, and the scroll
  // moves with it. A press that opens nothing lets the anchor go.
  useLayoutEffect(() => {
    const anchor = revealAnchorRef.current;
    if (!anchor) return;
    const button = document.querySelector<HTMLElement>(anchor.selector);
    if (!button) {
      revealAnchorRef.current = null;
      return;
    }
    const shift = button.getBoundingClientRect().top - anchor.top;
    if (Math.abs(shift) < 1) return;
    revealAnchorRef.current = null;
    for (let node = button.parentElement; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === "auto" || overflow === "scroll") {
        node.scrollTop += shift;
        return;
      }
    }
  });
  useEffect(() => {
    const timer = setTimeout(() => {
      revealAnchorRef.current = null;
    }, 2000);
    return () => clearTimeout(timer);
  }, [views]);

  // A tab switched to goes back to the line it was left at. The rows arrive
  // with its patch, so this waits for a container tall enough to hold them
  // rather than taking the clamp of an empty one.
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending) return;
    if (activeKeyRef.current !== pending.key || renderedTabRef.current !== pending.key) {
      if (activeKeyRef.current !== pending.key) pendingScrollRef.current = null;
      return;
    }
    const scroller = diffScroller();
    if (!scroller) return;
    scroller.scrollTop = pending.top;
    if (Math.abs(scroller.scrollTop - pending.top) < 2) pendingScrollRef.current = null;
  });
  useEffect(() => {
    if (!pendingScrollRef.current) return;
    const timer = setTimeout(() => {
      pendingScrollRef.current = null;
    }, 2000);
    return () => clearTimeout(timer);
  }, [activeKey]);

  const diffFold = useMemo<DiffFold>(
    () => ({ width: DIFF_CONTEXT_START, opened: activeView.gaps, all: activeView.all }),
    [activeView.gaps, activeView.all],
  );
  const expandAllOpen = activeView.all;
  const anyRunOpen = activeView.gaps.size > 0;
  const expandAllAvailable = state.tab === "changes"
    ? Boolean(state.selectedFilePath) && diff?.supported !== false
    : Boolean(state.selectedCommitFilePath);
  const toggleExpandAll = useCallback(() => {
    const close = expandAllOpen || anyRunOpen;
    patchView(activeKeyRef.current, (view) => ({ ...view, all: !close, gaps: NO_GAPS_OPEN }));
  }, [expandAllOpen, anyRunOpen, patchView]);

  // Directory expansions and cached patches belong to the repo/refresh they
  // were read in.
  useEffect(() => {
    setDirExpansion({});
    setVisibleLimit(LIST_PAGE);
    diffCacheRef.current.clear();
  }, [state.selectedRepoPath, refreshToken, state.tab]);

  // Tabs belong to the repository they were opened in; a refresh keeps them but
  // drops what was open in them, since the lines under those runs have moved.
  useEffect(() => {
    setTabs([]);
    setActiveKey(null);
    setViews({});
    scrollMemoryRef.current.clear();
  }, [state.selectedRepoPath]);
  // A refresh re-reads the file, so the wide patch an opened run was filled
  // from is re-read with it; the runs stay open, since one that is no longer
  // there simply has no lines to show.
  useEffect(() => {
    setViews((prev) => {
      if (!Object.values(prev).some((view) => view.wide !== null)) return prev;
      return Object.fromEntries(Object.entries(prev).map(([key, view]) => [key, { ...view, wide: null }]));
    });
  }, [refreshToken]);

  // Keep `onChange` in a ref: callers (the right dock) pass an inline arrow, so
  // depending on it would make `update` — and the scan effect below — restart
  // on every parent render.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const update = useCallback((next: Partial<GitWorkspaceState>) => {
    onChangeRef.current({ ...stateRef.current, ...next });
  }, []);

  // Opening a file is opening a tab: a single click looks at it, a double click
  // keeps it. The pane's selection follows the tab, so the diff below, the
  // rail's highlight and the strip never disagree about what is open.
  const selectTab = useCallback((tab: DiffTab, pin: boolean) => {
    rememberScroll();
    setTabs((prev) => {
      const next = openDiffTab(prev, tab, { pin, activeKey: activeKeyRef.current });
      const replaced = replacedPreviewRef.current;
      if (pin && replaced && Date.now() - replaced.at < DOUBLE_CLICK_MS
        && !next.some((item) => item.key === replaced.tab.key)) {
        replacedPreviewRef.current = null;
        const at = Math.min(replaced.index, next.length);
        return [...next.slice(0, at), replaced.tab, ...next.slice(at)];
      }
      const active = prev.find((item) => item.key === activeKeyRef.current);
      if (!pin && active?.preview && active.key !== tab.key
        && !next.some((item) => item.key === active.key)) {
        replacedPreviewRef.current = { tab: active, index: prev.indexOf(active), at: Date.now() };
      }
      return next;
    });
    pendingScrollRef.current = { key: tab.key, top: scrollMemoryRef.current.get(tab.key) ?? 0 };
    setActiveKey(tab.key);
    syncedSelectionRef.current = selectionIdentity(tab);
    if (tab.kind === "changes") update({ selectedFilePath: tab.path, selectedFileScope: tab.scope });
    else update({ selectedCommitShas: tab.shas, selectedCommitFilePath: tab.path });
  }, [rememberScroll, update]);

  const activateTab = useCallback((key: string) => {
    const tab = tabsRef.current.find((item) => item.key === key);
    if (tab) selectTab(tab, !tab.preview);
  }, [selectTab]);

  const lastClosedTabRef = useRef<DiffTab | null>(null);
  const closeTab = useCallback((key: string) => {
    const open = tabsRef.current;
    const closing = open.find((tab) => tab.key === key);
    if (!closing) return;
    lastClosedTabRef.current = closing;
    const next = neighbourTab(open, key);
    setTabs(closeDiffTab(open, key));
    if (activeKeyRef.current !== key) return;
    if (next) {
      selectTab(next, !next.preview);
      return;
    }
    setActiveKey(null);
    syncedSelectionRef.current = null;
    update(closing.kind === "changes"
      ? { selectedFilePath: null, selectedFileScope: "all" }
      : { selectedCommitFilePath: null });
  }, [selectTab, update]);

  // A selection that did not come from the strip — the state restored on
  // reload, a commit's first file, a file that left the working tree — opens
  // or drops the tab that goes with it.
  useEffect(() => {
    const identity = stateSelectionIdentity(state);
    if (identity === syncedSelectionRef.current) return;
    syncedSelectionRef.current = identity;
    if (state.tab === "changes") {
      const path = state.selectedFilePath;
      if (!path) {
        if (activeKeyRef.current) setActiveKey(null);
        return;
      }
      selectTab({
        key: changesTabKey(path),
        kind: "changes",
        path,
        scope: state.selectedFileScope,
        shas: [],
        label: changesFileLabel(state.selectedRepoPath, status, path),
        preview: true,
      }, false);
      return;
    }
    const path = state.selectedCommitFilePath;
    const shas = state.selectedCommitShas;
    if (!path || !commitSelection) {
      if (activeKeyRef.current) setActiveKey(null);
      return;
    }
    const files = rangeDetail?.files ?? detail?.files;
    selectTab({
      key: historyTabKey(commitSelection, path),
      kind: "history",
      path,
      scope: "all",
      shas,
      label: renameLabel(state.selectedRepoPath, files?.find((file) => file.path === path)?.oldPath, path) ?? path,
      preview: true,
    }, false);
  }, [state.tab, state.selectedFilePath, state.selectedFileScope, state.selectedCommitShas, state.selectedCommitFilePath, state.selectedRepoPath, status, detail, rangeDetail, commitSelection, selectTab]);

  const loadDirectory = useCallback((dirPath: string) => {
    const repoPath = stateRef.current.selectedRepoPath;
    if (!repoPath) return;
    setDirExpansion((prev) => ({
      ...prev,
      [dirPath]: {
        files: prev[dirPath]?.files ?? [],
        expanded: true,
        loading: true,
        truncated: prev[dirPath]?.truncated ?? false,
        error: null,
        visible: prev[dirPath]?.visible ?? DIR_PAGE,
      },
    }));
    const params = new URLSearchParams({
      cwd: repoPath,
      path: dirPath,
      limit: "500",
    });
    apiFetch(`/api/git/untracked?${params.toString()}`)
      .then((response) => readJson<{ files: GitFileStatus[]; truncated: boolean }>(response, t("git.loadDirFailed")))
      .then((data) => {
        if (stateRef.current.selectedRepoPath !== repoPath) return;
        setDirExpansion((prev) => {
          const existing = prev[dirPath];
          if (!existing) return prev;
          return {
            ...prev,
            [dirPath]: {
              ...existing,
              files: data.files ?? [],
              truncated: !!data.truncated,
              loading: false,
              error: null,
            },
          };
        });
      })
      .catch((reason) => {
        if (stateRef.current.selectedRepoPath !== repoPath) return;
        setDirExpansion((prev) => {
          const existing = prev[dirPath];
          if (!existing) return prev;
          return {
            ...prev,
            [dirPath]: {
              ...existing,
              loading: false,
              error: reason instanceof Error ? reason.message : String(reason),
            },
          };
        });
      });
  }, [t]);

  const toggleDirectory = useCallback((dirPath: string) => {
    const existing = dirExpansionRef.current[dirPath];
    if (existing?.expanded && !existing.error) {
      setDirExpansion((prev) => ({
        ...prev,
        [dirPath]: { ...existing, expanded: false },
      }));
      return;
    }
    if (existing && !existing.error && existing.files.length > 0) {
      setDirExpansion((prev) => ({
        ...prev,
        [dirPath]: { ...existing, expanded: true },
      }));
      return;
    }
    loadDirectory(dirPath);
  }, [loadDirectory]);

  const showMoreDirectory = useCallback((dirPath: string) => {
    setDirExpansion((prev) => {
      const existing = prev[dirPath];
      if (!existing) return prev;
      return {
        ...prev,
        [dirPath]: { ...existing, visible: existing.visible + DIR_PAGE },
      };
    });
  }, []);

  // A tab switch must not re-scan the workspace. Remember what the current
  // list covers and only pay for a scan when the project or refresh changes.
  const scannedRootRef = useRef<string | null>(null);
  const scannedRefreshRef = useRef(0);

  // Scan repositories whenever the project or refresh button changes.
  useEffect(() => {
    if (!projectRoot) {
      scannedRootRef.current = null;
      setRepos([]);
      return;
    }
    if (!active) return;
    if (scannedRootRef.current === projectRoot && scannedRefreshRef.current === refreshToken) return;
    const root = projectRoot;
    const controller = new AbortController();
    setReposLoading(true);
    setError(null);
    apiFetch(`/api/git/repos?root=${encodeURIComponent(root)}`, { signal: controller.signal })
      .then((response) => readJson<{ repos: GitRepo[] }>(response, t("git.loadReposFailed")))
      .then((data) => {
        const list = data.repos ?? [];
        scannedRootRef.current = root;
        scannedRefreshRef.current = refreshToken;
        setRepos(list);
        const current = stateRef.current;
        const selected = current.selectedRepoPath && list.some((repo) => repo.path === current.selectedRepoPath)
          ? current.selectedRepoPath
          : list.find((repo) => repo.isCurrent)?.path ?? list[0]?.path ?? null;
        if (selected !== current.selectedRepoPath) {
          update({
            selectedRepoPath: selected,
            selectedFilePath: null,
            selectedFileScope: "all",
            selectedCommitShas: [],
            selectedCommitFilePath: null,
          });
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setReposLoading(false);
      });
    return () => controller.abort();
  }, [active, projectRoot, refreshToken, t, update]);

  // Refresh the selected repository's status. Both tabs read its branch and
  // push state, so History does not wait for a visit to Changes to load it.
  useEffect(() => {
    if (!active || !state.selectedRepoPath) return;
    const controller = new AbortController();
    setStatusLoading(true);
    apiFetch(`/api/git/status?cwd=${encodeURIComponent(state.selectedRepoPath)}`, { signal: controller.signal })
      .then((response) => readJson<GitStatusResponse>(response, t("git.loadStatusFailed")))
      .then((next) => {
        setStatus(next);
        setError(null);
        const paths = new Set(next.files.map((file) => file.filePath));
        setTabs((prev) => {
          const kept = prev.filter((tab) => tab.kind !== "changes" || paths.has(tab.path));
          return kept.length === prev.length ? prev : kept;
        });
        const current = stateRef.current;
        if (current.selectedFilePath && !paths.has(current.selectedFilePath)) {
          update({ selectedFilePath: null, selectedFileScope: "all" });
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setStatusLoading(false);
      });
    return () => controller.abort();
  }, [active, state.selectedRepoPath, state.tab, refreshToken, t]);

  // Load the selected file's working-tree diff, scoped to its group.
  const selectedOriginalPath = status && sameRepoPath(status.repositoryRoot, state.selectedRepoPath)
    ? status.files.find((file) => file.filePath === state.selectedFilePath)?.originalPath ?? null
    : null;
  // Everything a diff belongs to apart from how much context it was cut with.
  const diffBaseKey = [state.selectedRepoPath, state.selectedFilePath, selectedOriginalPath, state.selectedFileScope, diffOptions.hideWhitespace].join("\0");
  useEffect(() => {
    if (!active || !state.selectedRepoPath || !state.selectedFilePath || state.tab !== "changes") {
      setDiff(null);
      setDiffLoading(false);
      shownDiffBaseRef.current = null;
      renderedTabRef.current = null;
      return;
    }
    const key = [state.selectedRepoPath, state.selectedFilePath, selectedOriginalPath, state.selectedFileScope, DIFF_CONTEXT_START, diffOptions.hideWhitespace].join("\0");
    const cached = diffCacheRef.current.get(key);
    if (cached) {
      setDiff(cached);
      setDiffLoading(false);
      shownDiffBaseRef.current = diffBaseKey;
      renderedTabRef.current = activeKeyRef.current;
      return;
    }
    // Asking for more context for the file already on screen keeps that patch
    // until the wider one lands: the pane must not blank out and scroll to the
    // top under the pointer. Any other change starts from the skeleton.
    const keepShown = shownDiffBaseRef.current === diffBaseKey && diffRef.current !== null;
    if (!keepShown) {
      setDiff(null);
      renderedTabRef.current = null;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      cwd: state.selectedRepoPath,
      path: state.selectedFilePath,
      scope: state.selectedFileScope,
      context: String(DIFF_CONTEXT_START),
    });
    if (selectedOriginalPath) params.set("oldPath", selectedOriginalPath);
    if (diffOptions.hideWhitespace) params.set("whitespace", "ignore");
    setDiffLoading(!keepShown);
    apiFetch(`/api/git/diff?${params.toString()}`, { signal: controller.signal })
      .then((response) => readJson<GitFileDiffResponse>(response, t("git.loadDiffFailed")))
      .then((next) => {
        if (controller.signal.aborted) return;
        const cache = diffCacheRef.current;
        cache.set(key, next);
        while (cache.size > 20) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        let bytes = 0;
        for (const value of cache.values()) bytes += value.patch?.length ?? 0;
        while (bytes > 16 * 1024 * 1024 && cache.size > 1) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          bytes -= cache.get(oldest)?.patch?.length ?? 0;
          cache.delete(oldest);
        }
        shownDiffBaseRef.current = diffBaseKey;
        renderedTabRef.current = activeKeyRef.current;
        setDiff(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDiff({ supported: false, kind: "unsupported" });
      })
      .finally(() => {
        if (!controller.signal.aborted) setDiffLoading(false);
      });
    return () => controller.abort();
  }, [active, state.selectedRepoPath, state.selectedFilePath, selectedOriginalPath, state.selectedFileScope, state.tab, refreshToken, t, diffOptions.hideWhitespace]);

  // The patch an opened run is filled from: the same file, widest context.
  const wantsWideDiff = (activeView.gaps.size > 0 || activeView.all) && activeView.wide === null && !diffLoading;
  useEffect(() => {
    if (!wantsWideDiff || !active || !state.selectedRepoPath || !state.selectedFilePath || state.tab !== "changes") return;
    // The patch lands in the tab it was fetched for, not whichever tab the
    // reader has moved on to while it was in flight.
    const key = activeKeyRef.current;
    const controller = new AbortController();
    const params = new URLSearchParams({
      cwd: state.selectedRepoPath,
      path: state.selectedFilePath,
      scope: state.selectedFileScope,
      context: String(DIFF_CONTEXT_MAX),
    });
    if (selectedOriginalPath) params.set("oldPath", selectedOriginalPath);
    if (diffOptions.hideWhitespace) params.set("whitespace", "ignore");
    apiFetch(`/api/git/diff?${params.toString()}`, { signal: controller.signal })
      .then((response) => readJson<GitFileDiffResponse>(response, t("git.loadDiffFailed")))
      .then((next) => {
        if (!controller.signal.aborted) patchView(key, (view) => ({ ...view, wide: next.patch ?? null }));
      })
      .catch(() => {
        if (!controller.signal.aborted) patchView(key, (view) => ({ ...view, wide: null }));
      });
    return () => controller.abort();
  }, [wantsWideDiff, active, state.selectedRepoPath, state.selectedFilePath, state.selectedFileScope, selectedOriginalPath, state.tab, diffOptions.hideWhitespace, t, patchView]);

  // Load history for the selected repository.
  useEffect(() => {
    if (!active || !state.selectedRepoPath || state.tab !== "history") return;
    const controller = new AbortController();
    setHistoryLoading(true);
    apiFetch(`/api/git/history?cwd=${encodeURIComponent(state.selectedRepoPath)}&limit=50&skip=0`, { signal: controller.signal })
      .then((response) => readJson<{ commits: GitHistoryCommit[] }>(response, t("git.loadHistoryFailed")))
      .then((data) => {
        setCommits(data.commits ?? []);
        setError(null);
        // A refreshed list may no longer hold every commit a saved selection
        // named; keep the ones it still has (and with them, their order).
        const current = stateRef.current;
        const present = new Set(data.commits.map((commit) => commit.sha));
        const kept = current.selectedCommitShas.filter((sha) => present.has(sha));
        if (kept.length !== current.selectedCommitShas.length) {
          update({
            selectedCommitShas: kept,
            selectedCommitFilePath: kept.length > 0 ? current.selectedCommitFilePath : null,
          });
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setHistoryLoading(false);
      });
    return () => controller.abort();
  }, [active, state.selectedRepoPath, state.tab, refreshToken, t, update]);

  // Load the selected commit's — or the selected run's — metadata and file
  // list. A run asks for the net change from its oldest commit's parent to its
  // newest commit instead of one commit's diff against its parent.
  useEffect(() => {
    const shas = state.selectedCommitShas;
    if (!active || !state.selectedRepoPath || shas.length === 0 || state.tab !== "history") {
      setDetail(null);
      setRangeDetail(null);
      return;
    }
    const controller = new AbortController();
    setDetail(null);
    setRangeDetail(null);
    const apply = (files: GitCommitFile[]) => {
      const current = stateRef.current;
      if (files.length > 0 && !files.some((file) => file.path === current.selectedCommitFilePath)) {
        update({ selectedCommitFilePath: files[0].path });
      }
    };
    if (shas.length === 1) {
      const params = new URLSearchParams({
        cwd: state.selectedRepoPath,
        sha: shas[0],
      });
      apiFetch(`/api/git/commit?${params.toString()}`, { signal: controller.signal })
        .then((response) => readJson<GitCommitDetail>(response, t("git.loadCommitFailed")))
        .then((next) => {
          setDetail(next);
          apply(next.files);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        });
    } else {
      const params = new URLSearchParams({
        cwd: state.selectedRepoPath,
        oldest: shas[shas.length - 1],
        newest: shas[0],
      });
      apiFetch(`/api/git/commit-range?${params.toString()}`, { signal: controller.signal })
        .then((response) => readJson<GitCommitRangeDetail>(response, t("git.loadCommitRangeFailed")))
        .then((next) => {
          setRangeDetail(next);
          apply(next.files);
        })
        .catch((reason) => {
          if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
        });
    }
    return () => controller.abort();
  }, [active, state.selectedRepoPath, commitSelection, state.tab, refreshToken, t, update]);

  const selectedCommits = useMemo(() => {
    const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
    return state.selectedCommitShas
      .map((sha) => bySha.get(sha))
      .filter((commit): commit is GitHistoryCommit => Boolean(commit));
  }, [commits, state.selectedCommitShas]);
  const selectedCommitFile = (rangeDetail?.files ?? detail?.files ?? [])
    .find((file) => file.path === state.selectedCommitFilePath) ?? null;
  // The line totals of the file on screen, which the diff's own header row
  // carries now that the pane's tabs are that row.
  const activeStats = state.tab === "changes"
    ? (diff?.supported && diff.kind === "text"
      ? { additions: diff.additions ?? 0, deletions: diff.deletions ?? 0 }
      : null)
    : (selectedCommitFile
      ? { additions: selectedCommitFile.additions, deletions: selectedCommitFile.deletions }
      : null);

  // Load the selected commit file's patch. A run reads the same file across
  // the whole range, so its lines are the net change and not the newest
  // commit's slice of it.
  useEffect(() => {
    const shas = state.selectedCommitShas;
    if (!active || !state.selectedRepoPath || shas.length === 0 || !selectedCommitFile || state.tab !== "history") {
      setCommitDiff(null);
      renderedTabRef.current = null;
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      cwd: state.selectedRepoPath,
      path: selectedCommitFile.path,
    });
    if (shas.length > 1) {
      params.set("oldest", shas[shas.length - 1]);
      params.set("newest", shas[0]);
    } else {
      params.set("sha", shas[0]);
    }
    if (selectedCommitFile.oldPath) params.set("oldPath", selectedCommitFile.oldPath);
    params.set("context", String(DIFF_CONTEXT_START));
    if (diffOptions.hideWhitespace) params.set("whitespace", "ignore");
    const endpoint = shas.length > 1 ? "/api/git/commit-range-diff" : "/api/git/commit-diff";
    apiFetch(`${endpoint}?${params.toString()}`, { signal: controller.signal })
      .then((response) => readJson<{ patch: string }>(response, t("git.loadDiffFailed")))
      .then((data) => {
        renderedTabRef.current = activeKeyRef.current;
        setCommitDiff(data.patch ?? null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCommitDiff(null);
      });
    return () => controller.abort();
  }, [active, state.selectedRepoPath, commitSelection, selectedCommitFile, state.tab, t, diffOptions.hideWhitespace]);

  // A commit's file: the same wide patch, for the runs a reader opens.
  const wantsWideCommitDiff = (activeView.gaps.size > 0 || activeView.all) && activeView.wide === null && commitDiff !== null;
  useEffect(() => {
    const shas = state.selectedCommitShas;
    if (!wantsWideCommitDiff || !active || !state.selectedRepoPath || shas.length === 0 || !selectedCommitFile || state.tab !== "history") return;
    const key = activeKeyRef.current;
    const controller = new AbortController();
    const params = new URLSearchParams({
      cwd: state.selectedRepoPath,
      path: selectedCommitFile.path,
      context: String(DIFF_CONTEXT_MAX),
    });
    if (shas.length > 1) {
      params.set("oldest", shas[shas.length - 1]);
      params.set("newest", shas[0]);
    } else {
      params.set("sha", shas[0]);
    }
    if (selectedCommitFile.oldPath) params.set("oldPath", selectedCommitFile.oldPath);
    if (diffOptions.hideWhitespace) params.set("whitespace", "ignore");
    const endpoint = shas.length > 1 ? "/api/git/commit-range-diff" : "/api/git/commit-diff";
    apiFetch(`${endpoint}?${params.toString()}`, { signal: controller.signal })
      .then((response) => readJson<{ patch: string }>(response, t("git.loadDiffFailed")))
      .then((data) => {
        if (!controller.signal.aborted) patchView(key, (view) => ({ ...view, wide: data.patch ?? null }));
      })
      .catch(() => {
        if (!controller.signal.aborted) patchView(key, (view) => ({ ...view, wide: null }));
      });
    return () => controller.abort();
  }, [wantsWideCommitDiff, active, state.selectedRepoPath, commitSelection, selectedCommitFile, state.tab, diffOptions.hideWhitespace, t, patchView]);

  // Refresh when the tab comes back to the foreground while the Git view is
  // open. Not on `focus`: a window that merely regains focus — a screenshot
  // tool, an overlay, a click on it after another window — never left the page,
  // and reloading the diff under the reader is not what coming back means.
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "visible") setRefreshToken((token) => token + 1);
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [active]);

  const selectedRepo = repos.find((repo) => repo.path === state.selectedRepoPath) ?? null;
  // The scan only discovers repositories; branch and dirty counts arrive with
  // the selected repository's status, and this guards the frame where the
  // previous repository's status is still in state.
  const selectedStatus = status && selectedRepo && sameRepoPath(status.repositoryRoot, selectedRepo.path)
    ? status
    : null;
  // A path that is staged and then edited again is one changed file, not two.
  const changedFilesCount = selectedStatus?.files.length ?? 0;
  const changedFilesLabel = `${changedFilesCount}${selectedStatus?.filesTruncated ? "+" : ""}`;
  // History names the remote ref a push would update on every unpushed row.
  const pushTarget = selectedStatus?.pushTarget ?? null;

  if (!projectRoot) {
    return <EmptyState title={t("git.selectProject")} hint={t("git.selectProjectHint")} />;
  }

  const currentRepoLabel = selectedRepo?.name
    ?? (reposLoading ? t("git.loading") : t("git.noRepos"));

  const openRepoMenu = () => {
    if (repoMenu) {
      setRepoMenu(null);
      return;
    }
    const button = repoButtonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    setRepoMenu({
      kind: "rect",
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
      align: "start",
    });
  };

  const repoMenuItems: SidebarMenuItem[] = [
    ...repos.map((repo): SidebarMenuItem => ({
      type: "item",
      id: `repo:${repo.path}`,
      label: repo.name,
      title: repo.path,
      note: repo.relativePath && repo.relativePath !== repo.name ? repo.relativePath : undefined,
      checked: repo.path === state.selectedRepoPath,
      onSelect: () => {
        if (repo.path === state.selectedRepoPath) return;
        update({
          selectedRepoPath: repo.path,
          selectedFilePath: null,
          selectedFileScope: "all",
          selectedCommitShas: [],
          selectedCommitFilePath: null,
        });
      },
    })),
    ...(repos.length === 0 ? [{
      type: "item",
      id: "no-repos",
      label: reposLoading ? t("git.loading") : t("git.noRepos"),
      disabled: true,
      onSelect: () => {},
    } as SidebarMenuItem] : []),
  ];

  // Pinned under the list: a long repository list must not push the rescan
  // (and the scan's reach) out of view.
  const repoMenuFooter = (
    <div className="git-repo-menu-footer">
      <button
        type="button"
        className="sidebar-menu-item git-repo-menu-rescan"
        data-sidebar-menu-item=""
        onClick={() => {
          setRepoMenu(null);
          setRefreshToken((token) => token + 1);
        }}
      >
        <span className="sidebar-menu-icon"><RefreshIcon /></span>
        <span className="sidebar-menu-label">{t("git.rescan")}</span>
      </button>
      {/* The scan's reach, said here so a repository below it is not read as a bug. */}
      <div className="git-repo-menu-hint">{t("git.scanDepthHint")}</div>
    </div>
  );

  // The Git view's own identity: the repository being browsed, above the
  // Changes/History tabs. The project block lives elsewhere (it moves next).
  const repoBar = (
    <div className="git-repo-bar">
      <button
        ref={repoButtonRef}
        type="button"
        className="git-repo-picker"
        title={selectedRepo?.path ?? t("git.repository")}
        aria-label={t("git.repository")}
        aria-haspopup="menu"
        aria-expanded={repoMenu !== null}
        disabled={reposLoading && repos.length === 0}
        onClick={openRepoMenu}
      >
        <FolderIcon size={13} />
        <span className="git-repo-picker-name">{currentRepoLabel}</span>
        {repos.length > 1 && <span className="git-repo-picker-count">{repos.length}</span>}
        <ChevronIcon size={9} className="git-repo-picker-chevron" />
      </button>
    </div>
  );

  const tabStrip = (
    <div
      role="tablist"
      style={{
        display: "flex",
        alignItems: "stretch",
        height: "var(--top-bar-height)",
        flexShrink: 0,
        borderBottom: "1px solid var(--border)",
      }}
    >
      {(["changes", "history"] as GitTab[]).map((tab) => {
        const selected = state.tab === tab;
        return (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => update({ tab })}
            style={{
              position: "relative",
              flex: 1,
              height: "100%",
              padding: "0 8px",
              border: "none",
              background: selected ? "var(--bg-selected)" : "transparent",
              color: selected ? "var(--text)" : "var(--text-muted)",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: selected ? 600 : 500,
            }}
          >
            {tab === "changes" ? t("git.changes") : t("git.history")}
            {tab === "changes" && changedFilesCount > 0 && (
              <span style={{ marginLeft: 6, color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>{changedFilesLabel}</span>
            )}
            {selected && <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2, background: "var(--accent)" }} />}
          </button>
        );
      })}
    </div>
  );

  // The files open in the pane, as a strip that sits directly on top of the
  // diff — in either tab, whatever else that pane has around its diff.
  const diffHeader = paneTabs.length === 0 ? null : (
    <div
      style={{
        display: "flex",
        alignItems: "stretch",
        minWidth: 0,
        flexShrink: 0,
        // A bar's height includes its separator: the line is drawn inside the
        // 36px rather than added to it, so this strip and the sidebar's tabs
        // above it end on the same pixel.
        height: "var(--top-bar-height)",
        boxSizing: "border-box",
        boxShadow: "inset 0 -1px 0 var(--border)",
        background: "var(--bg-panel)",
      } as React.CSSProperties}
    >
      <TabBar
        tabs={paneTabs.map((tab) => ({
          id: tab.key,
          label: paneTabs.length === 1 ? tab.label : tabLabel(tab.path),
          filePath: tab.path,
          preview: tab.preview,
        }))}
        activeTabId={activeKey ?? ""}
        // A lone tab carries the whole path, as the header it replaced did;
        // several shorten to their file names and share the room.
        maxTabWidth={paneTabs.length === 1 ? 640 : 180}
        onSelectTab={activateTab}
        onCloseTab={closeTab}
        onTabDoubleClick={activateTab}
        scrollControls
      />
      {activeStats && (
        <span
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            padding: "0 12px",
            flexShrink: 0,
            fontFamily: "var(--font-mono)",
            fontSize: 10,
          }}
        >
          <span style={{ color: "var(--success)" }}>+{activeStats.additions}</span>
          <span style={{ color: "var(--danger)" }}>-{activeStats.deletions}</span>
        </span>
      )}
    </div>
  );

  // The right pane's own header: the sidebar carries the repository and tabs,
  // this carries the selected repository's state and the view's actions.
  const repoHeader = (
    <div
      className="git-repo-controls"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 8,
        height: "var(--top-bar-height)",
        width: "100%",
        minWidth: 0,
        flexShrink: 0,
        padding: "0 8px",
        overflow: "hidden",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg-panel)",
      }}
    >
      <button
        type="button"
        className="file-viewer-icon-button"
        onClick={toggleExpandAll}
        disabled={!expandAllAvailable}
        aria-pressed={expandAllOpen || anyRunOpen}
        title={expandAllOpen || anyRunOpen ? t("diff.collapseAll") : t("diff.expandAll")}
        aria-label={expandAllOpen || anyRunOpen ? t("diff.collapseAll") : t("diff.expandAll")}
        style={expandAllOpen || anyRunOpen ? { color: "var(--accent)", borderColor: "var(--accent)" } : undefined}
      >
        <FoldGlyph way={expandAllOpen || anyRunOpen ? "unfold" : "fold"} />
      </button>
      <DiffOptionsMenu />

      {!isMobile && selectedRepo && selectedStatus && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, color: "var(--text-muted)", fontSize: 10, fontFamily: "var(--font-mono)" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" />
              <path d="M6 8.5v7M8.5 6h4a5.5 5.5 0 0 1 5.5 5.5v.5" />
            </svg>
            {selectedStatus.branch ?? t("git.detached")}
          </span>
          {(selectedStatus.behind ?? 0) > 0 && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 2, color: "var(--danger)" }}>
              <ArrowDown size={12} strokeWidth={2.5} aria-hidden="true" />
              {selectedStatus.behind}
            </span>
          )}
          {changedFilesCount > 0 && <span style={{ color: "var(--text)" }}>● {changedFilesLabel}</span>}
        </div>
      )}
      {isMobile && changedFilesCount > 0 && (
        <span style={{ flexShrink: 0, color: "var(--text)", fontSize: 10, fontFamily: "var(--font-mono)" }}>● {changedFilesLabel}</span>
      )}

      {error && <span title={error} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--danger)", fontSize: 10 }}>{error}</span>}
      <IconButton label={t("git.refresh")} onClick={() => setRefreshToken((token) => token + 1)}>
        <RefreshIcon />
      </IconButton>
    </div>
  );

  const noRepos = repos.length === 0 && !reposLoading;

  useShortcutCommand("tab.close", () => {
    const key = activeKeyRef.current;
    if (key) closeTab(key);
  }, active && Boolean(activeKey));
  useShortcutCommand("tabs.next", () => {
    const open = tabsRef.current.filter((tab) => tab.kind === stateRef.current.tab);
    if (open.length === 0) return;
    const index = Math.max(0, open.findIndex((tab) => tab.key === activeKeyRef.current));
    const next = open[(index + 1) % open.length];
    if (next) selectTab(next, !next.preview);
  }, active && paneTabs.length > 1);
  useShortcutCommand("tabs.prev", () => {
    const open = tabsRef.current.filter((tab) => tab.kind === stateRef.current.tab);
    if (open.length === 0) return;
    const index = Math.max(0, open.findIndex((tab) => tab.key === activeKeyRef.current));
    const next = open[(index - 1 + open.length) % open.length];
    if (next) selectTab(next, !next.preview);
  }, active && paneTabs.length > 1);
  useShortcutCommand("tab.reopen", () => {
    const closed = lastClosedTabRef.current;
    if (!closed) return;
    lastClosedTabRef.current = null;
    selectTab(closed, true);
  }, active && Boolean(lastClosedTabRef.current));

  return (
    <div style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0, flex: 1, display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      <div
        ref={bodyRef}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
        }}
      >
        {/* One sidebar column: the tabs are its header and the active rail is
            its body, so both follow the same separator and the width survives
            switching between Changes and History. */}
        <div
          ref={sidebarResizer.panelRef}
          className="git-sidebar"
          style={{
            "--git-sidebar-width": `${sidebarResizer.width}px`,
            width: isMobile ? "100%" : "var(--git-sidebar-width)",
            minWidth: isMobile ? 0 : "var(--git-sidebar-width)",
            maxHeight: isMobile ? 260 : undefined,
            flexShrink: 0,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background: "var(--bg-panel)",
            borderRight: isMobile ? undefined : "1px solid var(--border)",
            borderBottom: isMobile ? "1px solid var(--border)" : undefined,
          } as React.CSSProperties}
        >
          {repoBar}
          {tabStrip}
          <div key={state.tab} style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
            {!noRepos && (state.tab === "changes" ? (
              <ChangesRail
                root={state.selectedRepoPath}
                status={status}
                selectedFile={state.selectedFilePath ? { path: state.selectedFilePath, scope: state.selectedFileScope } : null}
                dirExpansion={dirExpansion}
                visibleLimit={visibleLimit}
                loading={statusLoading}
                t={t}
                onSelectFile={(path, scope, pin) => selectTab({
                  key: changesTabKey(path),
                  kind: "changes",
                  path,
                  scope,
                  shas: [],
                  label: changesFileLabel(state.selectedRepoPath, status, path),
                  preview: !pin,
                }, Boolean(pin))}
                onToggleDirectory={toggleDirectory}
                onShowMoreDirectory={showMoreDirectory}
                onShowMore={() => setVisibleLimit((limit) => limit + LIST_PAGE)}
              />
            ) : (
              <HistoryRail
                commits={commits}
                selectedCommitShas={state.selectedCommitShas}
                loading={historyLoading}
                pushTarget={selectedStatus?.pushTarget ?? null}
                t={t}
                onSelectCommit={(sha, extend) => {
                  if (!extend) commitAnchorRef.current = sha;
                  const shas = extend
                    ? commitSelectionRange(
                      commits,
                      commitAnchorRef.current ?? state.selectedCommitShas[0] ?? null,
                      sha,
                    )
                    : [sha];
                  update({ selectedCommitShas: shas, selectedCommitFilePath: null });
                }}
              />
            ))}
          </div>
        </div>
        {!isMobile && (
          <div
            {...sidebarResizer.separatorProps}
            className={`panel-resize-handle git-rail-resize-handle${sidebarResizer.isResizing ? " is-resizing" : ""}`}
            data-resize-handle="git-sidebar"
          />
        )}
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {repoHeader}
          <div ref={diffPaneRef} style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: "hidden" }}>
            {noRepos ? (
              <EmptyState title={t("git.noRepos")} hint={t("git.noReposHint")} />
            ) : state.tab === "changes" ? (
              <ChangesPane
                root={state.selectedRepoPath}
                status={status}
                selectedFile={state.selectedFilePath ? { path: state.selectedFilePath, scope: state.selectedFileScope } : null}
                diff={diff}
                diffLoading={diffLoading}
                widePatch={activeView.wide}
                fold={diffFold}
                diffHeader={diffHeader}
                t={t}
                onExpandContext={openGap}
              />
            ) : (
              <HistoryPane
                root={state.selectedRepoPath}
                projectRoot={projectRoot}
                selection={state.selectedCommitShas}
                detail={detail}
                range={rangeDetail}
                rangeCommits={selectedCommits}
                selectedFilePath={state.selectedCommitFilePath}
                commitDiff={commitDiff}
                isMobile={isMobile}
                widePatch={activeView.wide}
                fold={diffFold}
                diffHeader={diffHeader}
                t={t}
                onExpandContext={openGap}
                onSelectFile={(file, pin) => selectTab({
                  key: historyTabKey(commitSelection, file.path),
                  kind: "history",
                  path: file.path,
                  scope: "all",
                  shas: state.selectedCommitShas,
                  label: renameLabel(state.selectedRepoPath, file.oldPath, file.path) ?? relativePath(state.selectedRepoPath, file.path),
                  preview: !pin,
                }, Boolean(pin))}
              />
            )}
          </div>
        </div>
      </div>
      <SidebarMenu
        open={repoMenu !== null}
        anchor={repoMenu}
        sheet={isMobile}
        ariaLabel={t("git.repositories")}
        title={t("git.repositories")}
        items={repoMenuItems}
        filter={{
          placeholder: t("git.searchRepositories"),
          emptyLabel: t("git.noMatchingRepositories"),
        }}
        footer={repoMenuFooter}
        pinFooter
        cancelLabel={t("sidebar.cancel")}
        onClose={() => setRepoMenu(null)}
        returnFocusTo={repoButtonRef.current}
        width={280}
      />
    </div>
  );
}
