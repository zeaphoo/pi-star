"use client";

import { useMemo, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useHighlightedSegments } from "@/hooks/useHighlightedSegments";
import { buildDiffHighlightPlan, diffLineHtml } from "@/lib/diff-highlight";
import { splitDiffRows } from "@/lib/diff-split";
import { diffGapLabel, type SplitDiffCell, type SplitDiffFile } from "@/lib/patch";

/** Above this many rows the viewer keeps plain text, as its single column does. */
const MAX_HIGHLIGHT_LINES = 10_000;

interface Props {
  file: SplitDiffFile;
  language: string;
  lineNumberStyle: CSSProperties;
  /** The old and new paths of a rename, shown above the two columns. */
  columnHeaders?: { left: string; right: string } | null;
  /** When set, a gap row is a button that asks for more context lines. */
  onExpandContext?: () => void;
}

/**
 * The old file beside the new one, from the rows the chat's patch cards parse.
 * Both cells highlight from the file's single-column plan, so multi-line
 * strings and comments tokenise exactly as they do in the unified view.
 */
export function SplitDiffView({ file, language, lineNumberStyle, columnHeaders, onExpandContext }: Props) {
  const { t } = useI18n();
  const { unified, slots } = useMemo(() => splitDiffRows(file), [file]);
  const plan = useMemo(() => buildDiffHighlightPlan(unified), [unified]);
  const highlighted = useHighlightedSegments(
    plan.segments,
    language,
    language !== "text" && unified.length <= MAX_HIGHLIGHT_LINES,
  );

  const cell = (side: "left" | "right", value: SplitDiffCell, slot: number | null) => {
    const className = [
      "file-diff-split-cell",
      side === "left" ? "is-left" : "is-right",
      `is-${value.type}`,
    ].join(" ");
    if (value.type === "empty") {
      return <div key={side} className={className} aria-hidden="true" />;
    }
    const html = slot === null ? null : diffLineHtml(unified[slot], slot, plan, highlighted);
    const marker = value.type === "added" ? "+" : value.type === "removed" ? "-" : " ";
    return (
      <div key={side} className={className}>
        <span className="file-diff-split-number" style={lineNumberStyle}>{value.lineNo ?? ""}</span>
        <span className="file-diff-split-marker">{marker}</span>
        {html !== null ? (
          <span
            className="file-diff-split-content"
            dir="ltr"
            dangerouslySetInnerHTML={{ __html: html || "\u00a0" }}
          />
        ) : (
          <span className="file-diff-split-content" dir="ltr">{value.text || "\u00a0"}</span>
        )}
      </div>
    );
  };

  return (
    <div className="file-diff-split">
      {columnHeaders && (
        <div className="file-diff-split-columns">
          <span className="file-diff-split-column" title={columnHeaders.left}>{columnHeaders.left}</span>
          <span className="file-diff-split-column" title={columnHeaders.right}>{columnHeaders.right}</span>
        </div>
      )}
      {file.rows.map((row, index) => {
        if (row.type === "hunk") {
          return <div key={index} className="file-diff-split-hunk">{row.text}</div>;
        }
        if (row.type === "gap") {
          const label = row.count === null ? "⋯" : `⋯ ${diffGapLabel(row.count, t)}`;
          if (!onExpandContext) {
            return <div key={index} className="file-diff-split-gap">{label}</div>;
          }
          return (
            <button
              key={index}
              type="button"
              className="file-diff-split-gap is-button"
              onClick={onExpandContext}
              title={t("diff.expandContext")}
            >
              {label}
            </button>
          );
        }
        const slot = slots[index];
        return (
          <div key={index} className="file-diff-split-row">
            {cell("left", row.left, slot.left)}
            {cell("right", row.right, slot.right)}
          </div>
        );
      })}
    </div>
  );
}
