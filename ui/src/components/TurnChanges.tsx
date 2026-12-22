"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getFileName } from "@/lib/file-paths";
import { fileStatusMessageKey } from "@/lib/file-status";
import type { CheckpointDiffSource, CheckpointFileChange } from "@/lib/git-types";
import type { WrittenFile } from "@/lib/turn-written-files";
import { FileIcon } from "./FileIcons";
import { prefetchCheckpointDiff } from "./FileViewer";
import { FileStatusIcon } from "./FileStatusIcon";
import { TurnFilesBlock } from "./TurnFiles";
import { TurnWrittenFiles } from "./TurnWrittenFiles";

const cache = new Map<string, readonly CheckpointFileChange[]>();
const MAX_CHIPS = 12;

export interface TurnCheckpointView extends CheckpointDiffSource {
  /** Changed files embedded in this turn's checkpoint record, when present. */
  files?: readonly CheckpointFileChange[] | null;
}

/**
 * A turn's changed files: the checkpoint's list when already recorded, or the
 * written-file fallback while it is unknown. Rendered independently of a final
 * answer so a turn that ends without one still shows its artifacts.
 */
export function TurnArtifacts({
  checkpoint,
  writtenFiles,
  missingPaths,
  onOpenFile,
  onOpenTurnFile,
  onOpenArtifacts,
}: {
  checkpoint?: TurnCheckpointView;
  writtenFiles?: WrittenFile[];
  missingPaths?: ReadonlySet<string>;
  onOpenFile?: (filePath: string) => void;
  onOpenTurnFile?: (filePath: string, source: CheckpointDiffSource) => void;
  onOpenArtifacts?: () => void;
}) {
  if (checkpoint) {
    return (
      <TurnChanges
        sessionId={checkpoint.sessionId}
        oid={checkpoint.oid}
        files={checkpoint.files}
        fallbackFiles={writtenFiles}
        missingPaths={missingPaths}
        onOpenTurnFile={onOpenTurnFile}
        onOpenArtifacts={onOpenArtifacts}
      />
    );
  }
  if (writtenFiles && writtenFiles.length > 0) {
    return (
      <TurnWrittenFiles
        files={writtenFiles}
        missingPaths={missingPaths}
        onOpenFile={onOpenFile}
        onOpenArtifacts={onOpenArtifacts}
      />
    );
  }
  return null;
}

/**
 * The files a turn changed, from fodelta. Newer checkpoint records carry their
 * changed-file list, so the committed turn renders immediately; older records
 * without `files` fall back to the status request. While the list is unknown the
 * written-file fallback is shown (write/edit/apply_patch only).
 */
export function TurnChanges({
  sessionId,
  oid,
  files: embeddedFiles,
  fallbackFiles,
  missingPaths,
  onOpenTurnFile,
  onOpenArtifacts,
}: {
  sessionId: string;
  oid: string;
  /** The checkpoint record's embedded changed files, when it has them. */
  files?: readonly CheckpointFileChange[] | null;
  fallbackFiles?: WrittenFile[];
  missingPaths?: ReadonlySet<string>;
  onOpenTurnFile?: (filePath: string, source: CheckpointDiffSource) => void;
  onOpenArtifacts?: () => void;
}) {
  const { t } = useI18n();
  const key = `${sessionId}:${oid}`;
  const provided = Array.isArray(embeddedFiles) ? embeddedFiles : null;
  const [loadedFiles, setLoadedFiles] = useState<readonly CheckpointFileChange[] | null>(
    () => provided ?? cache.get(key) ?? null,
  );
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (provided) {
      cache.set(key, provided);
      setLoadedFiles(provided);
      return;
    }
    if (cache.has(key)) {
      setLoadedFiles(cache.get(key) ?? []);
      return;
    }
    const controller = new AbortController();
    setLoadedFiles(null);
    const params = new URLSearchParams({ rev: oid });
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints/status?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ files?: CheckpointFileChange[] }>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        const next = data.files ?? [];
        cache.set(key, next);
        setLoadedFiles(next);
      })
      .catch(() => {
        // The written-file fallback stays; an old record that cannot be read
        // must not break the answer.
      });
    return () => controller.abort();
  }, [key, oid, sessionId, provided]);

  const files = provided ?? loadedFiles;
  if (files === null) {
    return <TurnWrittenFiles files={fallbackFiles ?? []} missingPaths={missingPaths} onOpenFile={(filePath) => onOpenTurnFile?.(filePath, { sessionId, oid })} onOpenArtifacts={onOpenArtifacts} />;
  }
  // A settled list is authoritative: an empty list means every change was
  // filtered (for example a build output), so the written-file fallback must
  // not bring it back.
  if (files.length === 0) {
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
