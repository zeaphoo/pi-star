import type { MessageKey } from "@/lib/i18n/types";

/**
 * One status, one glyph, one colour — the file explorer, Git's change list, a
 * turn's changed files and the diff header all read a changed file the same
 * way. The glyph is GitHub Desktop's: a rounded square carrying a dot
 * (modified), a plus (added), a minus (deleted), an arrow (renamed) or an
 * exclamation (conflict). Never a letter: `M`, `A` and `D` say nothing to
 * someone who has not memorised `git status --short`, and the three lists were
 * spelling the same state differently.
 *
 * The colours are theme tokens rather than GitHub Desktop's hexes, so they hold
 * on all of the palettes (`app/status-color-contrast.test.mjs` checks them).
 * Conflict is the exception: it keeps Desktop's orange in `--file-status-conflict`
 * because the status tokens have none, and a conflict has to read apart from a
 * delete (red) and a modify (amber).
 */
const COLORS: Record<string, string> = {
  added: "var(--file-status-added)",
  untracked: "var(--file-status-added)",
  modified: "var(--file-status-modified)",
  deleted: "var(--file-status-deleted)",
  renamed: "var(--file-status-renamed)",
  copied: "var(--file-status-renamed)",
  conflict: "var(--file-status-conflict)",
};

/** Every kind the app formats itself, plus `copied` from Git's own porcelain. */
export type FileStatusKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "conflict";

export function fileStatusColor(status: string): string {
  return COLORS[status] ?? "var(--file-status-modified)";
}

const LABELS: Record<string, MessageKey> = {
  modified: "files.modified",
  added: "files.added",
  deleted: "files.deleted",
  renamed: "files.renamed",
  copied: "files.renamed",
  untracked: "files.untracked",
  conflict: "files.conflict",
};

/** The name a status is announced and hovered with. */
export function fileStatusMessageKey(status: string): MessageKey {
  return LABELS[status] ?? "files.modified";
}
