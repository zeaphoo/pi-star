"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getFileName } from "@/lib/file-paths";
import type { CheckpointDiffSource, GitFileStatus } from "@/lib/git-types";
import type { WrittenFile } from "@/lib/turn-written-files";
import { FileIcon } from "./FileIcons";
import { TurnFilesBlock } from "./TurnFiles";
import { TurnWrittenFiles } from "./TurnWrittenFiles";

const cache = new Map<string, GitFileStatus[]>();
const MAX_CHIPS = 12;

const STATUS_COLOR: Record<string, string> = {
  added: "var(--success)",
  deleted: "var(--danger)",
  renamed: "var(--accent)",
  conflict: "var(--warning)",
};

/**
 * The files a turn changed, from fodelta. While the TurnChanges request is in
 * flight (or if it fails), the existing written-file list is shown; that list
 * only covers write/edit/apply_patch and is deliberately a fallback.
 */
export function TurnChanges({
  sessionId,
  oid,
  fallbackFiles,
  missingPaths,
  onOpenTurnFile,
  onOpenArtifacts,
}: {
  sessionId: string;
  oid: string;
  fallbackFiles?: WrittenFile[];
  missingPaths?: ReadonlySet<string>;
  onOpenTurnFile?: (filePath: string, source: CheckpointDiffSource) => void;
  onOpenArtifacts?: () => void;
}) {
  const { t } = useI18n();
  const key = `${sessionId}:${oid}`;
  const [files, setFiles] = useState<GitFileStatus[] | null>(cache.get(key) ?? null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (cache.has(key)) {
      setFiles(cache.get(key) ?? []);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setFiles(null);
    setFailed(false);
    const params = new URLSearchParams({ rev: oid });
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/status?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ files?: GitFileStatus[] }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        const next = data.files ?? [];
        cache.set(key, next);
        setFiles(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [key, oid, sessionId]);

  if ((files === null && !failed) || (failed && fallbackFiles && fallbackFiles.length > 0)) {
    return <TurnWrittenFiles files={fallbackFiles ?? []} missingPaths={missingPaths} onOpenFile={(filePath) => onOpenTurnFile?.(filePath, { sessionId, oid })} onOpenArtifacts={onOpenArtifacts} />;
  }
  if (!files || files.length === 0) {
    if (fallbackFiles && fallbackFiles.length > 0) {
      return <TurnWrittenFiles files={fallbackFiles} missingPaths={missingPaths} onOpenFile={(filePath) => onOpenTurnFile?.(filePath, { sessionId, oid })} onOpenArtifacts={onOpenArtifacts} />;
    }
    return null;
  }

  const shown = expanded ? files : files.slice(0, MAX_CHIPS);
  return (
    <TurnFilesBlock count={files.length} onOpenArtifacts={onOpenArtifacts}>
      {shown.map((file) => {
        const name = getFileName(file.filePath);
        const color = STATUS_COLOR[file.status] ?? "var(--warning)";
        return (
          <button
            key={`${file.filePath}:${file.status}`}
            type="button"
            title={file.originalPath && file.originalPath !== file.filePath
              ? `${file.originalPath} → ${file.filePath}`
              : file.filePath}
            onClick={() => onOpenTurnFile?.(file.filePath, { sessionId, oid })}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              padding: "2px 8px",
              fontSize: 12,
              fontFamily: "var(--font-mono)",
              color: "var(--text)",
              background: "var(--bg-subtle)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              cursor: "pointer",
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: color, flexShrink: 0 }} aria-hidden="true" />
            <FileIcon name={name} size={12} />
            <span>{name}</span>
            <span style={{ color, fontSize: 10 }}>{file.code}</span>
          </button>
        );
      })}
      {!expanded && files.length > shown.length && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          style={{ border: "none", background: "none", color: "var(--text-muted)", fontSize: 11, cursor: "pointer", padding: "2px 4px" }}
        >
          {t("chat.moreFiles", { count: files.length - shown.length })}
        </button>
      )}
    </TurnFilesBlock>
  );
}
