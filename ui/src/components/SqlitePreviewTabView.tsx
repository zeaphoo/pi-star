"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/messages/en";
import {
  sqliteCellKind,
  sqliteCellText,
  sqliteTables,
  sqliteViews,
  formatSqliteBytes,
  type SqliteConnection,
  type SqliteFile,
  type SqliteObject,
  type SqliteResult,
  type SqliteSchema,
} from "@/lib/sqlite-types";
import type { SqlitePreviewTab } from "@/lib/preview-workspace";

interface Props {
  root: string;
  tab: SqlitePreviewTab;
  isMobile: boolean;
  onChange: (next: SqlitePreviewTab) => void;
}

const PAGE_LIMIT = 100;

const PAGE_LABEL: Record<SqlitePreviewTab["view"], MessageKey> = {
  data: "preview.sqlite.page.data",
  schema: "preview.sqlite.page.schema",
  query: "preview.sqlite.page.query",
};

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init);
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body as T;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function ReloadIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-3.5-7.1" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

/**
 * One read-only SQLite tab: choose a file, then walk its tables.
 *
 * The server does the reading (`crate::db`): the connection is opened read-only,
 * a statement must be one read, and a result is bounded by rows, bytes and time.
 * This view only names a file, shows what came back, and never holds the SQL for
 * a write it could send.
 */
export function SqlitePreviewTabView({ root, tab, isMobile, onChange }: Props) {
  const { t } = useI18n();
  const [files, setFiles] = useState<SqliteFile[] | null>(null);
  const [connection, setConnection] = useState<SqliteConnection | null>(null);
  const [schema, setSchema] = useState<SqliteSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<SqliteResult | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [order, setOrder] = useState<{ column: string; desc: boolean } | null>(null);
  const [queryText, setQueryText] = useState(tab.query ?? "");
  const [queryResult, setQueryResult] = useState<SqliteResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  // The picker's list: only while the tab has no SQLite file.
  useEffect(() => {
    if (tab.source) return;
    let cancelled = false;
    (async () => {
      try {
        const query = new URLSearchParams({ cwd: root });
        const body = await apiJson<{ files: SqliteFile[] }>(`/api/sqlite/files?${query.toString()}`);
        if (!cancelled) setFiles(body.files);
      } catch (reason) {
        if (!cancelled) {
          setFiles([]);
          setError(message(reason, t("preview.sqlite.loadFailed")));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [tab.source, root, reloadKey]);

  // Register the file and prove it is a SQLite database.
  useEffect(() => {
    if (!tab.source) {
      setConnection(null);
      setSchema(null);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError(null);
    (async () => {
      try {
        const body = await apiJson<{ connection: SqliteConnection }>("/api/sqlite/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: root, path: tab.source }),
        });
        if (!cancelled) setConnection(body.connection);
      } catch (reason) {
        if (!cancelled) {
          setConnection(null);
          setSchema(null);
          setError(message(reason, t("preview.sqlite.openFailed")));
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [tab.source, root, reloadKey]);

  // The object tree is the schema; everything on the right reads from it.
  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    (async () => {
      try {
        const body = await apiJson<{ schema: SqliteSchema }>(`/api/sqlite/${connection.id}/schema`);
        if (!cancelled) setSchema(body.schema);
      } catch (reason) {
        if (!cancelled) {
          setSchema(null);
          setError(message(reason, t("preview.sqlite.loadFailed")));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [connection, reloadKey]);

  // A SQLite file with no selection opens on its first table rather than an
  // empty grid; a selection that disappeared (a dropped table) falls back the
  // same way.
  useEffect(() => {
    if (!schema) return;
    if (tab.table && schema.objects.some((object) => object.name === tab.table)) return;
    const first = sqliteTables(schema)[0] ?? schema.objects[0];
    if (first) onChange({ ...tab, table: first.name });
  }, [schema, tab.table]);

  useEffect(() => {
    if (!connection || tab.view !== "data" || !tab.table) {
      setRows(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      table: tab.table,
      limit: String(PAGE_LIMIT),
      offset: String(offset),
    });
    if (order) {
      params.set("order", order.column);
      params.set("dir", order.desc ? "desc" : "asc");
    }
    setBusy(true);
    setRowsError(null);
    (async () => {
      try {
        const body = await apiJson<{ result: SqliteResult }>(
          `/api/sqlite/${connection.id}/rows?${params.toString()}`,
        );
        if (!cancelled) setRows(body.result);
      } catch (reason) {
        if (!cancelled) {
          setRows(null);
          setRowsError(message(reason, t("preview.sqlite.loadFailed")));
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [connection, tab.view, tab.table, offset, order, reloadKey]);

  const openSqlite = useCallback((requested: string) => {
    const trimmed = requested.trim();
    if (!trimmed) return;
    const label = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
    setError(null);
    setRows(null);
    setOffset(0);
    setOrder(null);
    onChange({ ...tab, source: trimmed, title: label, table: undefined });
  }, [onChange, tab]);

  const selectObject = useCallback((name: string) => {
    setOffset(0);
    setOrder(null);
    onChange({ ...tab, table: name, view: "data" });
  }, [onChange, tab]);

  const toggleSort = useCallback((column: string) => {
    setOffset(0);
    setOrder((previous) => previous?.column === column
      ? { column, desc: !previous.desc }
      : { column, desc: false });
  }, []);

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const runQuery = useCallback(async () => {
    if (!connection || !queryText.trim()) return;
    const sql = queryText.trim();
    setBusy(true);
    setQueryError(null);
    try {
      const body = await apiJson<{ result: SqliteResult }>(`/api/sqlite/${connection.id}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, limit: 200 }),
      });
      setQueryResult(body.result);
      // Remember the statement, but only once it ran: typing is not persisted.
      onChange({ ...tab, query: sql });
    } catch (reason) {
      setQueryResult(null);
      setQueryError(message(reason, t("preview.sqlite.queryFailed")));
    } finally {
      setBusy(false);
    }
  }, [connection, onChange, queryText, tab, t]);

  if (!tab.source) {
    return (
      <div className="sqlite-picker">
        <h3 className="sqlite-picker-title">{t("preview.sqlite.choose")}</h3>
        <p className="sqlite-picker-hint">{t("preview.sqlite.discovered")}</p>
        {files === null ? (
          <p className="sqlite-muted">{t("preview.loading")}</p>
        ) : files.length === 0 ? (
          <p className="sqlite-muted">{t("preview.sqlite.none")}</p>
        ) : (
          <ul className="sqlite-file-list">
            {files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  className="sqlite-file"
                  onClick={() => openSqlite(file.path)}
                >
                  <span className="sqlite-file-name">{file.path}</span>
                  <span className="sqlite-file-size">{formatSqliteBytes(file.size)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="sqlite-path-form"
          onSubmit={(event) => {
            event.preventDefault();
            openSqlite(pathDraft);
          }}
        >
          <input
            className="preview-url"
            type="text"
            spellCheck={false}
            aria-label={t("preview.sqlite.path")}
            placeholder="data/dev.db"
            value={pathDraft}
            onChange={(event) => setPathDraft(event.target.value)}
          />
          <button type="submit" className="preview-open" disabled={!pathDraft.trim()}>
            {t("preview.sqlite.open")}
          </button>
        </form>
        {error && <p className="sqlite-error">{error}</p>}
        {busy && <p className="sqlite-muted">{t("preview.loading")}</p>}
      </div>
    );
  }

  const objects = schema?.objects ?? [];
  const tables = sqliteTables(schema);
  const views = sqliteViews(schema);
  const selected = objects.find((object) => object.name === tab.table) ?? null;
  const range = rows && rows.rows.length > 0
    ? `${offset + 1}–${offset + rows.rows.length}`
    : "0";

  return (
    <div className="sqlite-view">
      <div className="preview-bar sqlite-bar">
        <span className="sqlite-label" title={connection?.path ?? tab.source}>
          {connection?.label ?? (tab.title || tab.source)}
        </span>
        {!isMobile && <span className="sqlite-path-label" title={tab.source}>{tab.source}</span>}
        <div className="sqlite-pages" role="tablist" aria-label={t("preview.sqlite.pages")}>
          {(["data", "schema", "query"] as const).map((page) => (
            <button
              key={page}
              type="button"
              role="tab"
              aria-selected={tab.view === page}
              className="sqlite-page-button"
              onClick={() => onChange({ ...tab, view: page })}
            >
              {t(PAGE_LABEL[page])}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="preview-icon-button"
          onClick={refresh}
          aria-label={t("preview.reload")}
          title={t("preview.reload")}
        >
          <ReloadIcon />
        </button>
      </div>

      <div className="sqlite-body">
        <div className="sqlite-tree" aria-label={t("preview.sqlite.tables")}>
          {objects.length === 0 ? (
            <p className="sqlite-muted sqlite-tree-empty">{busy ? t("preview.loading") : t("preview.sqlite.noObjects")}</p>
          ) : (
            <>
              {tables.length > 0 && <p className="sqlite-tree-group">{t("preview.sqlite.tables")}</p>}
              {tables.map((object) => (
                <button
                  key={object.name}
                  type="button"
                  className="sqlite-tree-item"
                  data-active={object.name === tab.table ? "true" : undefined}
                  title={object.name}
                  onClick={() => selectObject(object.name)}
                >
                  {object.name}
                </button>
              ))}
              {views.length > 0 && <p className="sqlite-tree-group">{t("preview.sqlite.views")}</p>}
              {views.map((object) => (
                <button
                  key={object.name}
                  type="button"
                  className="sqlite-tree-item"
                  data-active={object.name === tab.table ? "true" : undefined}
                  data-view="true"
                  title={object.name}
                  onClick={() => selectObject(object.name)}
                >
                  {object.name}
                </button>
              ))}
            </>
          )}
        </div>

        <div className="sqlite-main">
          {error && <p className="sqlite-error">{error}</p>}

          {tab.view === "data" && (
            <>
              <div className="sqlite-table-head">
                <span className="sqlite-table-name">{selected?.name ?? t("preview.sqlite.noObjects")}</span>
                {rows && <span className="sqlite-muted">{range}</span>}
              </div>
              {rowsError && <p className="sqlite-error">{rowsError}</p>}
              {rows ? (
                <>
                  <ResultGrid result={rows} order={order} onSort={toggleSort} />
                  {rows.rows.length === 0 && <p className="sqlite-muted">{t("preview.sqlite.empty")}</p>}
                  <div className="sqlite-pager">
                    <button
                      type="button"
                      className="sqlite-pager-button"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}
                    >
                      {t("preview.sqlite.prev")}
                    </button>
                    <button
                      type="button"
                      className="sqlite-pager-button"
                      disabled={!rows.truncated}
                      onClick={() => setOffset(offset + PAGE_LIMIT)}
                    >
                      {t("preview.sqlite.next")}
                    </button>
                    {rows.truncated && <span className="sqlite-muted">{t("preview.sqlite.truncated")}</span>}
                  </div>
                </>
              ) : busy ? (
                <p className="sqlite-muted">{t("preview.loading")}</p>
              ) : null}
            </>
          )}

          {tab.view === "schema" && (
            selected
              ? <SchemaPane object={selected} />
              : <p className="sqlite-muted">{t("preview.sqlite.noObjects")}</p>
          )}

          {tab.view === "query" && (
            <div className="sqlite-query">
              <textarea
                className="sqlite-query-input"
                spellCheck={false}
                aria-label={t("preview.sqlite.page.query")}
                placeholder={t("preview.sqlite.queryPlaceholder")}
                value={queryText}
                onChange={(event) => setQueryText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void runQuery();
                  }
                }}
              />
              <div className="sqlite-query-actions">
                <button
                  type="button"
                  className="preview-open"
                  onClick={() => void runQuery()}
                  disabled={!queryText.trim() || busy}
                >
                  {t("preview.sqlite.run")}
                </button>
                {queryResult && <span className="sqlite-muted">{queryResult.ms} ms</span>}
                {queryResult?.truncated && <span className="sqlite-muted">{t("preview.sqlite.truncated")}</span>}
              </div>
              {queryError && <p className="sqlite-error">{queryError}</p>}
              {queryResult && <ResultGrid result={queryResult} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ResultGrid({
  result,
  order,
  onSort,
}: {
  result: SqliteResult;
  order?: { column: string; desc: boolean } | null;
  onSort?: (column: string) => void;
}) {
  if (result.columns.length === 0) return null;
  return (
    <div className="sqlite-grid-wrap">
      <table className="sqlite-grid">
        <thead>
          <tr>
            {result.columns.map((column, index) => (
              <th key={`${column}-${index}`}>
                {onSort ? (
                  <button type="button" className="sqlite-th" onClick={() => onSort(column)}>
                    {column}
                    <span className="sqlite-sort" aria-hidden="true">
                      {order?.column === column ? (order.desc ? "↓" : "↑") : ""}
                    </span>
                  </button>
                ) : column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {result.columns.map((_, cellIndex) => {
                const cell = row[cellIndex];
                const kind = sqliteCellKind(cell);
                const text = sqliteCellText(cell);
                return (
                  <td key={cellIndex} data-kind={kind} title={text.length > 80 ? undefined : text}>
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

function SchemaPane({ object }: { object: SqliteObject }) {
  const { t } = useI18n();
  return (
    <div className="sqlite-schema">
      <h4 className="sqlite-schema-title">{object.name}</h4>
      <table className="sqlite-schema-table">
        <thead>
          <tr>
            <th>{t("preview.sqlite.column")}</th>
            <th>{t("preview.sqlite.type")}</th>
            <th>{t("preview.sqlite.nullable")}</th>
            <th>{t("preview.sqlite.pk")}</th>
            <th>{t("preview.sqlite.default")}</th>
          </tr>
        </thead>
        <tbody>
          {object.columns.map((column) => (
            <tr key={column.name}>
              <td className="sqlite-mono">{column.name}</td>
              <td className="sqlite-mono">{column.type || "—"}</td>
              <td>{column.notNull ? "NOT NULL" : ""}</td>
              <td>{column.primaryKey ? "PK" : ""}</td>
              <td className="sqlite-mono">{column.default ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {object.indexes.length > 0 && (
        <>
          <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.indexes")}</h5>
          <ul className="sqlite-list">
            {object.indexes.map((index) => (
              <li key={index.name} className="sqlite-mono">
                {index.name}{index.unique ? " · UNIQUE" : ""}
                {index.columns.length > 0 ? ` (${index.columns.join(", ")})` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
      {object.foreignKeys.length > 0 && (
        <>
          <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.foreignKeys")}</h5>
          <ul className="sqlite-list">
            {object.foreignKeys.map((key, index) => (
              <li key={index} className="sqlite-mono">
                {key.from} → {key.table}{key.to ? `.${key.to}` : ""}
                {key.onDelete && key.onDelete !== "NO ACTION" ? ` · ON DELETE ${key.onDelete}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
