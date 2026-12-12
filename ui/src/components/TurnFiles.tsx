"use client";

import type { ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * The block a turn's changed files sit in. It closes the answer with a labelled
 * group and, when the transcript can open it, a shortcut to the artifacts pane,
 * so a finished turn's output reads as a section rather than stray chips.
 */
export function TurnFilesBlock({
  count,
  onOpenArtifacts,
  children,
}: {
  count: number;
  onOpenArtifacts?: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section
      aria-label={t("chat.filesWritten")}
      style={{
        marginTop: 10,
        paddingTop: 8,
        borderTop: "1px solid var(--border)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
        <span style={{ color: "var(--text-muted)", fontSize: 11, fontWeight: 600 }}>
          {t("chat.filesWritten")}
        </span>
        <span style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 10 }}>
          {count}
        </span>
        {onOpenArtifacts && (
          <button
            type="button"
            onClick={onOpenArtifacts}
            title={t("artifacts.show")}
            style={{
              marginLeft: "auto",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              padding: "1px 4px",
              border: "none",
              borderRadius: 4,
              background: "none",
              color: "var(--accent)",
              cursor: "pointer",
              fontSize: 11,
            }}
            onMouseEnter={(event) => { event.currentTarget.style.background = "var(--bg-hover)"; }}
            onMouseLeave={(event) => { event.currentTarget.style.background = "none"; }}
          >
            {t("artifacts.title")}
            <svg
              width="10"
              height="10"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
        {children}
      </div>
    </section>
  );
}
