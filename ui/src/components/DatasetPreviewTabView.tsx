"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { formatSqliteBytes } from "@/lib/sqlite-types";
import type { DatasetPreviewTab } from "@/lib/preview-workspace";
import { fetchDatasetFiles, type DatasetFile } from "@/lib/dataset-types";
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
    onChange({ ...tab, source, title: baseName(source) });
  };

  if (!tab.source) {
    return (
      <div className="sqlite-picker dataset-picker">
        <h3 className="sqlite-picker-title">{t("preview.dataset.choose")}</h3>
        <p className="sqlite-picker-hint">{t("preview.dataset.discovered")}</p>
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
        {filesError && <p className="sqlite-error">{filesError}</p>}
      </div>
    );
  }

  return (
    <div className="dataset-tab-view">
      <div className="preview-bar dataset-tab-bar">
        <span className="sqlite-label" title={tab.source}>{tab.title || baseName(tab.source)}</span>
        <span className="sqlite-path-label" title={tab.source}>{tab.source}</span>
        <button
          type="button"
          className="sqlite-bar-button"
          onClick={() => onChange({ ...tab, source: "", title: "" })}
          title={t("preview.dataset.changeFile")}
        >
          {t("preview.dataset.changeFile")}
        </button>
      </div>
      <DatasetViewer
        root={root}
        path={tab.source}
        active={active}
        initialHeader={tab.header ?? true}
        onHeaderChange={(header) => onChange({ ...tab, header })}
        initialView={tab.view}
        onViewChange={(view) => onChange({ ...tab, view })}
      />
    </div>
  );
}
