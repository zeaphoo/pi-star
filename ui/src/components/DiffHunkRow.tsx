"use client";

import { FoldGlyph } from "@/components/DiffFoldGlyph";
import { useI18n } from "@/hooks/useI18n";
import {
  diffGapLabel,
  GAP_REVEAL_STEP,
  type ExpandGapHandler,
  type GapDirection,
  type SplitDiffGap,
} from "@/lib/patch";

/**
 * A `@@` header, as GitHub Desktop draws it: the gutter keeps running through
 * the row as its own cell, and the arrows that open the run of unchanged lines
 * above the header sit in that cell, one above the other, each the height of a
 * line. The header itself reads on the light band beside the cell.
 *
 * Both arrows work on that one run — the downward one takes a step from the hunk
 * above, the upward one a step from the header — so a long run is opened from
 * either end. A run at the head of the file opens upward alone, and a short run
 * gets a single two-way arrow.
 */
export function DiffHunkRow({
  text,
  before,
  after,
  onReveal,
}: {
  text: string;
  before?: SplitDiffGap;
  after?: SplitDiffGap;
  onReveal?: ExpandGapHandler;
}) {
  const { t } = useI18n();
  const step = { count: GAP_REVEAL_STEP };
  const short = (gap: SplitDiffGap) => !gap.edge && gap.count !== null && gap.count <= GAP_REVEAL_STEP;
  const ways: Array<{ gap: SplitDiffGap; way: "foldUp" | "foldDown" | "fold"; direction: GapDirection }> = [];
  if (after) ways.push({ gap: after, way: "foldDown", direction: after.count !== null && after.count <= GAP_REVEAL_STEP ? "all" : "down" });
  if (before) ways.push({
    gap: before,
    way: short(before) ? "fold" : "foldUp",
    direction: short(before) ? "all" : "up",
  });
  const label = (gap: SplitDiffGap, way: "foldUp" | "foldDown" | "fold") => {
    const run = gap.count === null ? null : diffGapLabel(gap.count, t);
    const action = short(gap)
      ? t("diff.expandContext")
      : t(way === "foldDown" ? "diff.expandBelow" : "diff.expandAbove", step);
    return run ? `${run} · ${action}` : action;
  };
  return (
    <div className="diff-expand-row">
      <span className="diff-expand-cell" data-diff-hunk={(after ?? before)?.key || undefined}>
        {onReveal && ways.map(({ gap, way, direction }) => (
          <button
            key={direction}
            type="button"
            className="diff-gap-step"
            data-gap-key={gap.key}
            data-gap-way={direction}
            onClick={(event) => onReveal(gap, direction, event.currentTarget)}
            title={label(gap, way)}
            aria-label={label(gap, way)}
          >
            <FoldGlyph way={way} />
          </button>
        ))}
      </span>
      <span className="diff-hunk-text" title={text}>{text}</span>
    </div>
  );
}
