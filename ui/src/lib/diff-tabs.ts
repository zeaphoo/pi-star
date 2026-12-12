import type { GitTab } from "./git-workspace";

/**
 * The files opened in the diff pane, as a strip of tabs.
 *
 * A reader who opens a file, expands a run and then opens another file must
 * find the first one as they left it when they come back, so each tab carries
 * its own expansion state (held by the workspace, keyed by the tab's key) and
 * the strip is the way back to it.
 *
 * A single click opens a tab in preview, as a file explorer does: the next
 * single click takes its place instead of filling the strip. A double click
 * pins the tab, and only then do two files stay open side by side.
 */

export type DiffTabScope = "staged" | "unstaged" | "all";

export interface DiffTab {
  /** Unique within the strip: the changes pane keys by path, history by commit and path. */
  key: string;
  kind: GitTab;
  path: string;
  scope: DiffTabScope;
  /** History only: the commits it was opened from, newest first. */
  shas: string[];
  /** The file as the rail names it: its path, or `old → new` when renamed. */
  label: string;
  /** Opened by a single click: the next single click replaces it. */
  preview: boolean;
}

export function changesTabKey(path: string): string {
  return `changes:${path}`;
}

export function historyTabKey(selection: string, path: string): string {
  return `history:${selection}:${path}`;
}

/** The file's own name, which is what a tab is wide enough to show. */
export function tabLabel(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return at >= 0 ? trimmed.slice(at + 1) : trimmed;
}

export interface OpenDiffTabOptions {
  /** A double click: keep the tab, and any preview tab it was opened beside. */
  pin: boolean;
  /** The tab the pane is showing now, which a new preview tab may replace. */
  activeKey: string | null;
}

export function openDiffTab(
  tabs: readonly DiffTab[],
  tab: DiffTab,
  { pin, activeKey }: OpenDiffTabOptions,
): DiffTab[] {
  const existing = tabs.find((item) => item.key === tab.key);
  if (existing) {
    const preview = pin ? false : existing.preview;
    if (existing.preview === preview && existing.scope === tab.scope
      && existing.path === tab.path && existing.label === tab.label) {
      return tabs as DiffTab[];
    }
    return tabs.map((item) => (item.key === tab.key ? { ...item, ...tab, preview } : item));
  }
  const opened: DiffTab = { ...tab, preview: !pin };
  if (!pin) {
    const active = tabs.find((item) => item.key === activeKey);
    // The last single click was only a look: it gives its place to this one
    // rather than leaving a tab behind for every file the reader glances at.
    if (active?.preview && active.kind === tab.kind) {
      return tabs.map((item) => (item.key === active.key ? opened : item));
    }
  }
  return [...tabs, opened];
}

export function closeDiffTab(tabs: readonly DiffTab[], key: string): DiffTab[] {
  return tabs.filter((tab) => tab.key !== key);
}

/** The tab a closing tab hands the pane to: its right neighbour, else its left. */
export function neighbourTab(tabs: readonly DiffTab[], key: string): DiffTab | null {
  const closing = tabs.find((tab) => tab.key === key);
  if (!closing) return null;
  const pane = tabs.filter((tab) => tab.kind === closing.kind);
  const at = pane.findIndex((tab) => tab.key === key);
  return pane[at + 1] ?? pane[at - 1] ?? null;
}
