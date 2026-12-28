"use client";

import { forwardRef, useState, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { FileIcon, FolderIcon } from "./FileIcons";
import { FileStatusIcon } from "./FileStatusIcon";
import { DismissButton } from "./DismissButton";
import {
  encodeFilePathForApi,
  getFileDirectory,
  getFileName,
  getRelativeFilePath,
  joinFilePath,
  normalizeFilePathSlashes,
} from "@/lib/file-paths";
import type { GitFileStatus, GitStatusResponse } from "@/lib/git-types";
import { fileStatusMessageKey } from "@/lib/file-status";
import type { FileIndexEntry } from "@/lib/file-fuzzy";
import { apiJson } from "@/lib/api-fetch";
import { responseError } from "@/lib/errors";
import {
  collectDroppedItems,
  fileUploadItems,
  inspectUpload,
  MAX_UPLOAD_TOTAL_BYTES,
  pickedFolderItems,
  uploadFiles,
  uploadTotalBytes,
  type DroppedItem,
  type UploadConflictStrategy,
  type UploadError,
  type UploadItem,
  type UploadResponse,
} from "@/lib/file-upload-client";
import { buildSearchTree, type SearchTreeNode } from "@/lib/search-tree";
import type { FileTreeHiddenReason } from "@/lib/file-tree-visibility";
import { createExpandedPathsMemory } from "@/lib/file-tree-expansion";
import { loadChangesViewMode, saveChangesViewMode, type ChangesViewMode } from "@/lib/sidebar-prefs";
import { hasDraggedFiles, resolveDroppedItems } from "@/hooks/useDragDrop";
import { useI18n } from "@/hooks/useI18n";
import { useContextMenu } from "@/hooks/useContextMenu.js";
import { copyText } from "@/lib/clipboard";
import { SidebarToast, type SidebarToastData } from "./SidebarToast";
import { loadFileManagerSupport, revealApplies, revealMenuLabelKey } from "@/lib/context-menu/file-manager.js";
import { desktopPlatform } from "@/lib/desktop";
type Translate = ReturnType<typeof useI18n>["t"];

/** An IME composition key (Enter/Escape while composing belongs to the IME, not the form). */
function isImeKey(event: React.KeyboardEvent<HTMLInputElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

/** Why a listed entry is normally left out; only listings with `hidden=1` report it. */
type HiddenReason = Exclude<FileTreeHiddenReason, "always">;

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  /** Where a directory link leads when that is outside the browsable roots. */
  outsideLinkTarget?: string;
  /** That target contains the project or the home folder. */
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

interface FileNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  size: number;
  children?: FileNode[];
  loaded?: boolean;
  outsideLinkTarget?: string;
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

interface Props {
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  refreshKey?: number;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  onAtMentions?: (relativePaths: string[]) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  onFileSearchOpenChange?: (open: boolean) => void;
  /** Also list what Git ignores, dimmed (the explorer bar's switch). */
  showHidden?: boolean;
  /** An entry moved (drag or menu): open views of `from` and everything under it follow to `to`. */
  onPathMoved?: (from: string, to: string) => void;
}

export interface FileExplorerHandle {
  openUploadPicker: () => void;
  /** Ask for a whole folder, uploaded with its subfolders. */
  openFolderPicker: () => void;
  /** Ask for a name and create a folder at the root. */
  newFolder: () => void;
  /** Expand the path's parents, highlight it, and scroll it into view. */
  revealPath: (fullPath: string) => void;
}

type UploadPhase = "idle" | "checking" | "uploading";

/** A tree row dragged onto a folder (`text/plain` keeps a stray drop harmless). */
const ENTRY_DRAG_TYPE = "application/x-pi-star-entry";

function draggingEntry(dataTransfer: DataTransfer | null): string | null {
  if (!dataTransfer || !dataTransfer.types.includes(ENTRY_DRAG_TYPE)) return null;
  return dataTransfer.getData(ENTRY_DRAG_TYPE) || null;
}

// Each folder's open directories for the page's life, so moving to another
// project and back (a session picked in another group) does not fold the tree.
const expandedPathsByCwd = createExpandedPathsMemory();

interface UploadSummary {
  directory: string;
  uploaded: string[];
  skipped: string[];
  errors: UploadError[];
}

interface PendingConflict {
  directory: string;
  items: UploadItem[];
  conflicts: string[];
  nonReplaceable: string[];
}

/** Entries a directory lists per page; "Show more" reads the next page. */
export const FILE_LIST_PAGE_SIZE = 200;

interface FilePage {
  entries: FileNode[];
  total: number;
}

async function fetchEntries(
  dirPath: string,
  showHidden = false,
  offset = 0,
  limit = FILE_LIST_PAGE_SIZE,
): Promise<FilePage> {
  const encoded = encodeFilePathForApi(dirPath);
  const params = new URLSearchParams({ type: "list", offset: String(offset), limit: String(limit) });
  if (showHidden) params.set("hidden", "1");
  const res = await fetch(`/api/files/${encoded}?${params.toString()}`);
  if (!res.ok) throw await responseError(res, "Failed to load files");
  const data = await res.json() as { entries?: FileEntry[]; total?: number };
  const entries = (data.entries ?? []).map((e) => ({
    name: e.name,
    fullPath: joinFilePath(dirPath, e.name),
    isDir: e.isDir,
    size: e.size,
    children: e.isDir ? [] : undefined,
    loaded: !e.isDir,
    outsideLinkTarget: e.outsideLinkTarget,
    outsideLinkEncloses: e.outsideLinkEncloses,
    hidden: e.hidden,
  }));
  // An older server has no `total`: the page is all it sent.
  const total = typeof data.total === "number" ? Math.max(data.total, offset + entries.length) : offset + entries.length;
  return { entries, total };
}

// Sends the target the operator was shown, so a link pointed elsewhere since
// the listing is refused instead of granting a directory nobody looked at.
async function allowOutsideLink(linkPath: string, target: string): Promise<void> {
  const res = await fetch(`/api/files/${encodeFilePathForApi(linkPath)}?type=allow-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }),
  });
  if (!res.ok) throw await responseError(res, "Failed to allow the linked folder");
}

async function fetchGitStatus(cwd: string): Promise<GitStatusResponse> {
  const params = new URLSearchParams({ cwd, stats: "1" });
  const res = await fetch(`/api/git/status?${params.toString()}`);
  if (!res.ok) throw new Error(`Failed to load Git status (HTTP ${res.status})`);
  return res.json() as Promise<GitStatusResponse>;
}

function MentionIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
    </svg>
  );
}

function OutsideLinkIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

// Listed only while the explorer shows ignored files: dimmed like VS Code's
// ignored entries, the reason in the name's tooltip.
const HIDDEN_ENTRY_OPACITY = 0.55;
const HIDDEN_REASON_KEYS = {
  ignored: "files.hiddenIgnored",
  excluded: "files.hiddenExcluded",
} as const satisfies Record<HiddenReason, string>;

export function TreeNode({
  node,
  depth,
  cwd,
  onOpenFile,
  onAtMention,
  expandedPaths,
  onToggleExpanded,
  refreshToken,
  highlightedPaths,
  gitStatusByPath,
  changedDirectoryPaths,
  showHidden = false,
  parentHidden,
  dropTargetPath,
  onDropFiles,
  onDropError,
  onDropTargetChange,
  onTreeChanged,
  onEntryDropped,
  onEntryRenamed,
  revealAvailable = true,
  t,
}: {
  node: FileNode;
  depth: number;
  cwd: string;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  expandedPaths: Set<string>;
  onToggleExpanded: (fullPath: string, open: boolean) => void;
  refreshToken?: string;
  highlightedPaths: Set<string>;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  showHidden?: boolean;
  /** Set inside a hidden directory: Git has no answer there, so its entries inherit the reason. */
  parentHidden?: HiddenReason;
  dropTargetPath?: string | null;
  onDropFiles?: (directory: string, items: DroppedItem[]) => void;
  onDropError?: (message: string) => void;
  onDropTargetChange?: (path: string | null) => void;
  /** A rename/delete changed this listing: reload loaded directories. */
  onTreeChanged?: () => void;
  /** A row was dropped onto this folder: move it there (the explorer validates). */
  onEntryDropped?: (source: string, directory: string) => void;
  /** A rename finished: the explorer offers Undo and follows open views. */
  onEntryRenamed?: (from: string, to: string) => void;
  /** Whether this page may open the server's file manager (false for a remote browser). */
  revealAvailable?: boolean;
  t: Translate;
}) {
  const menu = useContextMenu();
  const open = expandedPaths.has(node.fullPath);
  const hidden = node.hidden ?? parentHidden;
  const [entryDragOver, setEntryDragOver] = useState(false);
  const isDropTarget = node.isDir && (dropTargetPath === node.fullPath || entryDragOver);
  const highlighted = highlightedPaths.has(node.fullPath);
  const normalizedPath = normalizeFilePathSlashes(node.fullPath);
  const gitStatus = gitStatusByPath.get(normalizedPath);
  const containsGitChanges = node.isDir && (
    gitStatus !== undefined || changedDirectoryPaths.has(normalizedPath)
  );
  const [children, setChildren] = useState<FileNode[]>(node.children ?? []);
  const [loaded, setLoaded] = useState(node.loaded ?? false);
  const [loadedCount, setLoadedCount] = useState(node.children?.length ?? 0);
  const [totalEntries, setTotalEntries] = useState(node.children?.length ?? 0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadedCountRef = useRef(loadedCount);
  loadedCountRef.current = loadedCount;
  const loadIdRef = useRef(0);
  const [hovered, setHovered] = useState(false);
  const [allowedLinkTarget, setAllowedLinkTarget] = useState<string | null>(null);
  const [allowingLink, setAllowingLink] = useState(false);
  const [allowLinkError, setAllowLinkError] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameName, setRenameName] = useState(node.name);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const renameDialogRef = useRef<HTMLDialogElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  // A link leading outside the project is refused until the operator allows
  // its target, so it asks for that instead of listing (#748).
  const pendingLinkTarget = node.outsideLinkTarget && node.outsideLinkTarget !== allowedLinkTarget
    ? node.outsideLinkTarget
    : null;

  // A listing that reports the link again (a server restart forgets allowed
  // targets, or the link was pointed elsewhere) needs a new decision.
  useEffect(() => {
    setAllowedLinkTarget(null);
    setAllowLinkError(null);
  }, [node.outsideLinkTarget]);

  const reloadChildren = useCallback(async (limit = FILE_LIST_PAGE_SIZE) => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setLoadingMore(false);
    setLoadError(null);
    try {
      const page = await fetchEntries(node.fullPath, showHidden, 0, limit);
      if (loadId !== loadIdRef.current) return;
      setChildren(page.entries);
      setLoadedCount(page.entries.length);
      setTotalEntries(page.total);
      setLoaded(true);
    } catch (error) {
      if (loadId !== loadIdRef.current) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadId === loadIdRef.current) setLoading(false);
    }
  }, [node.fullPath, showHidden]);

  const loadChildren = useCallback(async (force = false) => {
    if (loaded && !force) return;
    await reloadChildren();
  }, [loaded, reloadChildren]);

  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !loaded || loadedCount >= totalEntries) return;
    const loadId = loadIdRef.current;
    const offset = loadedCount;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const page = await fetchEntries(node.fullPath, showHidden, offset, FILE_LIST_PAGE_SIZE);
      if (loadId !== loadIdRef.current) return;
      setChildren((previous) => {
        const seen = new Set(previous.map((child) => child.fullPath));
        return [...previous, ...page.entries.filter((child) => !seen.has(child.fullPath))];
      });
      setLoadedCount((count) => count + page.entries.length);
      setTotalEntries(page.entries.length === 0 ? offset : page.total);
    } catch (error) {
      if (loadId !== loadIdRef.current) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadId === loadIdRef.current) setLoadingMore(false);
    }
  }, [loaded, loadedCount, loading, loadingMore, node.fullPath, showHidden, totalEntries]);

  const hasMoreEntries = node.isDir && loaded && !pendingLinkTarget && loadedCount < totalEntries;

  // The switch changes what every listing holds: reload an open directory now
  // and a collapsed one when it next opens.
  const listedShowHiddenRef = useRef(showHidden);
  useEffect(() => {
    if (listedShowHiddenRef.current === showHidden) return;
    listedShowHiddenRef.current = showHidden;
    if (!loaded) return;
    if (open && !pendingLinkTarget) loadChildren(true);
    else setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHidden]);

  // A hidden directory left expanded mounts open again when the switch comes
  // back on, before anything listed it.
  useEffect(() => {
    if (node.isDir && open && !loaded && !pendingLinkTarget) loadChildren();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fetch children when the tree refreshes: an open directory now, a
  // collapsed one when it next opens (a file dropped onto its row).
  useEffect(() => {
    if (refreshToken === undefined || !loaded || pendingLinkTarget) return;
    if (open) {
      // Re-read what the reader had unfolded, not the whole directory.
      void reloadChildren(Math.max(FILE_LIST_PAGE_SIZE, loadedCountRef.current));
    } else setLoaded(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  useEffect(() => {
    if (!renameOpen) return;
    const dialog = renameDialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renameOpen]);

  useEffect(() => {
    if (!deleteOpen) return;
    const dialog = deleteDialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [deleteOpen]);

  const errorMessage = async (response: Response) => {
    try {
      const data = await response.json() as { error?: string };
      return data.error || `HTTP ${response.status}`;
    } catch {
      return `HTTP ${response.status}`;
    }
  };

  const revealEntry = async () => {
    setActionError(null);
    try {
      const response = await fetch("/api/open-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, path: node.fullPath }),
      });
      if (!response.ok) throw await responseError(response, t("files.actionFailed"));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const submitRename = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = renameName.trim();
    if (busy || !name || name === node.name) {
      setRenameOpen(false);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const data = await apiJson<{ path?: string }>(`/api/files/${encodeFilePathForApi(node.fullPath)}?type=rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setRenameOpen(false);
      onTreeChanged?.();
      onEntryRenamed?.(node.fullPath, data.path ?? joinFilePath(node.fullPath.slice(0, node.fullPath.lastIndexOf("/")) || "/", name));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiJson(`/api/files/${encodeFilePathForApi(node.fullPath)}`, { method: "DELETE" });
      setDeleteOpen(false);
      onTreeChanged?.();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleClick = useCallback(() => {
    if (node.isDir) {
      const next = !open;
      onToggleExpanded(node.fullPath, next);
      if (next && !loaded && !pendingLinkTarget) loadChildren();
    } else {
      onOpenFile(node.fullPath, node.name);
    }
  }, [node.isDir, node.fullPath, node.name, loaded, open, pendingLinkTarget, loadChildren, onOpenFile, onToggleExpanded]);

  const handleAllowLink = useCallback(async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!pendingLinkTarget) return;
    // A link to `/`, `~` or a parent of the project opens far more than a
    // sibling folder, and a cloned repository can contain one.
    if (node.outsideLinkEncloses && !window.confirm(t("files.allowEnclosingLinkConfirm", { target: pendingLinkTarget }))) {
      return;
    }
    setAllowingLink(true);
    setAllowLinkError(null);
    try {
      await allowOutsideLink(node.fullPath, pendingLinkTarget);
      setAllowedLinkTarget(pendingLinkTarget);
      await loadChildren(true);
    } catch (error) {
      setAllowLinkError(error instanceof Error ? error.message : String(error));
    } finally {
      setAllowingLink(false);
    }
  }, [node.fullPath, node.outsideLinkEncloses, pendingLinkTarget, loadChildren, t]);

  const openFileMenu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const relative = getRelativeFilePath(node.fullPath, cwd);
    const items: any[] = [
      {
        id: "open",
        label: t("menu.open"),
        onSelect: () => {
          if (node.isDir) {
            const next = !open;
            onToggleExpanded(node.fullPath, next);
            if (next && !loaded && !pendingLinkTarget) loadChildren();
          } else {
            onOpenFile(node.fullPath, node.name);
          }
        },
      },
    ];
    if (onAtMention) {
      items.push({ id: "insert-path", label: t("files.insertPath"), onSelect: () => onAtMention(relative, node.isDir) });
    }
    items.push({ type: "separator", id: "file-separator-1" });
    items.push({ id: "copy-relative", label: t("menu.copyRelativePath"), onSelect: () => { void copyText(relative); } });
    items.push({ id: "copy-absolute", label: t("menu.copyAbsolutePath"), onSelect: () => { void copyText(node.fullPath); } });
    if (!node.isDir) {
      items.push({
        id: "download",
        label: t("files.download"),
        onSelect: () => {
          const anchor = document.createElement("a");
          anchor.href = `/api/files/${encodeFilePathForApi(node.fullPath)}?type=download`;
          anchor.download = node.name;
          anchor.click();
        },
      });
    }
    items.push({ type: "separator", id: "file-separator-2" });
    items.push({
      id: "rename",
      label: t("menu.rename"),
      onSelect: () => {
        setRenameName(node.name);
        setActionError(null);
        setRenameOpen(true);
      },
    });
    if (revealAvailable) {
      items.push({ id: "reveal", label: t(revealMenuLabelKey({ platform: desktopPlatform() })), onSelect: () => { void revealEntry(); } });
    }
    items.push({
      id: "delete",
      label: t("menu.delete"),
      danger: true,
      onSelect: () => {
        setActionError(null);
        setDeleteOpen(true);
      },
    });
    menu.open({
      anchor: { kind: "point", x: event.clientX, y: event.clientY },
      items,
      ariaLabel: node.name,
    });
  };

  return (
    <div>
      <div
        data-file-path={node.fullPath}
        data-context-menu="file"
        onContextMenu={openFileMenu}
        onClick={handleClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        // Every row can be dragged onto a folder (a move), and a folder can be
        // dropped onto too.
        draggable={depth > 0}
        onDragStart={depth > 0 ? (event) => {
          event.dataTransfer.setData(ENTRY_DRAG_TYPE, node.fullPath);
          event.dataTransfer.effectAllowed = "move";
        } : undefined}
        onDragOver={node.isDir ? (event) => {
          const dragged = event.dataTransfer.types.includes(ENTRY_DRAG_TYPE);
          const files = hasDraggedFiles(event.dataTransfer);
          if (!files && !dragged) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = dragged ? "move" : "copy";
          setEntryDragOver(dragged);
          onDropTargetChange?.(node.fullPath);
        } : undefined}
        onDragLeave={node.isDir ? () => setEntryDragOver(false) : undefined}
        onDrop={node.isDir ? (event) => {
          const source = draggingEntry(event.dataTransfer);
          const files = hasDraggedFiles(event.dataTransfer);
          if (!files && !source) return;
          event.preventDefault();
          event.stopPropagation();
          setEntryDragOver(false);
          onDropTargetChange?.(null);
          if (source) {
            onEntryDropped?.(source, node.fullPath);
            return;
          }
          const pending = resolveDroppedItems(event.dataTransfer);
          void pending.then((items) => {
            if (items.length > 0) onDropFiles?.(node.fullPath, items);
          }, (error) => onDropError?.(error instanceof Error ? error.message : String(error)));
        } : undefined}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8 + depth * 14,
          paddingRight: 8,
          height: "var(--file-row-height)",
          cursor: "pointer",
          background: isDropTarget
            ? "color-mix(in srgb, var(--accent) 16%, transparent)"
            : hovered
              ? "var(--bg-hover)"
              : "transparent",
          outline: isDropTarget ? "1px dashed var(--accent)" : "none",
          outlineOffset: -1,
          borderRadius: 4,
          userSelect: "none",
        }}
      >
        {node.isDir && (
          <svg
            width="10" height="10" viewBox="0 0 10 10" fill="none"
            stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
            style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
          >
            <polyline points="3 2 7 5 3 8" />
          </svg>
        )}
        {!node.isDir && <span style={{ width: 10, flexShrink: 0 }} />}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1 }}>
          {node.isDir ? <FolderIcon size={14} open={open} name={node.name} /> : <FileIcon name={node.name} size={14} />}
        </span>
        <span
          data-hidden-reason={hidden}
          style={{
            fontSize: 12,
            color: hidden ? "var(--text-muted)" : "var(--text)",
            opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
          }}
          title={hidden ? `${node.fullPath}\n${t(HIDDEN_REASON_KEYS[hidden])}` : node.fullPath}
        >
          {node.name}
        </span>
        {!hovered && pendingLinkTarget && (
          <span
            title={t("files.outsideLink", { target: pendingLinkTarget })}
            aria-label={t("files.outsideLink", { target: pendingLinkTarget })}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)" }}
          >
            <OutsideLinkIcon />
          </span>
        )}
        {highlighted && (
          <span
            title={t("files.newlyUploaded")}
            aria-label={t("files.newlyUploaded")}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6" }} />
          </span>
        )}
        {!hovered && !node.isDir && gitStatus && (
          <FileStatusIcon
            status={gitStatus.status}
            size={14}
            title={t(fileStatusMessageKey(gitStatus.status))}
          />
        )}
        {!hovered && containsGitChanges && (
          <span
            title={t("files.containsChangedFiles")}
            aria-label={t("files.containsChangedFiles")}
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#d6a84b" }} />
          </span>
        )}
        {loading && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
        {onAtMention && hovered && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onAtMention(getRelativeFilePath(node.fullPath, cwd), node.isDir);
            }}
            title={t("files.insertPath")}
            style={{
              position: "absolute",
              right: !node.isDir ? 28 : 4,
              top: "50%",
              transform: "translateY(-50%)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              padding: "0 8px",
              height: "calc(var(--file-row-height) - 4px)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--accent)",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            <MentionIcon />
            {t("files.mention")}
          </button>
        )}
        {hovered && !node.isDir && (
          <a
            href={`/api/files/${encodeFilePathForApi(node.fullPath)}?type=download`}
            download
            onClick={(e) => e.stopPropagation()}
            title={t("files.download")}
            style={{
              position: "absolute",
              right: 4,
              top: "50%",
              transform: "translateY(-50%)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              padding: "0 5px",
              height: "calc(var(--file-row-height) - 4px)",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--text-muted)",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
              textDecoration: "none",
            }}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </a>
        )}
      </div>
      {node.isDir && open && pendingLinkTarget && (
        <div
          style={{
            paddingLeft: 8 + (depth + 1) * 14,
            paddingRight: 8,
            paddingTop: 3,
            paddingBottom: 5,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 4,
            fontSize: 11,
            color: "var(--text-dim)",
          }}
        >
          <span style={{ wordBreak: "break-all" }}>{t("files.outsideLink", { target: pendingLinkTarget })}</span>
          {node.outsideLinkEncloses && (
            <span style={{ color: "var(--warning)" }}>{t("files.outsideLinkEncloses")}</span>
          )}
          <button
            type="button"
            onClick={handleAllowLink}
            disabled={allowingLink}
            title={t("files.allowOutsideLinkTitle", { target: pendingLinkTarget })}
            style={{
              height: "calc(var(--file-row-height) - 4px)",
              padding: "0 8px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--accent)",
              cursor: allowingLink ? "default" : "pointer",
              opacity: allowingLink ? 0.6 : 1,
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            {t("files.allowOutsideLink")}
          </button>
          {allowLinkError && (
            <span role="alert" style={{ color: "var(--danger)", wordBreak: "break-word" }}>{allowLinkError}</span>
          )}
        </div>
      )}
      {node.isDir && open && !pendingLinkTarget && (
        <div>
          {children.map((child) => (
            <TreeNode
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              cwd={cwd}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              expandedPaths={expandedPaths}
              onToggleExpanded={onToggleExpanded}
              refreshToken={refreshToken}
              highlightedPaths={highlightedPaths}
              gitStatusByPath={gitStatusByPath}
              changedDirectoryPaths={changedDirectoryPaths}
              showHidden={showHidden}
              parentHidden={hidden}
              dropTargetPath={dropTargetPath}
              onDropFiles={onDropFiles}
              onDropError={onDropError}
              onDropTargetChange={onDropTargetChange}
              onTreeChanged={onTreeChanged}
              onEntryDropped={onEntryDropped}
              onEntryRenamed={onEntryRenamed}
              revealAvailable={revealAvailable}
              t={t}
            />
          ))}
          {children.length === 0 && loaded && !loadError && (
            <div style={{ paddingLeft: 8 + (depth + 1) * 14, fontSize: 11, color: "var(--text-dim)", height: 22, display: "flex", alignItems: "center" }}>
              empty
            </div>
          )}
          {hasMoreEntries && (
            <div style={{ paddingLeft: 8 + (depth + 1) * 14, paddingRight: 8, paddingTop: 1, paddingBottom: 1 }}>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  void loadMore();
                }}
                disabled={loadingMore}
                aria-label={t("sidebar.showMore", { count: totalEntries - loadedCount })}
                style={{
                  height: "calc(var(--file-row-height) - 2px)",
                  padding: "0 8px",
                  border: "1px solid var(--border)",
                  borderRadius: 4,
                  background: loadingMore ? "var(--bg-hover)" : "transparent",
                  color: "var(--text-muted)",
                  fontSize: 11,
                  cursor: loadingMore ? "default" : "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {loadingMore
                  ? t("files.loading")
                  : t("sidebar.showMore", { count: totalEntries - loadedCount })}
              </button>
            </div>
          )}
          {loadError && (
            <div role="alert" style={{ paddingLeft: 8 + (depth + 1) * 14, paddingRight: 8, paddingTop: 3, paddingBottom: 3, fontSize: 11, color: "var(--danger)", wordBreak: "break-word" }}>
              {loadError}
            </div>
          )}
        </div>
      )}
      {actionError && !renameOpen && !deleteOpen && (
        <div role="alert" style={{ paddingLeft: 8 + depth * 14, paddingRight: 8, paddingTop: 3, paddingBottom: 3, fontSize: 11, color: "var(--danger)", wordBreak: "break-word" }}>
          {actionError}
        </div>
      )}
      {renameOpen && (
      <dialog
        ref={renameDialogRef}
        aria-label={t("files.renameTitle")}
        onClose={() => { if (!busy) setRenameOpen(false); }}
        style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 0, background: "var(--bg-panel)", color: "var(--text)", minWidth: 300 }}
      >
        <form onSubmit={submitRename} style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16 }}>
          <strong style={{ fontSize: 13 }}>{t("files.renameTitle")}</strong>
          <input
            ref={renameInputRef}
            value={renameName}
            onChange={(event) => setRenameName(event.target.value)}
            onKeyDown={(event) => {
              if (isImeKey(event)) {
                if (event.key === "Enter" || event.key === "Escape") event.preventDefault();
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (!busy) setRenameOpen(false);
              }
            }}
            aria-label={t("files.renameLabel")}
            style={{ height: 30, padding: "0 8px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg)", color: "var(--text)", fontSize: 13 }}
          />
          {actionError && <span role="alert" style={{ color: "var(--danger)", fontSize: 11, wordBreak: "break-word" }}>{actionError}</span>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" onClick={() => setRenameOpen(false)} disabled={busy}>{t("files.cancel")}</button>
            <button type="submit" disabled={busy || !renameName.trim()}>{t("files.renameAction")}</button>
          </div>
        </form>
      </dialog>
      )}
      {deleteOpen && (
      <dialog
        ref={deleteDialogRef}
        aria-label={t("files.deleteTitle")}
        onClose={() => { if (!busy) setDeleteOpen(false); }}
        style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 0, background: "var(--bg-panel)", color: "var(--text)", minWidth: 320 }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: 16 }}>
          <strong style={{ fontSize: 13 }}>{t("files.deleteTitle")}</strong>
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6 }}>
            {node.isDir
              ? t("files.deleteFolderConfirm", { name: node.name })
              : t("files.deleteConfirm", { name: node.name })}
          </p>
          {actionError && <span role="alert" style={{ color: "var(--danger)", fontSize: 11, wordBreak: "break-word" }}>{actionError}</span>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" onClick={() => setDeleteOpen(false)} disabled={busy}>{t("files.cancel")}</button>
            <button type="button" onClick={confirmDelete} disabled={busy} style={{ color: "var(--danger)" }}>{t("files.deleteAction")}</button>
          </div>
        </div>
      </dialog>
      )}
    </div>
  );
}

type OpenFileOptions = { sourceSessionId?: string | null; modeHint?: "diff" };

type OpenFileHandler = (filePath: string, fileName: string, options?: OpenFileOptions) => void;

function ChangeRow({
  status,
  cwd,
  onOpenFile,
  onAtMention,
  t,
  depth = 0,
  treeMode = false,
}: {
  status: GitFileStatus;
  cwd: string;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  t: Translate;
  depth?: number;
  treeMode?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const name = getFileName(status.filePath);
  const rel = getRelativeFilePath(status.filePath, cwd);
  // Split the path so the directory part ellipsizes while the file name stays fully visible
  const lastSlash = rel.lastIndexOf("/");
  const dirPart = !treeMode && lastSlash >= 0 ? rel.slice(0, lastSlash + 1) : "";
  const baseName = treeMode ? name : (lastSlash >= 0 ? rel.slice(lastSlash + 1) : rel);
  return (
    <div
      onClick={() => onOpenFile(status.filePath, name, { modeHint: "diff" })}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={status.filePath}
      style={{
        display: "flex",
        alignItems: "center",
        gap: treeMode ? 4 : 6,
        paddingLeft: treeMode ? 8 + depth * 14 : 10,
        paddingRight: 8,
        height: "var(--file-row-height)",
        cursor: "pointer",
        background: hovered ? "var(--bg-hover)" : "transparent",
        borderRadius: 4,
        userSelect: "none",
        position: "relative",
      }}
    >
      <FileStatusIcon status={status.status} size={14} title={t(fileStatusMessageKey(status.status))} />
      {treeMode && <span style={{ width: 10, flexShrink: 0 }} />}
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
        <FileIcon name={name} size={13} />
      </span>
      <span
        title={status.filePath}
        style={{
          fontSize: 12,
          color: "var(--text)",
          display: "flex",
          alignItems: "center",
          minWidth: 0,
          flex: 1,
        }}
      >
        {dirPart && (
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: "0 1 auto",
              minWidth: 0,
              color: "var(--text-dim)",
            }}
          >
            {dirPart}
          </span>
        )}
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flexShrink: treeMode ? 1 : 0,
            maxWidth: "100%",
          }}
        >
          {baseName}
        </span>
      </span>
      {onAtMention && hovered && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onAtMention(rel, false);
          }}
          title={t("files.insertPath")}
          style={{
            position: "absolute",
            right: 4,
            top: "50%",
            transform: "translateY(-50%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            padding: "0 8px",
            height: "calc(var(--file-row-height) - 4px)",
            background: "var(--bg-panel)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            color: "var(--accent)",
            cursor: "pointer",
            fontSize: 11,
            fontWeight: 600,
            whiteSpace: "nowrap",
          }}
        >
          <MentionIcon />
          {t("files.mention")}
        </button>
      )}
    </div>
  );
}

function ChangesFolderRow({
  node,
  depth,
  open,
  onToggle,
}: {
  node: SearchTreeNode;
  depth: number;
  open: boolean;
  onToggle: (path: string, open: boolean) => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      onClick={() => onToggle(node.path, !open)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={node.path}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8 + depth * 14,
        paddingRight: 8,
        height: "var(--file-row-height)",
        cursor: "pointer",
        background: hovered ? "var(--bg-hover)" : "transparent",
        borderRadius: 4,
        userSelect: "none",
      }}
    >
      <svg
        width="10" height="10" viewBox="0 0 10 10" fill="none"
        stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
        aria-hidden="true"
      >
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
        <FolderIcon size={14} open={open} name={node.name} />
      </span>
      <span
        style={{
          fontSize: 12,
          color: "var(--text)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
        }}
      >
        {node.name}
      </span>
    </div>
  );
}

function ChangesTreeRows({
  nodes,
  depth,
  cwd,
  statusByPath,
  collapsedPaths,
  onToggleExpanded,
  onOpenFile,
  onAtMention,
  t,
}: {
  nodes: SearchTreeNode[];
  depth: number;
  cwd: string;
  statusByPath: Map<string, GitFileStatus>;
  collapsedPaths: Set<string>;
  onToggleExpanded: (path: string, open: boolean) => void;
  onOpenFile: OpenFileHandler;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  t: Translate;
}) {
  return (
    <>
      {nodes.map((node) => {
        if (node.isDir) {
          const open = !collapsedPaths.has(node.path);
          return (
            <div key={`dir:${node.path}`}>
              <ChangesFolderRow
                node={node}
                depth={depth}
                open={open}
                onToggle={onToggleExpanded}
              />
              {open && (
                <ChangesTreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  cwd={cwd}
                  statusByPath={statusByPath}
                  collapsedPaths={collapsedPaths}
                  onToggleExpanded={onToggleExpanded}
                  onOpenFile={onOpenFile}
                  onAtMention={onAtMention}
                  t={t}
                />
              )}
            </div>
          );
        }
        const status = statusByPath.get(node.path);
        if (!status) return null;
        return (
          <ChangeRow
            key={status.filePath}
            status={status}
            cwd={cwd}
            onOpenFile={onOpenFile}
            onAtMention={onAtMention}
            t={t}
            depth={depth}
            treeMode
          />
        );
      })}
    </>
  );
}

function ChangesViewToggleIcon({ mode }: { mode: ChangesViewMode }) {
  if (mode === "tree") {
    // List icon: switching back to the flat list
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" />
        <path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" />
      </svg>
    );
  }
  // Tree icon: switching to the folder tree
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3v12" /><path d="M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M9 12h6" /><path d="M12 12v3" />
    </svg>
  );
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  onOpenFile,
  refreshKey,
  onAtMention,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen = false,
  onFileSearchOpenChange,
  showHidden = false,
  onPathMoved,
}, ref) {
  const { t } = useI18n();
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [rootLoadedCount, setRootLoadedCount] = useState(0);
  const [rootTotal, setRootTotal] = useState(0);
  const [rootLoadingMore, setRootLoadingMore] = useState(false);
  const rootLoadIdRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [gitFiles, setGitFiles] = useState<GitFileStatus[]>([]);
  const [gitLineStats, setGitLineStats] = useState({ additions: 0, deletions: 0 });
  const [changesViewMode, setChangesViewMode] = useState<ChangesViewMode>("list");
  // Folders stay open unless collapsed here, so a refresh or a newly changed folder never folds them.
  const [collapsedChangeDirs, setCollapsedChangeDirs] = useState<Set<string>>(() => new Set());
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummary | null>(null);
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPaths, setSearchPaths] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState<Set<string>>(new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  // Undo for a move or a rename: the same toast the sidebar uses.
  const [toast, setToast] = useState<SidebarToastData | null>(null);
  const toastIdRef = useRef(0);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  // A remote browser may not ask the server to open its file manager.
  const [revealAvailable, setRevealAvailable] = useState(true);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const fileDragDepthRef = useRef(0);
  const prevCwdRef = useRef<string | null>(null);
  const expandedPathsRef = useRef(expandedPaths);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}`;
  const uploadBusy = uploadPhase !== "idle";
  const hasSearchQuery = searchQuery.trim().length > 0;

  // Ask when the explorer mounts: the server answers `supported: false` when
  // this browser is not on the machine it serves (opening a file manager there
  // is pointless).
  useEffect(() => {
    let alive = true;
    void loadFileManagerSupport().then((info) => {
      if (alive) setRevealAvailable(revealApplies(info));
    });
    return () => {
      alive = false;
    };
  }, []);

  // Reuse the cached, bounded file index used by mentions.
  useEffect(() => {
    if (!fileSearchOpen) return;
    const query = searchQuery.trim();
    if (!query) {
      setSearchPaths([]);
      setSearchLoading(false);
      setSearchError(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() as Promise<{ matches?: FileIndexEntry[] }> : Promise.reject(new Error("Search failed")))
        .then((data) => setSearchPaths((data.matches ?? []).filter((entry) => !entry.isDir).map((entry) => entry.path)))
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchPaths([]);
            setSearchError(true);
          }
        })
        .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cwd, fileSearchOpen, searchQuery]);

  // Focus the search input whenever the search panel opens.
  useEffect(() => {
    if (fileSearchOpen) searchInputRef.current?.focus();
  }, [fileSearchOpen]);

  // Results render as a tree; keep every directory that contains a match
  // expanded, while preserving the user's manual collapses as they type.
  useEffect(() => {
    if (searchPaths.length === 0) return;
    const dirs = new Set<string>();
    for (const relative of searchPaths) {
      const parts = relative.split("/");
      let path = "";
      for (let i = 0; i < parts.length - 1; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        dirs.add(joinFilePath(cwd, path));
      }
    }
    setSearchExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const dir of dirs) {
        if (!next.has(dir)) { next.add(dir); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [cwd, searchPaths]);

  const searchRoots = useMemo(() => {
    const toFileNode = (node: SearchTreeNode): FileNode => ({
      name: node.name,
      fullPath: joinFilePath(cwd, node.path),
      isDir: node.isDir,
      size: 0,
      children: node.children.map(toFileNode),
      loaded: true,
    });
    return buildSearchTree(searchPaths).map(toFileNode);
  }, [cwd, searchPaths]);

  const gitStatusByPath = useMemo(() => new Map(
    gitFiles.map((status) => [normalizeFilePathSlashes(status.filePath), status]),
  ), [gitFiles]);

  const changedDirectoryPaths = useMemo(() => {
    const directories = new Set<string>();
    const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
    for (const status of gitFiles) {
      let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
      while (directory === normalizedCwd || directory.startsWith(`${normalizedCwd}/`)) {
        directories.add(directory);
        if (directory === normalizedCwd) break;
        const parent = getFileDirectory(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return directories;
  }, [cwd, gitFiles]);

  const changesByRelativePath = useMemo(() => new Map(gitFiles.map((status) => [
    normalizeFilePathSlashes(getRelativeFilePath(status.filePath, cwd)).replace(/^\/+/, ""),
    status,
  ])), [cwd, gitFiles]);
  const changesTree = useMemo(() => buildSearchTree([...changesByRelativePath.keys()]), [changesByRelativePath]);

  const handleToggleExpanded = useCallback((fullPath: string, open: boolean) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      return next;
    });
  }, []);

  const applyUploadResult = useCallback((data: UploadResponse, directory: string) => {
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    const errors = data.errors ?? [];
    setUploadSummary({ directory, uploaded, skipped, errors });

    if (uploaded.length > 0) {
      setHighlightedPaths(new Set(uploaded.map((name) => joinFilePath(directory, name))));
      setTreeRefreshKey((key) => key + 1);
    }
  }, []);

  const performUpload = useCallback(async (
    uploads: UploadItem[],
    strategy: UploadConflictStrategy,
    directory: string,
  ) => {
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("uploading");

    try {
      const { status, data } = await uploadFiles(directory, uploads, strategy, setUploadProgress);
      if (status === 409 && data.conflicts?.length) {
        setPendingConflict({
          directory,
          items: uploads,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }
      if (status < 200 || status >= 300) {
        throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      }
      setUploadProgress(100);
      applyUploadResult(data, directory);
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [applyUploadResult]);

  const prepareUpload = useCallback(async (uploads: UploadItem[], directory: string) => {
    if (uploads.length === 0 || uploadBusy) return;
    setUploadSummary(null);
    setHighlightedPaths(new Set());
    setPendingConflict(null);
    setUploadError(null);
    setUploadProgress(0);
    setUploadPhase("checking");

    // The limit is checked here, before anything is sent.
    if (uploadTotalBytes(uploads) > MAX_UPLOAD_TOTAL_BYTES) {
      setUploadError(t("chat.dropTooLarge"));
      setUploadPhase("idle");
      return;
    }

    try {
      const { status, data } = await inspectUpload(directory, uploads.map((item) => item.path));
      if (status !== 200) throw new Error(data.error ?? `Upload check failed (HTTP ${status})`);

      if (data.conflicts?.length) {
        setPendingConflict({
          directory,
          items: uploads,
          conflicts: data.conflicts,
          nonReplaceable: data.nonReplaceable ?? [],
        });
        return;
      }

      await performUpload(uploads, "error", directory);
    } catch (uploadFailure) {
      setUploadError(uploadFailure instanceof Error ? uploadFailure.message : String(uploadFailure));
    } finally {
      setUploadPhase("idle");
    }
  }, [performUpload, t, uploadBusy]);

  const handleUploadInput = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const files = Array.from(input.files ?? []);
    // A folder picked from the Upload menu arrives with `webkitdirectory`,
    // keeping each file's path below it.
    const items = input.webkitdirectory ? pickedFolderItems(files) : fileUploadItems(files);
    input.value = "";
    void prepareUpload(items, cwd);
  }, [cwd, prepareUpload]);

  const submitNewFolder = useCallback(async (event: React.FormEvent, parent: string = cwd) => {
    event.preventDefault();
    const name = newFolderName.trim();
    if (!name) {
      setNewFolderOpen(false);
      return;
    }
    setNewFolderError(null);
    try {
      await apiJson(`/api/files/${encodeFilePathForApi(parent)}?type=mkdir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setNewFolderOpen(false);
      setNewFolderName("");
      setTreeRefreshKey((key) => key + 1);
    } catch (error) {
      setNewFolderError(error instanceof Error ? error.message : String(error));
    }
  }, [newFolderName]);

  useImperativeHandle(ref, () => ({
    openUploadPicker() {
      if (!uploadBusy) uploadInputRef.current?.click();
    },
    openFolderPicker() {
      if (!uploadBusy) folderInputRef.current?.click();
    },
    newFolder() {
      setNewFolderName("");
      setNewFolderError(null);
      setNewFolderOpen(true);
    },
    revealPath(fullPath: string) {
      const target = normalizeFilePathSlashes(fullPath);
      const relative = getRelativeFilePath(target, cwd);
      if (relative === target) return;
      const parts = relative.split("/").filter(Boolean);
      const parents = parts.slice(0, -1).map((_, index) => (
        joinFilePath(cwd, parts.slice(0, index + 1).join("/"))
      ));
      if (parents.length > 0) {
        setExpandedPaths((current) => new Set([...current, ...parents]));
      }
      setHighlightedPaths(new Set([target]));
      // Children load after the expanded set renders; wait for two frames and
      // then scroll the highlighted row into view.
      window.setTimeout(() => {
        const row = Array.from(document.querySelectorAll<HTMLElement>("[data-file-path]"))
          .find((element) => normalizeFilePathSlashes(element.dataset.filePath ?? "") === target);
        row?.scrollIntoView({ block: "center" });
      }, 300);
    },
  }), [cwd, uploadBusy]);

  const resetFileDrag = useCallback(() => {
    fileDragDepthRef.current = 0;
    setFileDragActive(false);
    setDropTargetPath(null);
  }, []);

  const handleExplorerDragEnter = useCallback((event: React.DragEvent) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setFileDragActive(true);
  }, []);

  const handleExplorerDragOver = useCallback((event: React.DragEvent) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    // Directory rows stop dragover propagation, so this handler only runs
    // while hovering the panel background: those uploads target the cwd.
    setDropTargetPath((prev) => (prev === null ? prev : null));
  }, []);

  const handleExplorerDragLeave = useCallback(() => {
    if (fileDragDepthRef.current <= 0) return;
    fileDragDepthRef.current -= 1;
    if (fileDragDepthRef.current === 0) {
      fileDragDepthRef.current = 0;
      setFileDragActive(false);
      setDropTargetPath(null);
    }
  }, []);

  const handleDropFiles = useCallback((directory: string, items: DroppedItem[]) => {
    resetFileDrag();
    // A dropped folder keeps its subfolders: its files arrive at
    // `folder/…/name`, dot entries left out as everywhere else.
    void collectDroppedItems(items).then((collected) => {
      for (const failure of collected.failed) {
        setUploadError(`${failure.name}: ${failure.error}`);
      }
      for (const name of collected.empty) {
        setUploadError((error) => error ?? t("chat.dropEmptyFolder", { name }));
      }
      if (collected.items.length === 0) return;
      void prepareUpload(collected.items, directory);
    });
  }, [prepareUpload, resetFileDrag, t]);

  const handleExplorerDrop = useCallback((event: React.DragEvent) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    const directory = dropTargetPath ?? cwd;
    const pending = resolveDroppedItems(event.dataTransfer);
    void pending.then((items) => {
      if (items.length > 0) handleDropFiles(directory, items);
    }, (error) => setUploadError(error instanceof Error ? error.message : String(error)));
  }, [cwd, dropTargetPath, handleDropFiles]);

  const handleDropError = useCallback((message: string) => {
    setUploadError(message);
  }, []);

  const handleDropTargetChange = useCallback((path: string | null) => {
    setDropTargetPath((prev) => (prev === path ? prev : path));
  }, []);

  /** An entry moved or renamed: open views follow it, and Undo reverses it. */
  const reportEntryChange = useCallback((from: string, to: string, message: string, undo: () => void) => {
    onPathMoved?.(from, to);
    setToast({
      id: ++toastIdRef.current,
      message,
      actions: [{ id: "undo", label: t("sidebar.undo"), onClick: undo }],
    });
    setTreeRefreshKey((key) => key + 1);
  }, [onPathMoved, t]);

  /** Move `source` into `directory`, then offer Undo: the reverse move. */
  const moveEntry = useCallback(async (source: string, directory: string) => {
    if (source === directory || !directory.startsWith(cwd)) return;
    // A folder cannot move into its own subtree.
    if (directory === source || directory.startsWith(`${source}/`)) {
      setMoveError(t("files.moveIntoSelf"));
      return;
    }
    setMoveError(null);
    try {
      const data = await apiJson<{ path?: string }>(`/api/files/${encodeFilePathForApi(source)}?type=move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destination: directory }),
      });
      const moved = data.path ?? joinFilePath(directory, getFileName(source));
      const previousParent = source.slice(0, source.lastIndexOf("/")) || "/";
      const folder = getRelativeFilePath(directory, cwd) || ".";
      reportEntryChange(
        source,
        moved,
        t("files.moved", { name: getFileName(source), folder }),
        () => { void moveEntry(moved, previousParent); },
      );
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : String(error));
    }
  }, [cwd, reportEntryChange, t]);

  const handleEntryRenamed = useCallback((from: string, to: string) => {
    const parent = from.slice(0, from.lastIndexOf("/")) || "/";
    reportEntryChange(
      from,
      to,
      t("files.renamedTo", { name: getFileName(to) }),
      () => { void moveEntry(to, parent); },
    );
  }, [moveEntry, reportEntryChange, t]);

  useEffect(() => {
    onUploadBusyChange?.(uploadBusy);
  }, [onUploadBusyChange, uploadBusy]);

  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  // Declared before the cwd effect, so that one saves the set the user last saw.
  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  // An explorer that unmounts (its cwd gone, then back) saves its folder's set too, so it comes back open.
  useEffect(() => () => {
    if (prevCwdRef.current !== null) expandedPathsByCwd.save(prevCwdRef.current, expandedPathsRef.current);
  }, []);

  useEffect(() => {
    const previousCwd = prevCwdRef.current;
    const cwdChanged = previousCwd !== cwd;
    prevCwdRef.current = cwd;

    // Swap the open directories only when cwd changes, not on refreshKey bumps.
    // The roots unmount while the new cwd loads, so each restored directory
    // mounts open and lists itself; one that is gone is never listed to look.
    if (cwdChanged) {
      if (previousCwd !== null) expandedPathsByCwd.save(previousCwd, expandedPathsRef.current);
      const restored = expandedPathsByCwd.restore(cwd);
      expandedPathsRef.current = restored;
      setExpandedPaths(restored);
      setHighlightedPaths(new Set());
      setUploadSummary(null);
      setPendingConflict(null);
      setUploadError(null);
    }

    setLoading(cwdChanged);
    setError(null);
    setRootLoadingMore(false);
    const loadId = ++rootLoadIdRef.current;
    let cancelled = false;
    fetchEntries(cwd, showHidden, 0, FILE_LIST_PAGE_SIZE)
      .then((page) => {
        if (cancelled || loadId !== rootLoadIdRef.current) return;
        setRoots(page.entries);
        setRootLoadedCount(page.entries.length);
        setRootTotal(page.total);
      })
      .catch((e) => { if (!cancelled && loadId === rootLoadIdRef.current) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled && loadId === rootLoadIdRef.current) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey, showHidden]);

  const loadMoreRoots = useCallback(async () => {
    if (loading || rootLoadingMore || rootLoadedCount >= rootTotal) return;
    const loadId = rootLoadIdRef.current;
    const offset = rootLoadedCount;
    setRootLoadingMore(true);
    try {
      const page = await fetchEntries(cwd, showHidden, offset, FILE_LIST_PAGE_SIZE);
      if (loadId !== rootLoadIdRef.current) return;
      setRoots((previous) => {
        const seen = new Set(previous.map((child) => child.fullPath));
        return [...previous, ...page.entries.filter((child) => !seen.has(child.fullPath))];
      });
      setRootLoadedCount((count) => count + page.entries.length);
      setRootTotal(page.entries.length === 0 ? offset : page.total);
    } catch (e) {
      if (loadId === rootLoadIdRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (loadId === rootLoadIdRef.current) setRootLoadingMore(false);
    }
  }, [cwd, loading, rootLoadingMore, rootLoadedCount, rootTotal, showHidden]);

  // Files changed outside pi-web (an editor, a terminal) show up once the
  // window is back in front (#1144).
  useEffect(() => {
    const refresh = () => setTreeRefreshKey((key) => key + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchGitStatus(cwd)
      .then((status) => {
        if (!cancelled) {
          setGitFiles(status.isGitRepository ? status.files : []);
          setGitLineStats(status.isGitRepository
            ? { additions: status.additions, deletions: status.deletions }
            : { additions: 0, deletions: 0 });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGitFiles([]);
          setGitLineStats({ additions: 0, deletions: 0 });
        }
      });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey]);

  useEffect(() => {
    onChangesCountChange?.(gitFiles.length);
  }, [gitFiles, onChangesCountChange]);

  useEffect(() => {
    setChangesViewMode(loadChangesViewMode());
  }, []);

  const handleToggleChangesExpanded = useCallback((path: string, open: boolean) => {
    setCollapsedChangeDirs((prev) => {
      const next = new Set(prev);
      if (open) next.delete(path); else next.add(path);
      return next;
    });
  }, []);

  const handleChangesViewModeToggle = useCallback(() => {
    setChangesViewMode((prev) => {
      const next: ChangesViewMode = prev === "list" ? "tree" : "list";
      saveChangesViewMode(next);
      return next;
    });
  }, []);

  const showUploadFeedback = uploadBusy || pendingConflict !== null || uploadError !== null || uploadSummary !== null;

  const addUploadedFilesToChat = useCallback(() => {
    if (!uploadSummary || uploadSummary.uploaded.length === 0) return;
    onAtMentions?.(
      uploadSummary.uploaded.map((name) => getRelativeFilePath(joinFilePath(uploadSummary.directory, name), cwd)),
    );
  }, [cwd, onAtMentions, uploadSummary]);

  return (
    <div
      style={{ minHeight: "100%" }}
      onDragEnter={handleExplorerDragEnter}
      onDragOver={handleExplorerDragOver}
      onDragLeave={handleExplorerDragLeave}
      onDrop={handleExplorerDrop}
    >
      <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadInput} />
      {/* `webkitdirectory` picks a whole folder; every file arrives at
          `folder/…/name` in `webkitRelativePath`, so its subfolders are kept. */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        onChange={handleUploadInput}
        {...{ webkitdirectory: "" }}
      />
      {showUploadFeedback && (
        <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
        {uploadBusy && (
          <div role="status" aria-live="polite" aria-label={uploadPhase === "checking" ? t("files.checking") : t("files.uploading", { progress: uploadProgress })}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
              {uploadPhase === "checking" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" style={{ animation: "spin 0.8s linear infinite" }} aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-5.7-8.4" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4" />
                  <path d="m7 9 5-5 5 5" />
                  <path d="M5 20h14" />
                </svg>
              )}
              {uploadPhase === "uploading" && <span style={{ fontSize: 10 }}>{uploadProgress}%</span>}
            </div>
            {uploadPhase === "uploading" && (
              <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
                <div style={{ width: `${uploadProgress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
              </div>
            )}
          </div>
        )}

        {pendingConflict && (
          <div role="alert" style={{ padding: 7, border: "1px solid color-mix(in srgb, var(--warning) 55%, var(--border))", borderRadius: 4, background: "color-mix(in srgb, var(--warning) 9%, var(--bg-panel))" }}>
            <div style={{ fontSize: 11, color: "var(--text)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
              {pendingConflict.conflicts.length === 1
                ? t("files.conflictSummaryOne", { files: pendingConflict.conflicts.join(", ") })
                : t("files.conflictSummary", { count: pendingConflict.conflicts.length, files: pendingConflict.conflicts.join(", ") })}
            </div>
            {pendingConflict.nonReplaceable.length > 0 && (
              <div style={{ marginTop: 3, fontSize: 10, color: "var(--warning)", lineHeight: 1.35, overflowWrap: "anywhere" }}>
                {t("files.cannotReplace", { files: pendingConflict.nonReplaceable.join(", ") })}
              </div>
            )}
            <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
              <button type="button" onClick={() => void performUpload(pendingConflict.items, "overwrite", pendingConflict.directory)} style={{ height: 22, padding: "0 7px", border: "1px solid var(--danger)", borderRadius: 4, background: "transparent", color: "var(--danger)", cursor: "pointer", fontSize: 10 }}>
                {t("files.replace")}
              </button>
              <button type="button" onClick={() => void performUpload(pendingConflict.items, "skip", pendingConflict.directory)} style={{ height: 22, padding: "0 7px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--text)", cursor: "pointer", fontSize: 10 }}>
                {t("files.skipExisting")}
              </button>
              <button type="button" onClick={() => setPendingConflict(null)} style={{ height: 22, padding: "0 7px", border: "none", borderRadius: 4, background: "transparent", color: "var(--text-muted)", cursor: "pointer", fontSize: 10 }}>
                {t("files.cancel")}
              </button>
            </div>
          </div>
        )}

        {uploadError && (
          <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 11, lineHeight: 1.35, color: "var(--danger)" }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{uploadError}</span>
            <DismissButton onClick={() => setUploadError(null)} title={t("files.dismissError")} />
          </div>
        )}

        {uploadSummary && (
          <div aria-live="polite">
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 22, fontSize: 11 }}>
              <div style={{ minWidth: 0, flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
                {uploadSummary.uploaded.length > 0 && (
                  <span title={t("files.uploadedCount", { count: uploadSummary.uploaded.length })} aria-label={t("files.uploadedCount", { count: uploadSummary.uploaded.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--success)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12 4 4L19 6" />
                    </svg>
                    <span>{uploadSummary.uploaded.length}</span>
                  </span>
                )}
                {uploadSummary.skipped.length > 0 && (
                  <span title={t("files.skippedCount", { count: uploadSummary.skipped.length })} aria-label={t("files.skippedCount", { count: uploadSummary.skipped.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--text-dim)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8 12h8" />
                    </svg>
                    <span>{uploadSummary.skipped.length}</span>
                  </span>
                )}
                {uploadSummary.errors.length > 0 && (
                  <span title={t("files.failedCount", { count: uploadSummary.errors.length })} aria-label={t("files.failedCount", { count: uploadSummary.errors.length })} style={{ display: "flex", alignItems: "center", gap: 3, color: "var(--danger)" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3 2.5 20h19L12 3Z" />
                      <path d="M12 9v4" />
                      <path d="M12 17h.01" />
                    </svg>
                    <span>{uploadSummary.errors.length}</span>
                  </span>
                )}
              </div>
              {uploadSummary.uploaded.length > 0 && onAtMentions && (
                <button
                  type="button"
                  onClick={addUploadedFilesToChat}
                  title={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  aria-label={uploadSummary.uploaded.length === 1 ? t("files.addUploadedFile") : t("files.addAllUploadedFiles")}
                  style={{ height: 22, padding: "0 7px", display: "flex", alignItems: "center", justifyContent: "center", gap: 4, flexShrink: 0, border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg-panel)", color: "var(--accent)", cursor: "pointer", fontSize: 11, fontWeight: 600, whiteSpace: "nowrap" }}
                >
                  <MentionIcon />
                  {t("files.mention")}
                </button>
              )}
              <DismissButton onClick={() => setUploadSummary(null)} title={t("files.dismissUploadResults")} />
            </div>
            {uploadSummary.errors.map((item) => (
              <div key={item.name} title={item.error} style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 3, minWidth: 0, fontSize: 10, color: "var(--danger)" }}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v5" />
                  <path d="M12 17h.01" />
                </svg>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.name}</span>
              </div>
            ))}
          </div>
        )}
        </div>
      )}

      {fileSearchOpen && (
      <div style={{ padding: "2px 8px 6px" }}>
        <div style={{ position: "relative" }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
          </svg>
          <input
            ref={searchInputRef}
            id="file-search-input"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Handled here: the debug panel and other document listeners leave this Escape alone.
              event.preventDefault();
              onFileSearchOpenChange?.(false);
            }}
            placeholder={t("sidebar.searchFilesPlaceholder")}
            aria-label={t("sidebar.searchFiles")}
            style={{ width: "100%", boxSizing: "border-box", padding: "6px 24px", border: "1px solid var(--border)", borderRadius: 8, outline: "none", background: "var(--bg)", color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: 11 }}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              title={t("sidebar.clearSearch")}
              aria-label={t("sidebar.clearSearch")}
              style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" /><path d="m6 6 12 12" />
              </svg>
            </button>
          )}
        </div>
        {hasSearchQuery && (
          <div style={{ paddingTop: 3 }}>
            {searchLoading && <div role="status" style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.searchingFiles")}</div>}
            {!searchLoading && searchError && <div role="alert" style={{ padding: "6px 2px", fontSize: 10, color: "var(--danger)" }}>{t("i18n.networkError")}</div>}
            {!searchLoading && !searchError && searchPaths.length === 0 && <div style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.noMatchingFiles")}</div>}
            {!searchLoading && !searchError && searchPaths.length > 0 && (
              <div>
                {searchRoots.map((node) => (
                  <TreeNode
                    key={`${searchQuery}:${node.fullPath}`}
                    node={node}
                    depth={0}
                    cwd={cwd}
                    onOpenFile={onOpenFile}
                    onAtMention={onAtMention}
                    expandedPaths={searchExpanded}
                    onToggleExpanded={(fullPath, open) => {
                      setSearchExpanded((prev) => {
                        const next = new Set(prev);
                        if (open) next.add(fullPath); else next.delete(fullPath);
                        return next;
                      });
                    }}
                    highlightedPaths={highlightedPaths}
                    gitStatusByPath={gitStatusByPath}
                    changedDirectoryPaths={changedDirectoryPaths}
                    dropTargetPath={dropTargetPath}
                    onDropFiles={handleDropFiles}
                    onDropError={handleDropError}
                    onDropTargetChange={handleDropTargetChange}
                    onTreeChanged={() => setTreeRefreshKey((key) => key + 1)}
                    onEntryDropped={(source, directory) => { void moveEntry(source, directory); }}
                    onEntryRenamed={handleEntryRenamed}
                    revealAvailable={revealAvailable}
                    t={t}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      )}

      {!changesCollapsed && gitFiles.length > 0 && (
        <div style={{ padding: "0 4px 2px" }}>
          <div
            aria-label={t("files.changeStats", {
              count: gitFiles.length,
              additions: gitLineStats.additions,
              deletions: gitLineStats.deletions,
            })}
            style={{ display: "flex", alignItems: "center", gap: 6, height: 24, padding: "0 6px 0 10px", fontSize: 12 }}
          >
            <span style={{ color: "var(--text-dim)" }}>
              {t("files.changedCount", { count: gitFiles.length })}
            </span>
            <span style={{ color: "var(--file-status-added)", fontFamily: "var(--font-mono)" }}>+{gitLineStats.additions}</span>
            <span style={{ color: "var(--file-status-deleted)", fontFamily: "var(--font-mono)" }}>-{gitLineStats.deletions}</span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              onClick={handleChangesViewModeToggle}
              title={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
              aria-label={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
              aria-pressed={changesViewMode === "tree"}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 22,
                height: 22,
                padding: 0,
                border: "none",
                borderRadius: 4,
                background: "transparent",
                color: "var(--text-dim)",
                cursor: "pointer",
                flexShrink: 0,
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <ChangesViewToggleIcon mode={changesViewMode} />
            </button>
          </div>
          {changesViewMode === "tree" ? (
            <ChangesTreeRows
              nodes={changesTree}
              depth={0}
              cwd={cwd}
              statusByPath={changesByRelativePath}
              collapsedPaths={collapsedChangeDirs}
              onToggleExpanded={handleToggleChangesExpanded}
              onOpenFile={onOpenFile}
              onAtMention={onAtMention}
              t={t}
            />
          ) : (
            gitFiles.map((status) => (
              <ChangeRow
                key={status.filePath}
                status={status}
                cwd={cwd}
                onOpenFile={onOpenFile}
                onAtMention={onAtMention}
                t={t}
              />
            ))
          )}
        </div>
      )}

      {(changesCollapsed || gitFiles.length === 0) && (!fileSearchOpen || !hasSearchQuery) && (
        <div style={{ padding: "2px 4px" }}>
          {loading ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>{t("files.loading")}</div>
          ) : error ? (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--danger)" }}>{error}</div>
          ) : (
            <>
              {roots.map((node) => (
                <TreeNode
                  key={node.fullPath}
                  node={node}
                  depth={0}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  onAtMention={onAtMention}
                  expandedPaths={expandedPaths}
                  onToggleExpanded={handleToggleExpanded}
                  refreshToken={refreshToken}
                  highlightedPaths={highlightedPaths}
                  gitStatusByPath={gitStatusByPath}
                  changedDirectoryPaths={changedDirectoryPaths}
                  showHidden={showHidden}
                  dropTargetPath={dropTargetPath}
                  onDropFiles={handleDropFiles}
                  onDropError={handleDropError}
                  onDropTargetChange={handleDropTargetChange}
                  onTreeChanged={() => setTreeRefreshKey((key) => key + 1)}
                  onEntryDropped={(source, directory) => { void moveEntry(source, directory); }}
                  onEntryRenamed={handleEntryRenamed}
                  revealAvailable={revealAvailable}
                  t={t}
                />
              ))}
              {rootLoadedCount < rootTotal && (
                <div style={{ padding: "2px 8px" }}>
                  <button
                    type="button"
                    onClick={() => void loadMoreRoots()}
                    disabled={rootLoadingMore}
                    aria-label={t("sidebar.showMore", { count: rootTotal - rootLoadedCount })}
                    style={{
                      height: "calc(var(--file-row-height) - 2px)",
                      padding: "0 8px",
                      border: "1px solid var(--border)",
                      borderRadius: 4,
                      background: rootLoadingMore ? "var(--bg-hover)" : "transparent",
                      color: "var(--text-muted)",
                      fontSize: 11,
                      cursor: rootLoadingMore ? "default" : "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {rootLoadingMore
                      ? t("files.loading")
                      : t("sidebar.showMore", { count: rootTotal - rootLoadedCount })}
                  </button>
                </div>
              )}
            </>
          )}
          {!loading && !error && roots.length === 0 && (
            <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--text-dim)" }}>
              {t("files.noFiles")}
            </div>
          )}
        </div>
      )}
      {moveError && (
        <div
          role="alert"
          style={{
            position: "sticky",
            bottom: 0,
            zIndex: 1,
            padding: "6px 8px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-panel)",
            fontSize: 11,
            color: "var(--danger)",
            wordBreak: "break-word",
          }}
          onClick={() => setMoveError(null)}
        >
          {moveError}
        </div>
      )}
      {/* Undo for the last move or rename, where the sidebar's own toast sits. */}
      <div className="sidebar-toast-region">
        <SidebarToast toast={toast} onDismiss={() => setToast(null)} dismissLabel={t("i18n.close")} />
      </div>
      {newFolderOpen && (
        <dialog
          open
          className="files-dialog"
          style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" }}
          onCancel={() => setNewFolderOpen(false)}
        >
          <form
            onSubmit={(event) => { void submitNewFolder(event); }}
            style={{ width: 320, maxWidth: "calc(100vw - 32px)", display: "flex", flexDirection: "column", gap: 10, padding: 16, borderRadius: 10, border: "1px solid var(--border)", background: "var(--bg)" }}
          >
            <span style={{ fontSize: 13, fontWeight: 600 }}>{t("files.newFolderTitle")}</span>
            <input
              autoFocus
              value={newFolderName}
              onChange={(event) => setNewFolderName(event.target.value)}
              onKeyDown={(event) => {
                if (isImeKey(event) && (event.key === "Enter" || event.key === "Escape")) event.preventDefault();
              }}
              placeholder={t("files.newFolderPlaceholder")}
              aria-label={t("files.newFolderTitle")}
              style={{ height: 30, padding: "0 8px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-panel)", color: "var(--text)", fontSize: 13 }}
            />
            {newFolderError && <span role="alert" style={{ fontSize: 11, color: "var(--danger)" }}>{newFolderError}</span>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
              <button type="button" onClick={() => setNewFolderOpen(false)} style={{ height: 28, padding: "0 10px", borderRadius: 6, border: "1px solid var(--border)", background: "transparent", color: "var(--text-muted)", fontSize: 12 }}>
                {t("i18n.cancel")}
              </button>
              <button type="submit" style={{ height: 28, padding: "0 10px", borderRadius: 6, border: "1px solid var(--accent)", background: "var(--accent)", color: "#fff", fontSize: 12 }}>
                {t("files.newFolderCreate")}
              </button>
            </div>
          </form>
        </dialog>
      )}
      {/* Last, pinned to the bottom: at the top it pushed every row down as
          a drag came in, so the row under the pointer changed. Drags pass
          through it to the row it covers. */}
      {fileDragActive && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "sticky",
            bottom: 0,
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 8px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-panel)",
            fontSize: 11,
            color: "var(--accent)",
            userSelect: "none",
            pointerEvents: "none",
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d="M12 16V4" />
            <path d="m7 9 5-5 5 5" />
            <path d="M5 20h14" />
          </svg>
          {t("files.dropToUpload", {
            directory: dropTargetPath
              ? (getRelativeFilePath(dropTargetPath, cwd) || dropTargetPath)
              : (getFileName(cwd) || cwd),
          })}
        </div>
      )}
    </div>
  );
});
