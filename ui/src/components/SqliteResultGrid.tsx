"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/hooks/useI18n";
import {
  formatSqliteBytes,
  sqliteCellKind,
  sqliteCellText,
  type SqliteCellValue,
  type SqliteResult,
} from "@/lib/sqlite-types";
import {
  sqliteResultCsv,
  sqliteResultFilename,
  sqliteResultJson,
  sqliteResultTsv,
} from "@/lib/sqlite-export";

export interface SqliteColumnMeta {
  type: string;
  pk: boolean;
  fk: boolean;
}

export interface SqliteCellSelection {
  column: string;
  value: unknown;
  rowNumber: number;
  rowIndex: number;
  columnIndex: number;
  rowId?: unknown;
  row?: unknown[];
  source: "data" | "query";
}

function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function prettySqliteCellValue(value: unknown, fallback: string): string {
  if (typeof value !== "string") {
    if (value && typeof value === "object") {
      try { return JSON.stringify(value, null, 2); } catch { return fallback; }
    }
    return fallback;
  }
  const trimmed = value.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { return value; }
  }
  return value;
}

export function SqliteResultActions({ result, name }: { result: SqliteResult; name: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const copy = () => {
    void copyText(sqliteResultTsv(result)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="sqlite-result-actions">
      <button type="button" className="sqlite-action-button" onClick={copy}>
        {copied ? t("preview.sqlite.copied") : t("preview.sqlite.copy")}
      </button>
      <button
        type="button"
        className="sqlite-action-button"
        onClick={() => downloadText(
          sqliteResultFilename(name, "csv"),
          sqliteResultCsv(result),
          "text/csv;charset=utf-8",
        )}
        title={t("preview.sqlite.exportCsv")}
        aria-label={t("preview.sqlite.exportCsv")}
      >
        CSV
      </button>
      <button
        type="button"
        className="sqlite-action-button"
        onClick={() => downloadText(
          sqliteResultFilename(name, "json"),
          sqliteResultJson(result),
          "application/json;charset=utf-8",
        )}
        title={t("preview.sqlite.exportJson")}
        aria-label={t("preview.sqlite.exportJson")}
      >
        JSON
      </button>
    </div>
  );
}

export function SqliteColumnMenu({
  columns,
  hiddenColumns,
  onChange,
}: {
  columns: string[];
  hiddenColumns: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const { t } = useI18n();
  if (columns.length === 0) return null;
  return (
    <details className="sqlite-columns-menu">
      <summary className="sqlite-action-button">{t("preview.sqlite.columns")}</summary>
      <div className="sqlite-columns-popover">
        <button
          type="button"
          className="sqlite-columns-all"
          disabled={hiddenColumns.size === 0}
          onClick={() => onChange(new Set())}
        >
          {t("preview.sqlite.showAllColumns")}
        </button>
        <div className="sqlite-columns-list">
          {columns.map((column) => {
            const hidden = hiddenColumns.has(column);
            const onlyVisible = !hidden && columns.every((other) => other === column || hiddenColumns.has(other));
            return (
              <label key={column} className="sqlite-columns-item">
                <input
                  type="checkbox"
                  checked={!hidden}
                  disabled={onlyVisible}
                  onChange={() => {
                    const next = new Set(hiddenColumns);
                    if (hidden) next.delete(column);
                    else next.add(column);
                    onChange(next);
                  }}
                />
                <span className="sqlite-mono">{column}</span>
              </label>
            );
          })}
        </div>
      </div>
    </details>
  );
}

export function SqliteCellPanel({ cell, meta, connectionId, table, onClose }: {
  cell: SqliteCellSelection;
  meta?: SqliteColumnMeta;
  connectionId: string | null;
  table: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<"value" | "row" | null>(null);
  const [full, setFull] = useState<SqliteCellValue | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!connectionId || !table || cell.rowId === undefined || cell.rowId === null) {
      setFull(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    setFull(null);
    (async () => {
      try {
        const response = await apiFetch(`/api/sqlite/${connectionId}/cell`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ table, column: cell.column, rowid: cell.rowId }),
        });
        const body = await response.json().catch(() => null) as { cell?: SqliteCellValue; error?: string } | null;
        if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
        if (!cancelled) setFull(body?.cell ?? null);
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error && reason.message ? reason.message : t("preview.sqlite.loadValueFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [cell.column, cell.rowId, connectionId, table, t]);

  const kind = full?.kind ?? sqliteCellKind(cell.value);
  const fallback = sqliteCellText(cell.value);
  const text = full?.text != null
    ? prettySqliteCellValue(full.text, full.text)
    : kind === "blob"
      ? fallback
      : prettySqliteCellValue(cell.value, fallback);
  const imageSrc = full?.mime?.startsWith("image/") && full.base64
    ? `data:${full.mime};base64,${full.base64}`
    : null;
  const copyValue = full?.kind === "blob" ? (full.hex ?? fallback) : text;

  const copy = (target: "value" | "row") => {
    const value = target === "row"
      ? (cell.row ?? []).map((entry) => sqliteCellText(entry)).join("\t")
      : copyValue;
    void copyText(value).then(() => {
      setCopied(target);
      setTimeout(() => setCopied(null), 1500);
    });
  };

  return (
    <aside className="sqlite-cell-panel" aria-label={t("preview.sqlite.cellDetail")}>
      <div className="sqlite-cell-head">
        <div className="sqlite-cell-title">
          <span className="sqlite-cell-column">{cell.column}</span>
          <span className="sqlite-cell-row">#{cell.rowNumber}</span>
        </div>
        <button
          type="button"
          className="preview-icon-button"
          onClick={onClose}
          aria-label={t("i18n.close")}
          title={t("i18n.close")}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div className="sqlite-cell-meta">
        <span className="sqlite-cell-kind">{kind}</span>
        {meta?.type && <span className="sqlite-mono">{meta.type}</span>}
        {meta?.pk && <span className="sqlite-badge sqlite-badge-pk">PK</span>}
        {meta?.fk && <span className="sqlite-badge">FK</span>}
        {full?.size != null
          ? <span>{formatSqliteBytes(full.size)}</span>
          : <span>{t("preview.sqlite.characters", { count: text.length })}</span>}
      </div>
      <div className="sqlite-cell-actions">
        <button
          type="button"
          className="sqlite-action-button"
          onClick={() => copy("value")}
          title={t("preview.sqlite.copyValue")}
        >
          {copied === "value" ? t("preview.sqlite.copied") : t("preview.sqlite.copyValue")}
        </button>
        {cell.row && (
          <button
            type="button"
            className="sqlite-action-button"
            onClick={() => copy("row")}
            title={t("preview.sqlite.copyRow")}
          >
            {copied === "row" ? t("preview.sqlite.copied") : t("preview.sqlite.copyRow")}
          </button>
        )}
      </div>
      {error && <p className="sqlite-error">{error}</p>}
      {loading && <p className="sqlite-muted">{t("preview.sqlite.loadingValue")}</p>}
      {imageSrc && (
        <div className="sqlite-cell-image-wrap">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="sqlite-cell-image" src={imageSrc} alt={t("preview.sqlite.imagePreview")} />
        </div>
      )}
      {kind === "blob" && full?.hex && (
        <>
          <h5 className="sqlite-cell-section">{t("preview.sqlite.hexPreview")}</h5>
          <pre className="sqlite-cell-value sqlite-cell-hex">{full.hex}</pre>
        </>
      )}
      {!(kind === "blob" && full?.hex && !full.text) && (
        <pre className="sqlite-cell-value">{text}</pre>
      )}
      {full?.truncated && <p className="sqlite-muted">{t("preview.sqlite.valueTruncated")}</p>}
    </aside>
  );
}

export function ResultGrid({
  result,
  order,
  onSort,
  columnMeta,
  rowOffset = 0,
  selectedCell,
  onSelectCell,
  hiddenColumns,
  columnWidths,
  onResizeColumn,
  stickyFirst = false,
}: {
  result: SqliteResult;
  order?: { column: string; desc: boolean } | null;
  onSort?: (column: string) => void;
  columnMeta?: Map<string, SqliteColumnMeta>;
  rowOffset?: number;
  selectedCell?: { row: number; column: number } | null;
  onSelectCell?: (cell: Omit<SqliteCellSelection, "source">) => void;
  hiddenColumns?: Set<string>;
  columnWidths?: Record<string, number>;
  onResizeColumn?: (column: string, event: React.PointerEvent<HTMLSpanElement>) => void;
  stickyFirst?: boolean;
}) {
  const visible = result.columns
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => !hiddenColumns?.has(name));
  const columns = visible.length > 0 ? visible : result.columns.map((name, index) => ({ name, index }));

  if (result.columns.length === 0) return null;

  const selectCell = (rowIndex: number, columnIndex: number) => {
    if (!onSelectCell) return;
    const row = result.rows[rowIndex];
    if (!row) return;
    onSelectCell({
      column: result.columns[columnIndex],
      value: row[columnIndex],
      rowNumber: rowOffset + rowIndex + 1,
      rowIndex,
      columnIndex,
      rowId: result.rowIds?.[rowIndex],
      row,
    });
  };

  const moveSelection = (rowDelta: number, columnDelta: number) => {
    if (!onSelectCell || result.rows.length === 0) return;
    const currentColumn = selectedCell?.column ?? columns[0].index;
    const position = columns.findIndex((column) => column.index === currentColumn);
    const nextPosition = Math.min(columns.length - 1, Math.max(0, (position < 0 ? 0 : position) + columnDelta));
    const nextRow = Math.min(result.rows.length - 1, Math.max(0, (selectedCell?.row ?? 0) + rowDelta));
    selectCell(nextRow, columns[nextPosition].index);
  };

  return (
    <div
      className="sqlite-grid-wrap"
      tabIndex={onSelectCell ? 0 : undefined}
      onKeyDown={(event) => {
        if (!onSelectCell) return;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c" && selectedCell) {
          const value = result.rows[selectedCell.row]?.[selectedCell.column];
          if (value !== undefined) {
            event.preventDefault();
            void copyText(sqliteCellText(value));
          }
          return;
        }
        const moves: Record<string, [number, number]> = {
          ArrowUp: [-1, 0],
          ArrowDown: [1, 0],
          ArrowLeft: [0, -1],
          ArrowRight: [0, 1],
        };
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        moveSelection(move[0], move[1]);
      }}
    >
      <table className="sqlite-grid">
        <colgroup>
          <col style={{ width: 44 }} />
          {columns.map(({ name, index }) => (
            <col
              key={`${name}-${index}`}
              style={columnWidths?.[name] ? { width: `${columnWidths[name]}px` } : undefined}
            />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="sqlite-row-number" aria-label="#">#</th>
            {columns.map(({ name, index: columnIndex }, visibleIndex) => {
              const meta = columnMeta?.get(name);
              return (
                <th key={`${name}-${columnIndex}`} data-sticky={stickyFirst && visibleIndex === 0 ? "true" : undefined}>
                  {onSort ? (
                    <button type="button" className="sqlite-th" onClick={() => onSort(name)}>
                      <span className="sqlite-th-name">
                        {name}
                        {meta?.type && <span className="sqlite-col-type">{meta.type}</span>}
                        {meta?.pk && <span className="sqlite-badge sqlite-badge-pk">PK</span>}
                        {meta?.fk && <span className="sqlite-badge">FK</span>}
                      </span>
                      <span className="sqlite-sort" aria-hidden="true">
                        {order?.column === name ? (order.desc ? "↓" : "↑") : ""}
                      </span>
                    </button>
                  ) : (
                    <span className="sqlite-th sqlite-th-static">
                      <span className="sqlite-th-name">{name}</span>
                    </span>
                  )}
                  {onResizeColumn && (
                    <span
                      className="sqlite-col-resizer"
                      role="separator"
                      aria-orientation="vertical"
                      onPointerDown={(event) => onResizeColumn(name, event)}
                    />
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              <td className="sqlite-row-number">{rowOffset + rowIndex + 1}</td>
              {columns.map(({ name, index: cellIndex }, visibleIndex) => {
                const cell = row[cellIndex];
                const kind = sqliteCellKind(cell);
                const text = sqliteCellText(cell);
                const selected = selectedCell?.row === rowIndex && selectedCell.column === cellIndex;
                return (
                  <td
                    key={cellIndex}
                    data-kind={kind}
                    data-sticky={stickyFirst && visibleIndex === 0 ? "true" : undefined}
                    data-clickable={onSelectCell ? "true" : undefined}
                    data-selected={selected ? "true" : undefined}
                    title={text.length > 80 ? undefined : text}
                    onClick={onSelectCell
                      ? (event) => {
                          event.currentTarget.closest<HTMLElement>(".sqlite-grid-wrap")?.focus({ preventScroll: true });
                          selectCell(rowIndex, cellIndex);
                        }
                      : undefined}
                  >
                    {text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
