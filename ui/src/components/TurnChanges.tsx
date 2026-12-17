"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getFileName } from "@/lib/file-paths";
import { fileStatusMessageKey } from "@/lib/file-status";
import type { CheckpointDiffSource, GitFileStatus } from "@/lib/git-types";
import type { WrittenFile } from "@/lib/turn-written-files";
import { FileIcon } from "./FileIcons";
import { prefetchCheckpointDiff } from "./FileViewer";
import { FileStatusIcon } from "./FileStatusIcon";
import { TurnFilesBlock } from "./TurnFiles";
import { TurnWrittenFiles } from "./TurnWrittenFiles";

const cache = new Map<string, GitFileStatus[]>();
const MAX_CHIPS = 12;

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
  // A settled status response is authoritative: an empty list means every
  // change was filtered (for example a build output), so the written-file
  // fallback must not bring it back.
  if (!files || files.length === 0) {
    return null;
  }

  const shown = expanded ? files : files.slice(0, MAX_CHIPS);
  return (
    <TurnFilesBlock count={files.length} onOpenArtifacts={onOpenArtifacts}>
      {shown.map((file) => {
        const name = getFileName(file.filePath);
        return (
          <button
            key={`${file.filePath}:${file.status}`}
            type="button"
            title={file.originalPath && file.originalPath !== file.filePath
              ? `${file.originalPath} → ${file.filePath}`
              : file.filePath}
            onClick={() => onOpenTurnFile?.(file.filePath, { sessionId, oid })}
            onMouseEnter={() => prefetchCheckpointDiff(sessionId, oid, file.filePath)}
            onFocus={() => prefetchCheckpointDiff(sessionId, oid, file.filePath)}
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
            <FileStatusIcon status={file.status} size={13} title={t(fileStatusMessageKey(file.status))} />
            <FileIcon name={name} size={12} />
            <span>{name}</span>
          </button>
        );
      })}
      {files.length > MAX_CHIPS && (
        // Long turns can change dozens of files: the list starts folded and the
        // same control folds it again, instead of expanding with no way back.
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          style={{ border: "none", background: "none", color: "var(--text-muted)", fontSize: 11, cursor: "pointer", padding: "2px 4px" }}
        >
          {expanded ? t("i18n.collapse") : t("chat.moreFiles", { count: files.length - MAX_CHIPS })}
        </button>
      )}
    </TurnFilesBlock>
  );
}
