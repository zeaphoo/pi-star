import type { FileLineRange } from "@/lib/file-links";
import { normalizeFilePathSlashes } from "../lib/file-paths";
import type { FileViewerState } from "@/lib/file-viewer-state";
import type { CheckpointDiffSource } from "@/lib/git-types";
import type { Tab } from "./TabBar";

const AGENT_TAB_PREFIX = "agent:";

/**
 * How many file viewers stay mounted while their tab is not the one on screen.
 * One per recent tab is enough to make going back instant, and leaving the
 * rest unmounted keeps a project of large files cheap.
 */
export const MAX_KEPT_FILE_TABS = 3;

/**
 * A file tab's id: one spelling per file, whatever separator the caller had.
 * A changed-files row opens the server's `C:\p\a.ts` while the tree writes
 * `C:/p/a.ts`; without this the same file would get two tabs, and neither would
 * follow a move in the tree (which writes the tree's spelling).
 */
export function fileTabId(filePath: string): string {
  return `file:${normalizeFilePathSlashes(filePath)}`;
}

/**
 * A stored tab that used to show a sub-agent's transcript (before the
 * transcript moved to its own dialog). Only read to prune old parked panes;
 * nothing creates these tabs any more.
 */
export function agentTabSessionId(tabId: string): string | null {
  return tabId.startsWith(AGENT_TAB_PREFIX) ? tabId.slice(AGENT_TAB_PREFIX.length) : null;
}

interface OpenFileTabInput {
  fileName: string;
  filePath: string;
  modeHint?: "diff";
  page?: number;
  lines?: FileLineRange;
  sourceSessionId?: string | null;
  diffSource?: CheckpointDiffSource;
  tabId: string;
}

// A link to lines shows them in the source, whatever mode the tab was in.
function lineLinkViewerState(previous?: FileViewerState): FileViewerState {
  return {
    displayMode: "source",
    // An explicit wrap choice carries over; an unmade one stays unmade.
    wrapLines: previous?.wrapLines,
    scrollTop: 0,
    scrollLeft: 0,
  };
}

export function openFileTab(tabs: Tab[], input: OpenFileTabInput): Tab[] {
  const filePath = normalizeFilePathSlashes(input.filePath);
  const existing = tabs.find((tab) => tab.id === input.tabId);
  if (!existing) {
    return [...tabs, {
      id: input.tabId,
      label: input.fileName,
      filePath,
      sourceSessionId: input.sourceSessionId,
      diffSource: input.diffSource,
      initialDisplayMode: input.modeHint,
      page: input.page,
      lines: input.lines,
      viewerState: input.lines ? lineLinkViewerState() : input.modeHint ? {
        displayMode: input.modeHint,
        scrollTop: 0,
        scrollLeft: 0,
      } : undefined,
      viewerRevision: 0,
    }];
  }

  const sourceChanged = Boolean(
    input.sourceSessionId && existing.sourceSessionId !== input.sourceSessionId,
  );
  const sourceUnchanged = !sourceChanged;
  const pageChanged = existing.page !== input.page;
  // Every click on a line link goes to its lines again, even the same ones.
  if (sourceUnchanged && !input.modeHint && !pageChanged && !input.lines) return tabs;

  return tabs.map((tab) => {
    if (tab.id !== input.tabId) return tab;
    const next: Tab = { ...tab };
    let bumpRevision = false;
    if (sourceChanged) {
      next.sourceSessionId = input.sourceSessionId;
      bumpRevision = true;
    }
    if (input.diffSource && (next.diffSource?.oid !== input.diffSource.oid
      || next.diffSource?.sessionId !== input.diffSource.sessionId)) {
      next.diffSource = input.diffSource;
      bumpRevision = true;
    }
    if (pageChanged) {
      next.page = input.page;
      bumpRevision = true;
    }
    if (input.modeHint) {
      next.initialDisplayMode = input.modeHint;
      next.viewerState = {
        displayMode: input.modeHint,
        // An explicit wrap choice carries over; an unmade one stays unmade so
        // the file's own kind still decides in the diff view too.
        wrapLines: tab.viewerState?.wrapLines,
        scrollTop: 0,
        scrollLeft: 0,
      };
      bumpRevision = true;
    }
    if (input.lines) {
      next.lines = input.lines;
      next.viewerState = lineLinkViewerState(tab.viewerState);
      bumpRevision = true;
    }
    if (bumpRevision) next.viewerRevision = (tab.viewerRevision ?? 0) + 1;
    return next;
  });
}

export function saveFileViewerState(
  tabs: Tab[],
  tabId: string,
  viewerRevision: number,
  viewerState: FileViewerState,
): Tab[] {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  if (index === -1 || (tabs[index].viewerRevision ?? 0) !== viewerRevision) return tabs;

  const next = [...tabs];
  // The viewer went to the link's lines on mount; from here on its own scroll
  // is the place to come back to.
  const tab: Tab = { ...next[index], viewerState };
  delete tab.lines;
  next[index] = tab;
  return next;
}

/**
 * An entry moved or renamed on disk: every tab showing it, or a file inside it,
 * follows to the new path. A tab keeps its scroll (its id and viewer state are
 * keyed by the old path), so only the paths move.
 */
export function rewriteFileTabPaths(tabs: Tab[], from: string, to: string): Tab[] {
  const source = normalizeFilePathSlashes(from);
  const target = normalizeFilePathSlashes(to);
  const prefix = source.endsWith("/") ? source : `${source}/`;
  return tabs.map((tab) => {
    if (!tab.filePath) return tab;
    const current = normalizeFilePathSlashes(tab.filePath);
    if (current !== source && !current.startsWith(prefix)) return tab;
    const filePath = `${target}${current.slice(source.length)}`;
    return {
      ...tab,
      id: fileTabId(filePath),
      filePath,
      label: filePath.slice(filePath.lastIndexOf("/") + 1) || tab.label,
    };
  });
}

/**
 * The tabs whose viewers stay mounted: the active one always, then the most
 * recently shown (the order `currentIds` already holds), up to `maxKept`.
 * A tab that left the list, or a media tab, is never kept.
 */
export function updateKeptFileTabIds(
  currentIds: readonly string[],
  openTabs: readonly Tab[],
  activeTabId: string | null,
  maxKept = MAX_KEPT_FILE_TABS,
): string[] {
  const openIds = new Set(openTabs.map((tab) => tab.id));
  const next: string[] = [];
  if (activeTabId && openIds.has(activeTabId) && maxKept > 0) next.push(activeTabId);
  for (const id of currentIds) {
    if (next.length >= maxKept) break;
    if (openIds.has(id) && !next.includes(id)) next.push(id);
  }
  if (next.length === currentIds.length && next.every((id, index) => id === currentIds[index])) {
    return currentIds as string[];
  }
  return next;
}
