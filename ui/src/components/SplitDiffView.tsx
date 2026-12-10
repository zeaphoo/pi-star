"use client";

import { useMemo, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useHighlightedSegments } from "@/hooks/useHighlightedSegments";
import { buildDiffHighlightPlan, diffLineHtml } from "@/lib/diff-highlight";
import { splitDiffRows } from "@/lib/diff-split";
import { changeCellAnchor, type ExpandGapHandler, type SplitDiffCell, type SplitDiffFile } from "@/lib/patch";
import { DiffGapRow } from "./DiffGapRow";

/** Above this many rows the viewer keeps plain text, as its single column does. */
const MAX_HIGHLIGHT_LINES = 10_000;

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
 * The tint a changed line wears, as GitHub Desktop draws it: the number and the
 * code it belongs to are shaded, and nothing else in the row is — so the band
 * hugs the line instead of washing across the pane, and the gutter reads as part
 * of the change rather than a stripe of its own.
 */
function changeTint(type: SplitDiffCell["type"]): string | undefined {
  if (type === "added") return "rgba(0, 200, 80, 0.16)";
  if (type === "removed") return "rgba(240, 60, 60, 0.18)";
  return undefined;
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
    // Side by side, the pane a line sits in already says which way it changed;
    // GitHub Desktop leans on that, and on the tint, instead of a `-`/`+` column
    // that squeezes the code and repeats what the two panes mean.
    const tint = changeTint(value.type);
    const content = (
      <span className="file-diff-split-content" dir="ltr">
        <span className={tint ? "file-diff-split-text is-tinted" : "file-diff-split-text"} style={tint ? { background: tint } : undefined}>
          {html !== null
            ? <span dangerouslySetInnerHTML={{ __html: html || "\u00a0" }} />
            : value.text || "\u00a0"}
        </span>
      </span>
    );
    return (
      // The change's line number names the cell, so a wider patch can keep it
      // where it is while the rows around it move.
      <div key={side} className={className} data-diff-change={changeCellAnchor(value) ?? undefined}>
        <span
          className="file-diff-split-number"
          style={{ ...lineNumberStyle, background: tint ?? "var(--code-gutter-bg)" }}
        >
          {value.lineNo ?? ""}
        </span>
        {content}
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
