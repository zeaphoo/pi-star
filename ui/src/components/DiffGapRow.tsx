"use client";

import { useI18n } from "@/hooks/useI18n";
import { diffGapText, gapPlace, GAP_REVEAL_STEP, type ExpandGapHandler, type SplitDiffGap } from "@/lib/patch";

/**
 * A run of unchanged lines the diff leaves out, drawn as GitHub Desktop draws
 * it: a thin band with a chevron on each side of the hidden run. Each press
 * reveals one step from that side, so the band stays where it is and the text
 * under the pointer keeps its place; the band's own label opens the whole run.
 *
 * A run at the file's head only has lines below it, one at the tail only above.
 */
export function DiffGapRow({ gap, onReveal }: { gap: SplitDiffGap; onReveal?: ExpandGapHandler }) {
  const { t } = useI18n();
  const label = diffGapText(gap.count, t);
  if (!onReveal) return <div className="diff-gap-row">{label}</div>;

  const place = gapPlace(gap);
  const step = { count: GAP_REVEAL_STEP };
  return (
    <div className="diff-gap-row" data-diff-gap={gap.key || undefined}>
      <span className="diff-gap-actions">
        {place !== "head" && (
          <button
            type="button"
            className="diff-gap-step"
            onClick={() => onReveal(gap, "above")}
            title={t("diff.expandAbove", step)}
            aria-label={t("diff.expandAbove", step)}
          >
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
        )}
        {place !== "tail" && (
          <button
            type="button"
            className="diff-gap-step"
            onClick={() => onReveal(gap, "below")}
            title={t("diff.expandBelow", step)}
            aria-label={t("diff.expandBelow", step)}
          >
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        )}
      </span>
      <button
        type="button"
        className="diff-gap-label"
        onClick={() => onReveal(gap, "all")}
        title={t("diff.expandContext")}
      >
        {label}
      </button>
    </div>
  );
}
