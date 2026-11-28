import type { FileLineRange } from "@/lib/file-links";
import type { FileViewerState } from "@/lib/file-viewer-state";
import type { Tab } from "./TabBar";

const AGENT_TAB_PREFIX = "agent:";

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
  const existing = tabs.find((tab) => tab.id === input.tabId);
  if (!existing) {
    return [...tabs, {
      id: input.tabId,
      label: input.fileName,
      filePath: input.filePath,
      sourceSessionId: input.sourceSessionId,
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
  const prefix = from.endsWith("/") ? from : `${from}/`;
  return tabs.map((tab) => {
    if (!tab.filePath) return tab;
    if (tab.filePath !== from && !tab.filePath.startsWith(prefix)) return tab;
    const filePath = `${to}${tab.filePath.slice(from.length)}`;
    return {
      ...tab,
      id: `file:${filePath}`,
      filePath,
      label: filePath.slice(filePath.lastIndexOf("/") + 1) || tab.label,
    };
  });
}
