import type { TranslationParams } from "./i18n/types";

export type SplitDiffCellType = "context" | "removed" | "added" | "empty";

export interface SplitDiffCell {
  lineNo: number | null;
  text: string;
  type: SplitDiffCellType;
}

export type SplitDiffRow =
  | { type: "hunk"; text: string }
  /**
   * Unchanged lines a diff leaves out. `count` is null when the patch carries
   * no line numbers to compute it from; `edge` marks the runs at the file's
   * head or tail, which only one side of the diff grows into; `anchor` names
   * the change the run runs into (or, at the file's end, the last change it
   * follows), a position that asking for more context never moves.
   */
  | { type: "gap"; count: number | null; edge: boolean; anchor: string }
  | { type: "line"; left: SplitDiffCell; right: SplitDiffCell };

export type SplitDiffGap = Extract<SplitDiffRow, { type: "gap" }>;

/** A click on a gap row, with the row itself so the view can keep it in place. */
export type ExpandGapHandler = (gap: SplitDiffGap, row: HTMLElement) => void;

export interface SplitDiffFile {
  oldPath?: string;
  newPath?: string;
  rows: SplitDiffRow[];
}

interface PendingChangeLine {
  lineNo: number;
  text: string;
}

export function parseUnifiedPatch(text: string): SplitDiffFile[] | null {
  const files: SplitDiffFile[] = [];
  let current: SplitDiffFile | null = null;
  let pendingOldPath: string | undefined;
  let oldLineNo = 0;
  let newLineNo = 0;
  // Lines still expected in the current hunk body, from the @@ header counts.
  // While either is positive we are inside a hunk, where a line starting with
  // "--- "/"+++ " is a removed/added content line (e.g. "-- x"/"++ x"), not a
  // file header — checking for headers there splits one file into bogus extras.
  let hunkOldRemaining = 0;
  let hunkNewRemaining = 0;
  // Where the current file's previous hunk ends, from its @@ header: a hunk
  // starting further on leaves out the unchanged lines in between.
  let prevHunkEnd: { old: number; new: number } | null = null;
  let removed: PendingChangeLine[] = [];
  let added: PendingChangeLine[] = [];

  const emptyCell = (): SplitDiffCell => ({ lineNo: null, text: "", type: "empty" });
  const flushChanges = () => {
    if (!current) {
      removed = [];
      added = [];
      return;
    }
    const count = Math.max(removed.length, added.length);
    for (let i = 0; i < count; i++) {
      const left = removed[i]
        ? { lineNo: removed[i].lineNo, text: removed[i].text, type: "removed" as const }
        : emptyCell();
      const right = added[i]
        ? { lineNo: added[i].lineNo, text: added[i].text, type: "added" as const }
        : emptyCell();
      current.rows.push({ type: "line", left, right });
    }
    removed = [];
    added = [];
  };

  for (const line of text.split(/\r?\n/)) {
    const insideHunk = hunkOldRemaining > 0 || hunkNewRemaining > 0;

    // File headers only appear between hunks, never inside a hunk body.
    if (!insideHunk) {
      if (line.startsWith("--- ")) {
        flushChanges();
        pendingOldPath = cleanPatchPath(line.slice(4), "a");
        continue;
      }

      if (line.startsWith("+++ ")) {
        flushChanges();
        current = { oldPath: pendingOldPath, newPath: cleanPatchPath(line.slice(4), "b"), rows: [] };
        files.push(current);
        prevHunkEnd = null;
        continue;
      }
    }

    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      if (!current) {
        current = { rows: [] };
        files.push(current);
      }
      flushChanges();
      oldLineNo = Number(hunk[1]);
      newLineNo = Number(hunk[3]);
      hunkOldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      hunkNewRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
      // A side with no lines in the hunk names the line before it ("-5,0").
      const oldStart = hunkOldRemaining === 0 ? oldLineNo + 1 : oldLineNo;
      const newStart = hunkNewRemaining === 0 ? newLineNo + 1 : newLineNo;
      if (!prevHunkEnd) {
        // The file's first hunk starts below line 1: `git diff` left those
        // unchanged lines out, and their count is exact (the hunk names it).
        const headGap = Math.min(oldStart, newStart) - 1;
        if (headGap > 0) {
          current.rows.push({ type: "gap", count: headGap, edge: true, anchor: "" });
        }
      }
      if (prevHunkEnd) {
        const oldGap = oldStart - prevHunkEnd.old;
        const newGap = newStart - prevHunkEnd.new;
        if (oldGap > 0 || newGap > 0) {
          current.rows.push({
            type: "gap",
            count: oldGap === newGap ? oldGap : null,
            edge: false,
            anchor: "",
          });
        }
      }
      prevHunkEnd = { old: oldStart + hunkOldRemaining, new: newStart + hunkNewRemaining };
      current.rows.push({ type: "hunk", text: line });
      continue;
    }

    if (!current) continue;

    if (line.startsWith("\\ ")) {
      flushChanges();
      current.rows.push({ type: "hunk", text: line });
      continue;
    }

    const prefix = line[0];
    const content = line.slice(1);

    if (prefix === " ") {
      flushChanges();
      current.rows.push({
        type: "line",
        left: { lineNo: oldLineNo++, text: content, type: "context" },
        right: { lineNo: newLineNo++, text: content, type: "context" },
      });
      if (hunkOldRemaining > 0) hunkOldRemaining--;
      if (hunkNewRemaining > 0) hunkNewRemaining--;
    } else if (prefix === "-") {
      removed.push({ lineNo: oldLineNo++, text: content });
      if (hunkOldRemaining > 0) hunkOldRemaining--;
    } else if (prefix === "+") {
      added.push({ lineNo: newLineNo++, text: content });
      if (hunkNewRemaining > 0) hunkNewRemaining--;
    } else if (line !== "") {
      flushChanges();
      current.rows.push({ type: "hunk", text: line });
    }
  }

  flushChanges();

  const parsed = files.filter((file) => file.rows.some((row) => row.type === "line"));
  for (const file of parsed) connectGaps(file.rows);
  return parsed.length > 0 ? parsed : null;
}

/** The name a change answers to: its line number on the side that has it. */
function changeAnchor(row: SplitDiffRow): string | null {
  if (row.type !== "line") return null;
  if (row.left.type === "removed") return `r${row.left.lineNo}`;
  if (row.right.type === "added") return `a${row.right.lineNo}`;
  return null;
}

/**
 * Name each gap after the change it runs into — or, when it is the file's tail,
 * the last change it follows. A change keeps its line numbers however much
 * context an expansion asks for, so its gap row can be found again once the
 * wider patch replaces the one on screen.
 */
function connectGaps(rows: SplitDiffRow[]): void {
  // Gaps wait for the change below them; a tail has none, so it takes the last
  // change above instead.
  const pending: SplitDiffGap[] = [];
  let previous: string | null = null;
  for (const row of rows) {
    const anchor = changeAnchor(row);
    if (anchor) {
      previous = anchor;
      for (const gap of pending) gap.anchor = anchor;
      pending.length = 0;
      continue;
    }
    if (row.type === "gap") pending.push(row);
  }
  if (previous) for (const gap of pending) gap.anchor = previous;
}

/**
 * The file's tail, when the patch cut it off: `git diff -U<n>` stops after `n`
 * unchanged lines, so a last hunk that ends on a full run of them leaves more
 * behind. Their number is not in the patch, hence an unknown count.
 */
export function withTrailingGap(file: SplitDiffFile, context: number): SplitDiffFile {
  if (context <= 0) return file;
  let trailing = 0;
  for (let index = file.rows.length - 1; index >= 0; index -= 1) {
    const row = file.rows[index];
    if (row.type === "line" && row.left.type === "context" && row.right.type === "context") {
      trailing += 1;
      continue;
    }
    // "\ No newline at end of file": the hunk ends where the file does.
    if (row.type === "hunk" && row.text.startsWith("\\ ")) return file;
    break;
  }
  if (trailing < context) return file;
  const rows: SplitDiffRow[] = [...file.rows, { type: "gap", count: null, edge: true, anchor: "" }];
  connectGaps(rows);
  return { ...file, rows };
}

/**
 * The extra context a click on `gap` should ask for: enough to close it. A run
 * at the file's head or tail grows on one side only; one between two hunks
 * grows on both, so half its length does it. Null when the patch never learned
 * the run's length, where the caller can only ask for the cap.
 */
export function gapExpandStep(gap: SplitDiffGap): number | null {
  if (gap.count === null) return null;
  return gap.edge ? gap.count : Math.ceil(gap.count / 2);
}

/** One line of a single-column diff: old and new numbering, whichever applies. */
export interface UnifiedDiffLine {
  type: "context" | "removed" | "added";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

/** A `@@ -a,b +c,d @@` row: a hunk boundary, not a line of the file. */
export interface UnifiedDiffHunk {
  type: "hunk";
  text: string;
}

export type UnifiedDiffRow = UnifiedDiffLine | UnifiedDiffHunk | SplitDiffGap;

/**
 * One file's rows as a single column. A pair the split view puts side by side
 * becomes two lines, the removed one above the added one, and a context row
 * becomes one line instead of two copies of itself. Hunk headers carry no file
 * content, as in the split view; a gap between hunks stays a gap.
 */
export function unifiedDiffLines(file: SplitDiffFile): UnifiedDiffRow[] {
  const lines: UnifiedDiffRow[] = [];
  for (const row of file.rows) {
    if (row.type === "hunk") {
      lines.push(row);
      continue;
    }
    if (row.type === "gap") {
      lines.push(row);
      continue;
    }
    if (row.left.type === "context" && row.right.type === "context") {
      lines.push({
        type: "context",
        text: row.right.text,
        oldLineNo: row.left.lineNo,
        newLineNo: row.right.lineNo,
      });
      continue;
    }
    if (row.left.type !== "empty") {
      lines.push({ type: "removed", text: row.left.text, oldLineNo: row.left.lineNo, newLineNo: null });
    }
    if (row.right.type !== "empty") {
      lines.push({ type: "added", text: row.right.text, oldLineNo: null, newLineNo: row.right.lineNo });
    }
  }
  return lines;
}

/** A gap row's text: its count when the patch knows it. */
export function diffGapText(count: number | null, t: (key: string, params?: TranslationParams) => string): string {
  return `⋯ ${count === null ? t("diff.moreUnchangedLines") : diffGapLabel(count, t)}`;
}

/** A gap row's known count as "N unchanged lines" in the UI language. */
export function diffGapLabel(count: number, t: (key: string, params?: TranslationParams) => string): string {
  return count === 1 ? t("diff.unchangedLine") : t("diff.unchangedLines", { count });
}

function cleanPatchPath(path: string, stripPrefix?: "a" | "b"): string | undefined {
  const clean = path.split("\t")[0].trim();
  // A new or deleted file has no path on that side; showing `/dev/null → x`
  // would read as a rename whose source went missing.
  if (clean === "/dev/null") return undefined;
  // `git diff` writes `--- a/path` / `+++ b/path`; the prefix names the side,
  // not a directory, so drop it for display (renames still read `old → new`).
  if (stripPrefix && clean.startsWith(`${stripPrefix}/`)) {
    return clean.slice(2);
  }
  return clean;
}
