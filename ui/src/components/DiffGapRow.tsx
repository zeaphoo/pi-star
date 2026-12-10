"use client";

import { useI18n } from "@/hooks/useI18n";
import { diffGapText, type ExpandGapHandler, type SplitDiffGap } from "@/lib/patch";

function Chevron({ up }: { up: boolean }) {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={up ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
    </svg>
  );
}

/**
 * A run of unchanged lines the diff leaves out and cannot open in one press,
 * drawn as GitHub Desktop draws it: a thin banner with a chevron for each end of
 * the run. A press reveals one step from that end, so the banner keeps its place
 * between what it has shown. With no handler — a view that cannot expand — the
 * banner says how many lines it stands for instead.
 */
export function DiffGapRow({ gap, onReveal }: { gap: SplitDiffGap; onReveal?: ExpandGapHandler }) {
  const { t } = useI18n();
  if (!onReveal) return <div className="diff-gap-row">{diffGapText(gap.count, t)}</div>;
  return (
    <div className="diff-gap-row" data-diff-gap={gap.key || undefined}>
      <span className="diff-gap-actions">
        <button
          type="button"
          className="diff-gap-step"
          onClick={() => onReveal(gap, "up")}
          title={t("diff.expandAbove", { count: 20 })}
          aria-label={t("diff.expandAbove", { count: 20 })}
        >
          <Chevron up />
        </button>
        <button
          type="button"
          className="diff-gap-step"
          onClick={() => onReveal(gap, "down")}
          title={t("diff.expandBelow", { count: 20 })}
          aria-label={t("diff.expandBelow", { count: 20 })}
        >
          <Chevron up={false} />
        </button>
      </span>
    </div>
  );
}
