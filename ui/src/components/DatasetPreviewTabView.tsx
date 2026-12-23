"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatSqliteBytes } from "@/lib/sqlite-types";
import type { DatasetPreviewTab } from "@/lib/preview-workspace";
import { datasetFormatForPath, fetchDatasetFiles, isJsonDocumentFormat, type DatasetFile } from "@/lib/dataset-types";
import { DatasetViewer } from "./DatasetViewer";

interface Props {
  root: string;
  tab: DatasetPreviewTab;
  active?: boolean;
  onChange: (next: DatasetPreviewTab) => void;
}

function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

/** One preview-workspace data tab: pick a project file, then share DatasetViewer. */
export function DatasetPreviewTabView({ root, tab, active = true, onChange }: Props) {
  const { t } = useI18n();
  const [files, setFiles] = useState<DatasetFile[] | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState("");

  useEffect(() => {
    if (tab.source) return;
    const controller = new AbortController();
    setFiles(null);
    setFilesError(null);
    fetchDatasetFiles(root, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setFiles(next);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setFiles([]);
        setFilesError(error instanceof Error ? error.message : t("preview.dataset.loadFailed"));
      });
    return () => controller.abort();
  }, [root, tab.source, t]);

  const choose = (path: string) => {
    const source = path.trim();
    if (!source) return;
    const format = datasetFormatForPath(source);
    const view = format && isJsonDocumentFormat(format) ? "tree" : "table";
    onChange({ ...tab, source, title: baseName(source), view });
  };

  if (!tab.source) {
    return (
      <div className="sqlite-picker dataset-picker">
        <div className="dataset-picker-head">
          <h3 className="sqlite-picker-title">{t("preview.dataset.choose")}</h3>
          <p className="sqlite-picker-hint">{t("preview.dataset.discovered")}</p>
        </div>
        <div className="dataset-picker-list">
          {files === null ? (
            <p className="sqlite-muted">{t("preview.loading")}</p>
          ) : files.length === 0 ? (
            <p className="sqlite-muted">{t("preview.dataset.none")}</p>
          ) : (
            <ul className="sqlite-file-list">
              {files.map((file) => (
                <li key={file.path}>
                  <button type="button" className="sqlite-file" onClick={() => choose(file.path)}>
                    <span className="sqlite-file-name">{file.path}</span>
                    <span className="sqlite-file-size">{file.format} · {formatSqliteBytes(file.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="dataset-picker-foot">
          {filesError && <p className="sqlite-error">{filesError}</p>}
          <form
            className="sqlite-path-form"
            onSubmit={(event) => {
              event.preventDefault();
              choose(pathDraft);
            }}
          >
            <input
              className="preview-url"
              type="text"
              spellCheck={false}
              aria-label={t("preview.dataset.path")}
              placeholder="data/orders.csv or config/app.json5"
              value={pathDraft}
              onChange={(event) => setPathDraft(event.target.value)}
            />
            <button type="submit" className="preview-open" disabled={!pathDraft.trim()}>
              {t("preview.dataset.open")}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="dataset-tab-view">
      <DatasetViewer
        root={root}
        path={tab.source}
        active={active}
        initialHeader={tab.header ?? true}
        onHeaderChange={(header) => onChange({ ...tab, header })}
        initialView={tab.view}
        onViewChange={(view) => onChange({ ...tab, view })}
        onChangeFile={() => onChange({ ...tab, source: "", title: "" })}
      />
    </div>
  );
}
