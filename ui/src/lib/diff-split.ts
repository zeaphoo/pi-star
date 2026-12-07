import { unifiedDiffLines, type SplitDiffFile, type UnifiedDiffRow } from "./patch";

/** Where one split row's two cells sit in the file's single-column rows. */
export interface SplitDiffSlot {
  left: number | null;
  right: number | null;
}

export interface SplitDiffRows {
  /** The same file as one column, whose highlight plan both cells share. */
  unified: UnifiedDiffRow[];
  /** One entry per `file.rows` entry; hunk and gap rows have no cells. */
  slots: SplitDiffSlot[];
}

/**
 * The split rows and the single-column index each cell highlights from.
 * `unifiedDiffLines()` writes a paired row as its removed line then its added
 * one, a context row once, and a hunk or gap as one row, so a cursor over it
 * names both cells without tokenising anything twice.
 */
export function splitDiffRows(file: SplitDiffFile): SplitDiffRows {
  const unified = unifiedDiffLines(file);
  const slots: SplitDiffSlot[] = [];
  let index = 0;
  for (const row of file.rows) {
    if (row.type !== "line") {
      slots.push({ left: null, right: null });
      index += 1;
      continue;
    }
    if (row.left.type === "context" && row.right.type === "context") {
      slots.push({ left: index, right: index });
      index += 1;
      continue;
    }
    const left = row.left.type !== "empty" ? index : null;
    if (left !== null) index += 1;
    const right = row.right.type !== "empty" ? index : null;
    if (right !== null) index += 1;
    slots.push({ left, right });
  }
  return { unified, slots };
}
