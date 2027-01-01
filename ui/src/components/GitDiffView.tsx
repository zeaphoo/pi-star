"use client";

import { useMemo, type CSSProperties } from "react";
import {
  parseUnifiedPatch,
  showDiff,
  unifiedDiffLines,
  type DiffFold,
  type ExpandGapHandler,
  type SplitDiffFile,
} from "@/lib/patch";
import { DiffGapRow } from "./DiffGapRow";
import { DiffHunkRow } from "./DiffHunkRow";
import { buildDiffHighlightPlan, diffLineHtml } from "@/lib/diff-highlight";
import { languageForPath } from "@/lib/file-language";
import { useHighlightedSegments } from "@/hooks/useHighlightedSegments";
import { useI18n } from "@/hooks/useI18n";
import { useDiffOptions } from "@/lib/diff-options";
import { SplitDiffView } from "./SplitDiffView";
import { useContextMenu } from "@/hooks/useContextMenu.js";
import { hasNonEmptySelection } from "@/lib/context-menu/policy.js";
import { copyText } from "@/lib/clipboard";

interface Props {
  patch: string | null;
  emptyLabel: string;
  /**
   * The same file diffed with the widest context the backend allows. A gap the
   * reader opens is filled from it, so this patch's rows stay where they are.
   */
  widePatch?: string | null;
  /** Which unchanged runs the reader has opened. Omitted where none can open. */
  fold?: DiffFold;
  /** When set, a gap row is a button that opens the run it stands for. */
  onExpandContext?: ExpandGapHandler;
  /** The selected file's patch is still in flight. */
  loading?: boolean;
  /** The server cut the patch at its byte cap. */
  truncated?: boolean;
}

const CODE_STYLE = {
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  lineHeight: "19px",
} as const;

function gitDiffLineStyle(added: boolean, removed: boolean) {
  return {
    display: "flex",
    minWidth: "max-content",
    // Unchanged lines keep a faint wash, as GitHub Desktop draws them, so the
    // changes are picked out of a block of code rather than the page.
    background: added
      ? "rgba(0, 200, 80, 0.10)"
      : removed
        ? "rgba(240, 60, 60, 0.12)"
        : "var(--bg-subtle)",
  } as const;
}

// GitHub draws two number columns (old | new) and tints the gutter with the
// same row color as the code, a shade stronger: the gutter then reads as the
// row's own band instead of a separate stripe that only carries digits.
const GUTTER_CELL = {
  width: 44,
  minWidth: 44,
  padding: "0 8px",
  boxSizing: "border-box",
  borderRight: "1px solid var(--border)",
  color: "var(--code-punctuation)",
  textAlign: "right",
  fontSize: 11,
  fontVariantNumeric: "tabular-nums",
  flexShrink: 0,
} as const;

function gutterBackground(added: boolean, removed: boolean): string {
  if (added) return "rgba(0, 200, 80, 0.16)";
  if (removed) return "rgba(240, 60, 60, 0.18)";
  return "var(--code-gutter-bg)";
}

interface FileBodyProps {
  file: SplitDiffFile;
  /** The same file with the widest context the backend allows, for a run a press opens. */
  wide?: SplitDiffFile | null;
  /** Which runs the reader has opened. Omitted where none can open. */
  fold?: DiffFold;
  onExpandContext?: ExpandGapHandler;
  /** Soft-wrap a unified row instead of scrolling sideways, as the file viewer's own view does. */
  wrap?: boolean;
}

/**
 * One file of a patch, in the display the Diff Options chose. The Git panel and
 * the file viewer's diff tab draw their rows through it, so a file's diff looks
 * and behaves the same wherever it is read.
 */
export function DiffFileBody({ file, wide = null, fold, onExpandContext, wrap = false }: FileBodyProps) {
  const { display } = useDiffOptions();
  const language = useMemo(
    () => languageForPath(file.newPath ?? file.oldPath ?? ""),
    [file.newPath, file.oldPath],
  );
  const shown = useMemo(
    () => (fold ? showDiff(file, wide, fold) : file),
    [file, wide, fold],
  );
  if (display === "split") {
    return (
      <SplitDiffView
        file={shown}
        language={language}
        lineNumberStyle={SPLIT_GUTTER_CELL}
        columnHeaders={file.oldPath && file.newPath && file.oldPath !== file.newPath
          ? { left: file.oldPath, right: file.newPath }
          : null}
        onExpandContext={onExpandContext}
      />
    );
  }
  return <UnifiedGitDiffFile file={shown} language={language} onExpandContext={onExpandContext} wrap={wrap} />;
}

const SPLIT_GUTTER_CELL = { ...GUTTER_CELL, background: "var(--code-gutter-bg)" } as const;

/** A row's code, wrapped or on one line. */
function codeCellStyle(wrap: boolean): CSSProperties {
  return {
    padding: "0 10px 0 0",
    color: "var(--code-fg)",
    whiteSpace: wrap ? "pre-wrap" : "pre",
    overflowWrap: wrap ? "anywhere" : "normal",
    minWidth: 0,
    flex: wrap ? "1 1 auto" : undefined,
  };
}

function UnifiedGitDiffFile({ file, language, onExpandContext, wrap }: { file: SplitDiffFile; language: string; onExpandContext?: ExpandGapHandler; wrap: boolean }) {
  const { t } = useI18n();
  const rows = useMemo(() => unifiedDiffLines(file), [file]);
  const plan = useMemo(() => buildDiffHighlightPlan(rows), [rows]);
  const highlighted = useHighlightedSegments(plan.segments, language, language !== "text");
  // Two number columns and the sign: the banner rows open their runs from a
  // strip as wide as that, so the whole gutter is the target.
  const gutterWidth = GUTTER_CELL.width * 2 + 16;

  return (
    <div style={{ "--diff-gutter-w": `${gutterWidth}px`, minWidth: 0 } as CSSProperties}>
      {rows.map((row, ri) => {
        if (row.type === "hunk") {
          return (
            <DiffHunkRow
              key={ri}
              text={row.text}
              before={row.before}
              after={row.after}
              onReveal={onExpandContext}
            />
          );
        }
        if (row.type === "gap") {
          return <DiffGapRow key={ri} gap={row} onReveal={onExpandContext} />;
        }
        const added = row.type === "added";
        const removed = row.type === "removed";
        const gutterBg = gutterBackground(added, removed);
        const html = diffLineHtml(row, ri, plan, highlighted);
        return (
          // A change's line number names the row, so a wider patch can hold the
          // rows the clicked gap revealed in place. Context rows carry none.
          <div
            key={ri}
            data-diff-change={added ? `a${row.newLineNo}` : removed ? `r${row.oldLineNo}` : undefined}
            style={{
              ...gitDiffLineStyle(added, removed),
              // A wrapped row's text column gives way instead of widening the
              // box; unwrapped it stays the widest line's width.
              minWidth: wrap ? 0 : "max-content",
              width: wrap ? "100%" : undefined,
            }}
          >
            <span className="code-gutter" style={{ ...GUTTER_CELL, background: gutterBg }}>
              {row.oldLineNo ?? ""}
            </span>
            <span className="code-gutter" style={{ ...GUTTER_CELL, background: gutterBg, borderRight: "none" }}>
              {row.newLineNo ?? ""}
            </span>
            {/* The sign closes the gutter column rather than opening the code,
                and reads in the text colour: the row's tint already says which
                way the line changed. */}
            <span
              className="code-gutter"
              style={{
                width: 16,
                minWidth: 16,
                background: gutterBg,
                borderRight: "1px solid var(--border)",
                color: "var(--text)",
                fontWeight: 600,
                textAlign: "center",
              }}
            >
              {added ? "+" : removed ? "-" : " "}
            </span>
            {html !== null ? (
              <span
                style={codeCellStyle(wrap)}
                dangerouslySetInnerHTML={{ __html: html || "\u00a0" }}
              />
            ) : (
              <span style={codeCellStyle(wrap)}>
                {row.text || "\u00a0"}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A compact unified diff for the Git tab, using the same parser as the file viewer. */
export function GitDiffView({ patch, emptyLabel, widePatch, fold, onExpandContext, loading, truncated }: Props) {
  const { t } = useI18n();
  const menu = useContextMenu();
  const files = patch ? parseUnifiedPatch(patch) : null;
  const wide = widePatch ? parseUnifiedPatch(widePatch) : null;
  const openDiffMenu = (event) => {
    if (!patch) return;
    if (!event.piStarSyntheticMenu && hasNonEmptySelection()) return;
    event.preventDefault();
    event.stopPropagation();
    const items = [{ id: "copy-patch", label: t("menu.copyPatch"), onSelect: () => { void copyText(patch); } }];
    menu.open({
      anchor: { kind: "point", x: event.clientX, y: event.clientY },
      items,
      ariaLabel: t("menu.copyPatch"),
    });
  };

  if (loading) {
    return (
      <div aria-busy="true" style={{ height: "100%", overflow: "hidden", background: "var(--code-bg)", padding: "0 12px" }}>
        {Array.from({ length: 9 }, (_, index) => (
          <div
            key={index}
            style={{
              height: 13,
              width: `${[82, 64, 71, 55, 77, 60, 69, 48, 73][index]}%`,
              margin: "7px 0",
              borderRadius: 3,
              background: "var(--bg-hover)",
            }}
          />
        ))}
      </div>
    );
  }

  if (!patch || !files) {
    return (
      <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--text-dim)", fontSize: 12, textAlign: "center" }}>
        {emptyLabel}
      </div>
    );
  }

  return (
    <div
      data-context-menu="diff"
      onContextMenu={openDiffMenu}
      style={{ height: "100%", overflow: "auto", background: "var(--code-bg)", ...CODE_STYLE }}
    >
      {truncated && (
        <div
          role="status"
          style={{
            padding: "5px 12px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
            fontSize: 11,
          }}
        >
          {t("git.diffTruncated")}
        </div>
      )}
      {files.map((file, fi) => (
        // The pane above names the file it is showing (its tab does), so a patch
        // that covers one file opens straight onto its lines.
        <div
          key={`${file.newPath ?? file.oldPath ?? "diff"}:${fi}`}
          style={{ borderTop: fi ? "1px solid var(--border)" : undefined }}
        >
          <DiffFileBody file={file} wide={wide?.[fi] ?? null} fold={fold} onExpandContext={onExpandContext} />
        </div>
      ))}
    </div>
  );
}