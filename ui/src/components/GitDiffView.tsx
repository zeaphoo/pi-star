"use client";

import { useMemo } from "react";
import {
  diffGapText,
  parseUnifiedPatch,
  showDiff,
  unifiedDiffLines,
  type DiffFold,
  type SplitDiffFile,
  type SplitDiffGap,
} from "@/lib/patch";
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
  onExpandContext?: (gap: SplitDiffGap) => void;
  /** The selected file's patch is still in flight. */
  loading?: boolean;
  /** The server cut the patch at its byte cap. */
  truncated?: boolean;
  /** Line totals for the single file this patch covers (shown in its header). */
  stats?: { additions: number; deletions: number } | null;
  /** Header text for a single-file patch, when the patch itself cannot name
   *  the old path (a rename git renders as delete plus add). */
  pathLabel?: string | null;
}

const CODE_STYLE = {
  fontFamily: "var(--font-mono)",
  fontSize: 12,
  lineHeight: "19px",
} as const;

function fileLabel(oldPath?: string, newPath?: string): string {
  if (oldPath && newPath && oldPath !== newPath) return `${oldPath} → ${newPath}`;
  return newPath ?? oldPath ?? "";
}

function gitDiffLineStyle(added: boolean, removed: boolean) {
  return {
    display: "flex",
    minWidth: "max-content",
    background: added
      ? "rgba(0, 200, 80, 0.10)"
      : removed
        ? "rgba(240, 60, 60, 0.12)"
        : "transparent",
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
  userSelect: "none",
  flexShrink: 0,
} as const;

function gutterBackground(added: boolean, removed: boolean): string {
  if (added) return "rgba(0, 200, 80, 0.16)";
  if (removed) return "rgba(240, 60, 60, 0.18)";
  return "var(--code-gutter-bg)";
}

function GitDiffFile({ file, wide, fold, onExpandGap }: { file: SplitDiffFile; wide: SplitDiffFile | null; fold?: DiffFold; onExpandGap?: (gap: SplitDiffGap, row: HTMLElement) => void }) {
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
        onExpandContext={onExpandGap}
      />
    );
  }
  return <UnifiedGitDiffFile file={shown} language={language} onExpandContext={onExpandGap} />;
}

const SPLIT_GUTTER_CELL = { ...GUTTER_CELL, background: "var(--code-gutter-bg)" } as const;

function UnifiedGitDiffFile({ file, language, onExpandContext }: { file: SplitDiffFile; language: string; onExpandContext?: (gap: SplitDiffGap, row: HTMLElement) => void }) {
  const { t } = useI18n();
  const rows = useMemo(() => unifiedDiffLines(file), [file]);
  const plan = useMemo(() => buildDiffHighlightPlan(rows), [rows]);
  const highlighted = useHighlightedSegments(plan.segments, language, language !== "text");

  return (
    <>
      {rows.map((row, ri) => {
        if (row.type === "hunk") {
          return (
            <div
              key={ri}
              style={{
                padding: "2px 12px",
                borderTop: "1px solid var(--border)",
                borderBottom: "1px solid var(--border)",
                background: "var(--code-gutter-bg)",
                color: "var(--code-punctuation)",
                fontSize: 11,
                whiteSpace: "pre",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {row.text}
            </div>
          );
        }
        if (row.type === "gap") {
          const label = diffGapText(row.count, t);
          const gapStyle = {
            padding: "2px 12px",
            borderTop: "1px solid var(--border)",
            borderBottom: "1px solid var(--border)",
            background: "var(--code-gutter-bg)",
            color: "var(--code-punctuation)",
            fontSize: 11,
          } as const;
          if (!onExpandContext) {
            return (
              <div key={ri} style={gapStyle}>
                {label}
              </div>
            );
          }
          return (
            <button
              key={ri}
              type="button"
              onClick={(event) => onExpandContext(row, event.currentTarget)}
              title={t("diff.expandContext")}
              data-diff-gap={row.key}
              onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
              onMouseLeave={(event) => { event.currentTarget.style.background = gapStyle.background; }}
              style={{
                ...gapStyle,
                display: "block",
                width: "100%",
                border: "none",
                borderTop: gapStyle.borderTop,
                borderBottom: gapStyle.borderBottom,
                textAlign: "left",
                cursor: "pointer",
                font: "inherit",
                fontSize: 11,
              }}
            >
              {label}
            </button>
          );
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
            style={gitDiffLineStyle(added, removed)}
          >
            <span style={{ ...GUTTER_CELL, background: gutterBg }}>
              {row.oldLineNo ?? ""}
            </span>
            <span style={{ ...GUTTER_CELL, background: gutterBg }}>
              {row.newLineNo ?? ""}
            </span>
            <span
              style={{
                width: 16,
                minWidth: 16,
                color: added ? "#4ade80" : removed ? "#f87171" : "var(--code-punctuation)",
                userSelect: "none",
                textAlign: "center",
              }}
            >
              {added ? "+" : removed ? "-" : " "}
            </span>
            {html !== null ? (
              <span
                style={{ padding: "0 10px 0 0", color: "var(--code-fg)", whiteSpace: "pre" }}
                dangerouslySetInnerHTML={{ __html: html || "\u00a0" }}
              />
            ) : (
              <span style={{ padding: "0 10px 0 0", color: "var(--code-fg)", whiteSpace: "pre" }}>
                {row.text || "\u00a0"}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}

/** A compact unified diff for the Git tab, using the same parser as the file viewer. */
export function GitDiffView({ patch, emptyLabel, widePatch, fold, onExpandContext, loading, truncated, stats, pathLabel }: Props) {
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
      {files.map((file, fi) => {
        const label = fi === 0 && files.length === 1 && pathLabel
          ? pathLabel
          : fileLabel(file.oldPath, file.newPath);
        return (
          <div key={`${file.newPath ?? file.oldPath ?? "diff"}:${fi}`}>
            <div
              style={{
                position: "sticky",
                top: 0,
                zIndex: 1,
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "5px 12px",
                borderTop: fi ? "1px solid var(--border)" : undefined,
                borderBottom: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
              }}
              title={label}
            >
              <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {label}
              </span>
              {fi === 0 && stats && (
                <span style={{ flexShrink: 0, marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 10 }}>
                  <span style={{ color: "#3fb950" }}>+{stats.additions}</span>{" "}
                  <span style={{ color: "#f85149" }}>-{stats.deletions}</span>
                </span>
              )}
            </div>
            <GitDiffFile file={file} wide={wide?.[fi] ?? null} fold={fold} onExpandGap={onExpandContext} />
          </div>
        );
      })}
    </div>
  );
}