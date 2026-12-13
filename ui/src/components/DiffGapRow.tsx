"use client";

import { FoldGlyph } from "@/components/DiffFoldGlyph";
import { useI18n } from "@/hooks/useI18n";
import {
  diffGapLabel,
  diffGapText,
  GAP_REVEAL_STEP,
  type ExpandGapHandler,
  type GapDirection,
  type SplitDiffGap,
} from "@/lib/patch";

/**
 * A run of unchanged lines that keeps a row of its own: the run at the file's
 * tail, Desktop's dummy last hunk, and any run that has lines opened beside it —
 * its row then marks what is left between them. It wears the shape of a header
 * row, arrows in the gutter cell and the light band beside it, and offers the
 * same ways in: up alone at the head, down alone at the tail, one two-way arrow
 * for a short run, a step from each end for a long one. A view that cannot
 * expand, or one whose widest patch cannot be reached, says how many lines the
 * run holds instead.
 */
export function DiffGapRow({ gap, onReveal }: { gap: SplitDiffGap; onReveal?: ExpandGapHandler }) {
  const { t } = useI18n();
  if (!onReveal || gap.dead) {
    return (
      <div className="diff-expand-row">
        <span className="diff-expand-cell" aria-hidden="true" />
        <span className="diff-hunk-text">{diffGapText(gap.count, t)}</span>
      </div>
    );
  }
  const head = !gap.after;
  const tail = gap.key.startsWith("t:");
  const short = !head && !tail && gap.count !== null && gap.count <= GAP_REVEAL_STEP;
  const step = { count: GAP_REVEAL_STEP };
  const ways: Array<{ way: "foldUp" | "foldDown" | "fold"; direction: GapDirection }> = head
    ? [{ way: "foldUp", direction: short ? "all" : "up" }]
    : tail
      ? [{ way: "foldDown", direction: short ? "all" : "down" }]
      : short
        ? [{ way: "fold", direction: "all" }]
        : [{ way: "foldDown", direction: "down" }, { way: "foldUp", direction: "up" }];
  const run = gap.count === null ? null : diffGapLabel(gap.count, t);
  const label = (way: "foldUp" | "foldDown" | "fold") => {
    const action = short
      ? t("diff.expandContext")
      : t(way === "foldDown" ? "diff.expandBelow" : "diff.expandAbove", step);
    return run ? `${run} · ${action}` : action;
  };
  return (
    <div className="diff-expand-row" data-diff-gap={gap.key || undefined}>
      <span className="diff-expand-cell">
        {ways.map(({ way, direction }) => (
          <button
            key={direction}
            type="button"
            className="diff-gap-step"
            data-gap-key={gap.key}
            data-gap-way={direction}
            onClick={(event) => onReveal(gap, direction, event.currentTarget)}
            title={label(way)}
            aria-label={label(way)}
          >
            <FoldGlyph way={way} />
          </button>
        ))}
      </span>
      <span className="diff-expand-fill" aria-hidden="true" />
    </div>
  );
}
