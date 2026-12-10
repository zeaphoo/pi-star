import type { TranslationParams } from "./i18n/types";

export type SplitDiffCellType = "context" | "removed" | "added" | "empty";

export interface SplitDiffCell {
  lineNo: number | null;
  text: string;
  type: SplitDiffCellType;
}

/**
 * Unchanged lines a diff leaves out. `count` is null when the patch carries no
 * line numbers to compute it from; `edge` marks the runs at the file's head or
 * tail, which only one side of the diff grows into; `anchor` names the change
 * the run runs into (or, at the file's end, the last change it follows) and
 * `after` the change above it, both positions that asking for more context
 * never moves. `after` is empty at the file's head. `key` names the run.
 */
export interface SplitDiffGap {
  type: "gap";
  count: number | null;
  edge: boolean;
  anchor: string;
  after: string;
  key: string;
}

export type SplitDiffRow =
  /**
   * A `@@` header. The runs a diff leaves out sit against a header, `before`
   * the one below them or `after` the last one, as GitHub Desktop draws them:
   * the header row carries the arrows that reveal what is hidden from there.
   */
  | { type: "hunk"; text: string; before?: SplitDiffGap; after?: SplitDiffGap }
  | SplitDiffGap
  | { type: "line"; left: SplitDiffCell; right: SplitDiffCell };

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
          current.rows.push({ type: "gap", count: headGap, edge: true, anchor: "", after: "", key: "" });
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
            after: "",
            key: "",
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

/** The name a changed cell answers to: its line number on the side that has it. */
export function changeCellAnchor(cell: SplitDiffCell): string | null {
  if (cell.type === "removed") return `r${cell.lineNo}`;
  if (cell.type === "added") return `a${cell.lineNo}`;
  return null;
}

/**
 * The name a row full of changes answers to. The new side wins, so a replaced
 * line is named by its added half: that is the row an expanded run starts after.
 */
function changeAnchor(row: SplitDiffRow): string | null {
  if (row.type !== "line") return null;
  return changeCellAnchor(row.right) ?? changeCellAnchor(row.left);
}

/**
 * Name each gap after the changes around it: the one it runs into and the one
 * above. A change keeps its line numbers however much context an expansion
 * asks for, so a gap's rows can be found again once the wider patch replaces
 * the one on screen — and the content it reveals starts where its uncovered
 * neighbour ends.
 */
function connectGaps(rows: SplitDiffRow[]): void {
  // Gaps wait for the change below them; a tail has none, so it takes the last
  // change above instead.
  const pending: SplitDiffGap[] = [];
  let previous: string | null = null;
  for (const row of rows) {
    const anchor = changeAnchor(row);
    if (anchor) {
      for (const gap of pending) {
        gap.anchor = anchor;
        gap.after = previous ?? "";
        gap.key = `${previous ? "b" : "h"}:${anchor}`;
      }
      pending.length = 0;
      previous = anchor;
      continue;
    }
    if (row.type === "gap") pending.push(row);
  }
  if (previous) {
    for (const gap of pending) {
      gap.anchor = previous;
      gap.after = previous;
      gap.key = `t:${previous}`;
    }
  }
}

/** Unchanged lines one press of a gap row's arrow reveals. */
export const GAP_REVEAL_STEP = 20;

/** Which way a reader opens a run: the lines above its row, the lines below it,
 *  or the whole run at once. */
export type GapDirection = "up" | "down" | "all";

/** How much of a gap's run has been revealed from each end. */
export interface GapReveal {
  /** Lines from the start of the run, the ones that read above the row. */
  up: number;
  /** Lines from the end of it, the ones that read below the row. */
  down: number;
}

/** A click on a gap row's arrow, or on its label to open the whole run. */
export type ExpandGapHandler = (gap: SplitDiffGap, direction: GapDirection) => void;

/** A patch to show, and how much of each unchanged run the reader opened. */
export interface DiffFold {
  /** Context the patch on screen was cut with, which bounds its tail. */
  width: number;
  opened: ReadonlyMap<string, GapReveal>;
}

function isContextRow(row: SplitDiffRow): boolean {
  return row.type === "line" && row.left.type === "context" && row.right.type === "context";
}

function gapRow(count: number | null, edge: boolean): SplitDiffRow {
  return { type: "gap", count, edge, anchor: "", after: "", key: "" };
}

/**
 * The lines a gap hid, lifted out of a wider patch of the same file: everything
 * between the changes on either side, less the context lines this patch already
 * shows next to the gap. Null when the wider patch cannot reach them.
 */
function hiddenRun(rows: SplitDiffRow[], index: number, wide: SplitDiffRow[]): SplitDiffRow[] | null {
  const gap = rows[index];
  if (gap.type !== "gap") return null;
  const ids = wide.map(changeAnchor);
  const tail = gap.key.startsWith("t:");
  const start = gap.after ? ids.lastIndexOf(gap.after) : -1;
  if (gap.after && start < 0) return null;
  const end = tail ? -1 : ids.indexOf(gap.anchor, start + 1);
  if (!tail && end < 0) return null;
  const slice = wide
    .slice(start + 1, end < 0 ? undefined : end)
    // Hunk headers of the wider patch have no place among these rows.
    .filter((row) => row.type !== "hunk");

  // The context rows this patch already shows on each side of the gap keep
  // their place: the wider patch holds them too, at the ends of the run.
  let before = 0;
  for (let at = index - 1; at >= 0 && isContextRow(rows[at]); at -= 1) before += 1;
  let after = 0;
  for (let at = index + 1; at < rows.length; at += 1) {
    if (rows[at].type === "hunk") continue;
    if (!isContextRow(rows[at])) break;
    after += 1;
  }
  const upto = slice.length - (tail ? 0 : after);
  const run = slice.slice(before, Math.max(before, upto));
  return run.length > 0 ? run : null;
}

/**
 * The file as the reader should see it. A gap stays one row, keeping the count
 * of what it still hides, and each arrow reveals one step of its run from that
 * side; filling a run in place is what keeps the view still, where asking git
 * for a wider `-U<n>` would re-cut every hunk of the file at once.
 *
 * `-U<n>` stops after `n` unchanged lines, so a last hunk that ends on a full
 * run of them leaves more behind; their number is not in the patch, so such a
 * tail row carries none.
 */
export function showDiff(base: SplitDiffFile, wide: SplitDiffFile | null, fold: DiffFold): SplitDiffFile {
  const folded: SplitDiffRow[] = [...base.rows];
  const last = folded[folded.length - 1];
  if (fold.width > 0 && last && isContextRow(last)) {
    let trailing = 0;
    for (let index = folded.length - 1; index >= 0 && isContextRow(folded[index]); index -= 1) trailing += 1;
    if (trailing >= fold.width) folded.push(gapRow(null, true));
  }
  // Name the rows the base patch already has before filling any of them in.
  connectGaps(folded);
  const rows: SplitDiffRow[] = [];
  if (!wide) rows.push(...folded);
  else folded.forEach((row, index) => {
    const reveal = row.type === "gap" ? fold.opened.get(row.key) : undefined;
    const run = reveal ? hiddenRun(folded, index, wide.rows) : null;
    if (row.type !== "gap" || !reveal || !run) {
      rows.push(row);
      return;
    }
    const up = Math.min(reveal.up, run.length);
    const down = Math.min(reveal.down, run.length - up);
    const hidden = run.length - up - down;
    // Lines revealed from the start of the run read above its row, the ones from
    // the end below it; the row keeps its place, and its name, between them.
    rows.push(...run.slice(0, up));
    if (hidden > 0) rows.push({ ...row, count: row.count === null ? null : hidden });
    rows.push(...run.slice(run.length - down));
  });
  connectGaps(rows);
  return { ...base, rows: mergeGapsIntoHeaders(withoutMergedHeaders(rows)) };
}

/**
 * Fold a run short enough to open in one press into the header it sits against —
 * the one below it, or the last header when the run is the file's tail. One row
 * then carries both the `@@` line and the arrow that opens it, and no separate
 * band is needed; a long run keeps its own band, where it can be opened a step at
 * a time from either end.
 */
function mergeGapsIntoHeaders(rows: SplitDiffRow[]): SplitDiffRow[] {
  const merged: SplitDiffRow[] = [];
  let pending: SplitDiffGap | null = null;
  let lastHeader = -1;
  const short = (gap: SplitDiffGap) => gap.count !== null && gap.count <= GAP_REVEAL_STEP;
  for (const row of rows) {
    if (row.type === "gap") {
      if (short(row)) pending = pending ?? row;
      else merged.push(row);
      continue;
    }
    if (row.type === "hunk") {
      const header: SplitDiffRow = row.text.startsWith("@@") && pending ? { ...row, before: pending } : { ...row };
      if (row.text.startsWith("@@") && pending) pending = null;
      merged.push(header);
      if (header.type === "hunk" && header.text.startsWith("@@")) lastHeader = merged.length - 1;
      continue;
    }
    merged.push(row);
  }
  if (pending && lastHeader >= 0) {
    const header = merged[lastHeader];
    if (header.type === "hunk") merged[lastHeader] = { ...header, after: pending };
  }
  return merged;
}

/**
 * Drop the hunk headers an opened run has made redundant: once the lines either
 * side of one run on, its `@@` row separates content that is continuous, and
 * reads as a jump that is not there.
 */
function withoutMergedHeaders(rows: SplitDiffRow[]): SplitDiffRow[] {
  const lineNumbers = (row: SplitDiffRow | undefined) =>
    row?.type === "line" && row.left.type === "context" && row.right.type === "context"
      ? row
      : null;
  return rows.filter((row, index) => {
    if (row.type !== "hunk" || !row.text.startsWith("@@")) return true;
    const before = lineNumbers(rows[index - 1]);
    const after = lineNumbers(rows[index + 1]);
    if (!before || !after) return true;
    return !(
      before.left.lineNo !== null
      && before.right.lineNo !== null
      && after.left.lineNo === before.left.lineNo + 1
      && after.right.lineNo === before.right.lineNo + 1
    );
  });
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
  /** The run hidden just above this header, and the one after its hunk. */
  before?: SplitDiffGap;
  after?: SplitDiffGap;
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
      lines.push({
        type: "hunk",
        text: row.text,
        ...(row.before ? { before: row.before } : {}),
        ...(row.after ? { after: row.after } : {}),
      });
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
