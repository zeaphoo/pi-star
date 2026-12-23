"use client";

import { useI18n } from "@/hooks/useI18n";
import type { PreviewPortScanState, PreviewSuggestion } from "@/lib/preview-port-candidates";

interface Props {
  suggestions: readonly PreviewSuggestion[];
  onOpen: (url: string) => void;
  /** When set, the section stays visible (with scan status and Rescan) even with no targets. */
  scanState?: PreviewPortScanState;
  onRescan?: () => void;
}

function statusTone(status: number): "ok" | "warn" | "error" {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "ok";
}

/**
 * The picker under a blank Web tab / preview empty state: printed URLs,
 * discovered HTTP ports and recent history, each one click to open.
 */
function RescanIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

export function PreviewSuggestionList({ suggestions, onOpen, scanState, onRescan }: Props) {
  const { t } = useI18n();
  if (suggestions.length === 0 && !scanState) return null;
  const status = scanState === "scanning"
    ? t("preview.scanning")
    : scanState === "error"
      ? t("preview.scanFailed")
      : t("preview.scanEmpty");
  return (
    <div className="preview-suggestions" data-scan-state={scanState}>
      <div className="preview-suggestions-head">
        <p className="preview-suggestions-title">{t("preview.detected")}</p>
        {onRescan && (
          <button
            type="button"
            className="preview-suggestions-rescan"
            onClick={onRescan}
            disabled={scanState === "scanning"}
            title={t("preview.rescan")}
          >
            <RescanIcon />
            {t("preview.rescan")}
          </button>
        )}
      </div>
      {suggestions.length === 0 ? (
        <p className="preview-suggestions-empty" role="status">{status}</p>
      ) : null}
      {suggestions.map((candidate) => (
        <button
          key={`${candidate.source}:${candidate.url}`}
          type="button"
          className="preview-suggestion"
          data-source={candidate.source}
          title={candidate.title}
          onClick={() => onOpen(candidate.url)}
        >
          <span className="preview-suggestion-url">{candidate.url}</span>
          {candidate.processName && (
            <span className="preview-suggestion-meta">{candidate.processName}</span>
          )}
          {candidate.status !== undefined && (
            <span
              className="preview-suggestion-status"
              data-tone={statusTone(candidate.status)}
            >
              {candidate.status}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
