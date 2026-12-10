"use client";

import { useI18n } from "@/hooks/useI18n";
import { diffGapLabel, type ExpandGapHandler, type SplitDiffGap } from "@/lib/patch";

function Chevron({ up }: { up: boolean }) {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={up ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
    </svg>
  );
}

/**
 * A `@@` header, drawn as GitHub Desktop draws it: the arrow that opens the
 * unchanged lines the diff skipped sits in the gutter, and the header is the
 * only text. A run short enough to show in one press is folded into the header
 * it sits against, above it or, for the file's tail, below the last one.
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
  const open = (gap: SplitDiffGap) => () => onReveal?.(gap, "all");
  const title = (gap: SplitDiffGap) => (gap.count === null
    ? t("diff.expandContext")
    : `${diffGapLabel(gap.count, t)} · ${t("diff.expandContext")}`);
  return (
    <div className="diff-hunk-row">
      <span className="diff-hunk-actions" data-diff-hunk={before?.key ?? after?.key ?? undefined}>
        {onReveal && before && (
          <button type="button" className="diff-gap-step" onClick={open(before)} title={title(before)} aria-label={title(before)}>
            <Chevron up />
          </button>
        )}
        {onReveal && after && (
          <button type="button" className="diff-gap-step" onClick={open(after)} title={title(after)} aria-label={title(after)}>
            <Chevron up={false} />
          </button>
        )}
      </span>
      <span className="diff-hunk-text" title={text}>{text}</span>
    </div>
  );
}
