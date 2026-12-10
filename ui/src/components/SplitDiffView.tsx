"use client";

import { useMemo, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useHighlightedSegments } from "@/hooks/useHighlightedSegments";
import { buildDiffHighlightPlan, diffLineHtml } from "@/lib/diff-highlight";
import { splitDiffRows } from "@/lib/diff-split";
import { changeCellAnchor, type ExpandGapHandler, type SplitDiffCell, type SplitDiffFile } from "@/lib/patch";
import { DiffGapRow } from "./DiffGapRow";
import { DiffHunkRow } from "./DiffHunkRow";

/** Above this many rows the viewer keeps plain text, as its single column does. */
const MAX_HIGHLIGHT_LINES = 10_000;

/** Width of the `-`/`+` sign that closes the gutter (see globals.css). */
const MARKER_WIDTH = 14;

interface Props {
  file: SplitDiffFile;
  language: string;
  lineNumberStyle: CSSProperties;
  /** The old and new paths of a rename, shown above the two columns. */
  columnHeaders?: { left: string; right: string } | null;
  /** When set, a gap row is a button that asks for more context lines. */
  onExpandContext?: ExpandGapHandler;
}

/**
 * The gutter of a changed row is tinted, as GitHub Desktop draws it, so the
 * number reads as part of the change rather than a stripe of its own.
 */
function gutterBackground(type: SplitDiffCell["type"]): string {
  if (type === "added") return "rgba(0, 200, 80, 0.16)";
  if (type === "removed") return "rgba(240, 60, 60, 0.18)";
  return "var(--code-gutter-bg)";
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
      // The change's line number names the cell, so a wider patch can keep it
      // where it is while the rows around it move.
      <div key={side} className={className} data-diff-change={changeCellAnchor(value) ?? undefined}>
        {/* Number and sign are one gutter column, with one wash and one edge,
            rather than the sign sitting among the code. */}
        <span
          className="file-diff-split-gutter"
          style={{ background: gutterBackground(value.type) }}
        >
          <span
            className="file-diff-split-number"
            style={{ ...lineNumberStyle, background: "transparent", borderRight: "none" }}
          >
            {value.lineNo ?? ""}
          </span>
          <span className="file-diff-split-marker">{marker}</span>
        </span>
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

  // The banner rows open their runs from a strip as wide as this view's gutter:
  // number column plus the sign that closes it.
  const gutterWidth = (typeof lineNumberStyle.width === "number" ? lineNumberStyle.width : 44) + MARKER_WIDTH;
  return (
    <div
      className="file-diff-split"
      style={{ "--diff-gutter-w": `${gutterWidth}px` } as CSSProperties}
    >
      {columnHeaders && (
        <div className="file-diff-split-columns">
          <span className="file-diff-split-column" title={columnHeaders.left}>{columnHeaders.left}</span>
          <span className="file-diff-split-column" title={columnHeaders.right}>{columnHeaders.right}</span>
        </div>
      )}
      {file.rows.map((row, index) => {
        if (row.type === "hunk") {
          return (
            <DiffHunkRow
              key={index}
              text={row.text}
              before={row.before}
              after={row.after}
              onReveal={onExpandContext}
            />
          );
        }
        if (row.type === "gap") {
          return <DiffGapRow key={index} gap={row} onReveal={onExpandContext} />;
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
