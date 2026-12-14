"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/messages/en";
import {
  formatSqliteBytes,
  SQLITE_FILTER_OPS,
  sqliteTables,
  sqliteViews,
  type SqliteConnection,
  type SqliteColumnFilter,
  type SqliteFile,
  type SqliteFileStat,
  type SqliteFilterOp,
  type SqliteObject,
  type SqliteResult,
  type SqliteSchema,
} from "@/lib/sqlite-types";
import {
  loadSqliteTableState,
  saveSqliteTableState,
  sqliteTableStateKey,
  SQLITE_PAGE_SIZES,
} from "@/lib/sqlite-table-state";
import {
  normalizeSqliteQueryHistory,
  pushSqliteQueryHistory,
  sqliteHistoryLabel,
  sqliteQueryHistoryKey,
} from "@/lib/sqlite-history";
import { formatSqlText } from "@/lib/sql-format";
import type { SqlitePreviewTab } from "@/lib/preview-workspace";
import { SqlQueryEditor } from "./SqlQueryEditorLoader";
import {
  ResultGrid,
  SqliteCellPanel,
  SqliteColumnMenu,
  SqliteResultActions,
  type SqliteCellSelection,
  type SqliteColumnMeta,
} from "./SqliteResultGrid";

interface Props {
  root: string;
  tab: SqlitePreviewTab;
  isMobile: boolean;
  active?: boolean;
  onChange: (next: SqlitePreviewTab) => void;
}

const PAGE_LABEL: Record<SqlitePreviewTab["view"], MessageKey> = {
  data: "preview.sqlite.page.data",
  schema: "preview.sqlite.page.schema",
  query: "preview.sqlite.page.query",
};

const FILTER_OP_LABEL: Record<SqliteFilterOp, MessageKey> = {
  contains: "preview.sqlite.op.contains",
  equals: "preview.sqlite.op.equals",
  notEquals: "preview.sqlite.op.notEquals",
  startsWith: "preview.sqlite.op.startsWith",
  endsWith: "preview.sqlite.op.endsWith",
  gt: "preview.sqlite.op.gt",
  gte: "preview.sqlite.op.gte",
  lt: "preview.sqlite.op.lt",
  lte: "preview.sqlite.op.lte",
  isNull: "preview.sqlite.op.isNull",
  isNotNull: "preview.sqlite.op.isNotNull",
};

const NULL_OPS = new Set<SqliteFilterOp>(["isNull", "isNotNull"]);

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init);
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body as T;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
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
 * One SQLite tab: choose a file, then walk its tables.
 *
 * Reads stay read-only (`crate::sqlite`): the connection is opened read-only,
 * `PRAGMA query_only` pins it, and the statement gate refuses writes before
 * they are prepared. Writing is a separate mode the reader unlocks with a
 * confirmation; it defaults to off and is not remembered.
 */
export function SqlitePreviewTabView({ root, tab, isMobile, active = true, onChange }: Props) {
  const { t } = useI18n();
  const [files, setFiles] = useState<SqliteFile[] | null>(null);
  const [connection, setConnection] = useState<SqliteConnection | null>(null);
  const [schema, setSchema] = useState<SqliteSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<SqliteResult | null>(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [order, setOrder] = useState<{ column: string; desc: boolean } | null>(null);
  const [pageSize, setPageSize] = useState(100);
  const [filterInput, setFilterInput] = useState("");
  const [filterText, setFilterText] = useState("");
  const [filters, setFilters] = useState<SqliteColumnFilter[]>([]);
  const [filterDraftColumn, setFilterDraftColumn] = useState("");
  const [filterDraftOp, setFilterDraftOp] = useState<SqliteFilterOp>("contains");
  const [filterDraftValue, setFilterDraftValue] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [queryHiddenColumns, setQueryHiddenColumns] = useState<Set<string>>(new Set());
  const [objectSearch, setObjectSearch] = useState("");
  const [cellDetail, setCellDetail] = useState<SqliteCellSelection | null>(null);
  const [queryText, setQueryText] = useState(tab.query ?? "");
  const [queryResult, setQueryResult] = useState<SqliteResult | null>(null);
  const [queryMode, setQueryMode] = useState<"run" | "explain">("run");
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryHistory, setQueryHistory] = useState<string[]>([]);
  const [queryRunning, setQueryRunning] = useState(false);
  const [writeUnlocked, setWriteUnlocked] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [fileStat, setFileStat] = useState<SqliteFileStat | null>(null);
  const [schemaRowCount, setSchemaRowCount] = useState<number | null>(null);
  const [fileChanged, setFileChanged] = useState(false);
  const fileStatRef = useRef<SqliteFileStat | null>(null);
  const loadedTableKeyRef = useRef<string | null>(null);
  const skipNextSaveRef = useRef(false);
  const tableKey = tab.source && tab.table ? sqliteTableStateKey(tab.source, tab.table) : null;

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
      setWriteUnlocked(false);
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

  // Remember each table's sort, page size, search, filters, hidden columns and
  // column widths in browser storage.
  useEffect(() => {
    if (!tableKey) {
      loadedTableKeyRef.current = null;
      return;
    }
    const saved = loadSqliteTableState(browserStorage(), tableKey);
    skipNextSaveRef.current = true;
    loadedTableKeyRef.current = tableKey;
    setOrder(saved.order);
    setPageSize(saved.pageSize);
    setFilterInput(saved.search);
    setFilterText(saved.search.trim());
    setFilters(saved.filters);
    setHiddenColumns(new Set(saved.hiddenColumns));
    setColumnWidths(saved.columnWidths);
    setOffset(0);
    setCellDetail(null);
  }, [tableKey]);

  useEffect(() => {
    if (!tableKey || loadedTableKeyRef.current !== tableKey) return;
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    saveSqliteTableState(browserStorage(), tableKey, {
      order,
      pageSize,
      search: filterInput,
      filters,
      hiddenColumns: [...hiddenColumns],
      columnWidths,
    });
  }, [tableKey, order, pageSize, filterInput, filters, hiddenColumns, columnWidths]);

  // Keep filters pointed at columns that still exist after a schema reload.
  useEffect(() => {
    if (!schema || !tab.table) return;
    const selected = schema.objects.find((object) => object.name === tab.table);
    if (!selected) return;
    const names = new Set(selected.columns.map((column) => column.name));
    setFilters((previous) => {
      const next = previous.filter((filter) => names.has(filter.column));
      return next.length === previous.length ? previous : next;
    });
    setHiddenColumns((previous) => {
      const next = new Set([...previous].filter((name) => names.has(name)));
      return next.size === previous.size ? previous : next;
    });
  }, [schema, tab.table]);

  // Debounce the table search so typing does not send a query per keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = filterInput.trim();
      setOffset(0);
      setCellDetail(null);
      setFilterText(next);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [filterInput]);

  useEffect(() => {
    if (!connection || tab.view !== "data" || !tab.table) {
      setRows(null);
      setRowsLoading(false);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      table: tab.table,
      limit: String(pageSize),
      offset: String(offset),
    });
    if (filterText) params.set("q", filterText);
    if (filters.length > 0) {
      params.set("filters", JSON.stringify(filters.map((filter) => ({
        column: filter.column,
        op: filter.op,
        value: NULL_OPS.has(filter.op) ? undefined : filter.value,
      }))));
    }
    if (order) {
      params.set("order", order.column);
      params.set("dir", order.desc ? "desc" : "asc");
    }
    setRowsLoading(true);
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
        if (!cancelled) setRowsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [connection, tab.view, tab.table, offset, order, pageSize, filterText, filters, reloadKey]);

  // The Schema page's overview asks for the selected table's count without
  // loading a grid full of rows.
  useEffect(() => {
    if (!connection || tab.view !== "schema" || !tab.table) {
      setSchemaRowCount(null);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({ table: tab.table, limit: "1" });
    (async () => {
      try {
        const body = await apiJson<{ result: SqliteResult }>(
          `/api/sqlite/${connection.id}/rows?${params.toString()}`,
        );
        if (!cancelled) setSchemaRowCount(body.result.total ?? null);
      } catch {
        if (!cancelled) setSchemaRowCount(null);
      }
    })();
    return () => { cancelled = true; };
  }, [connection, tab.view, tab.table, reloadKey]);

  // Per-database query history lives in the browser; the last statement also
  // lives in the tab so switching projects restores the editor.
  useEffect(() => {
    if (!tab.source) {
      setQueryHistory([]);
      return;
    }
    const storage = browserStorage();
    try {
      const raw = storage?.getItem(sqliteQueryHistoryKey(tab.source));
      setQueryHistory(normalizeSqliteQueryHistory(raw ? JSON.parse(raw) : []));
    } catch {
      setQueryHistory([]);
    }
  }, [tab.source]);

  // Watch the file while the tab is visible; another process (or the app being
  // previewed) may have written rows since the last read.
  useEffect(() => {
    if (!connection) {
      setFileStat(null);
      setFileChanged(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const body = await apiJson<{ stat: SqliteFileStat }>(`/api/sqlite/${connection.id}/stat`);
        if (!cancelled) {
          setFileStat(body.stat);
          setFileChanged(false);
        }
      } catch {
        // A stat read is a hint; a failure should not hide the table.
      }
    })();
    return () => { cancelled = true; };
  }, [connection, reloadKey]);

  useEffect(() => {
    fileStatRef.current = fileStat;
  }, [fileStat]);

  useEffect(() => {
    if (!active || !connection) return;
    const timer = window.setInterval(async () => {
      try {
        const body = await apiJson<{ stat: SqliteFileStat }>(`/api/sqlite/${connection.id}/stat`);
        const known = fileStatRef.current;
        if (known && (known.size !== body.stat.size || known.modifiedAt !== body.stat.modifiedAt)) {
          setFileChanged(true);
        }
      } catch {
        // Polling is best-effort.
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [active, connection]);

  const openSqlite = useCallback((requested: string) => {
    const trimmed = requested.trim();
    if (!trimmed) return;
    const label = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
    setError(null);
    setRows(null);
    setRowsError(null);
    setQueryResult(null);
    setQueryError(null);
    setCellDetail(null);
    setFilterInput("");
    setFilterText("");
    setFilters([]);
    setFilterDraftValue("");
    setHiddenColumns(new Set());
    setColumnWidths({});
    setObjectSearch("");
    setOffset(0);
    setOrder(null);
    setWriteUnlocked(false);
    onChange({ ...tab, source: trimmed, title: label, table: undefined });
  }, [onChange, tab]);

  const backToPicker = useCallback(() => {
    setConnection(null);
    setSchema(null);
    setRows(null);
    setRowsError(null);
    setQueryResult(null);
    setQueryError(null);
    setCellDetail(null);
    setError(null);
    setFilterInput("");
    setFilterText("");
    setFilters([]);
    setFilterDraftValue("");
    setHiddenColumns(new Set());
    setColumnWidths({});
    setObjectSearch("");
    setOffset(0);
    setOrder(null);
    setWriteUnlocked(false);
    onChange({ ...tab, source: "", title: "", view: "data", table: undefined });
  }, [onChange, tab]);

  const selectObject = useCallback((name: string) => {
    setOffset(0);
    setCellDetail(null);
    onChange({ ...tab, table: name, view: "data" });
  }, [onChange, tab]);

  const toggleSort = useCallback((column: string) => {
    setOffset(0);
    setCellDetail(null);
    setOrder((previous) => previous?.column === column
      ? { column, desc: !previous.desc }
      : { column, desc: false });
  }, []);

  const refresh = useCallback(() => {
    setReloadKey((value) => value + 1);
  }, []);

  const resizeColumn = useCallback((column: string, event: React.PointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = columnWidths[column] ?? event.currentTarget.parentElement?.getBoundingClientRect().width ?? 120;
    const onMove = (move: PointerEvent) => {
      const width = Math.max(40, Math.round(startWidth + move.clientX - startX));
      setColumnWidths((previous) => ({ ...previous, [column]: width }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [columnWidths]);

  const addFilter = useCallback((columns: string[]) => {
    const column = columns.includes(filterDraftColumn) ? filterDraftColumn : columns[0];
    if (!column) return;
    const isNullOp = NULL_OPS.has(filterDraftOp);
    if (!isNullOp && filterDraftValue.length === 0) return;
    setFilters((previous) => [
      ...previous,
      {
        id: typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        column,
        op: filterDraftOp,
        value: isNullOp ? "" : filterDraftValue,
      },
    ]);
    setFilterDraftValue("");
    setOffset(0);
    setCellDetail(null);
  }, [filterDraftColumn, filterDraftOp, filterDraftValue]);

  const removeFilter = useCallback((id: string) => {
    setFilters((previous) => previous.filter((filter) => filter.id !== id));
    setOffset(0);
    setCellDetail(null);
  }, []);

  const runQuery = useCallback(async (explain = false) => {
    if (!connection || !queryText.trim()) return;
    const sql = queryText.trim();
    const statement = explain ? `EXPLAIN QUERY PLAN ${sql.replace(/;\s*$/, "")}` : sql;
    setQueryRunning(true);
    setQueryError(null);
    try {
      const body = await apiJson<{ result: SqliteResult }>(`/api/sqlite/${connection.id}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sql: statement,
          limit: 200,
          write: writeUnlocked && !explain,
        }),
      });
      setQueryResult(body.result);
      setQueryMode(explain ? "explain" : "run");
      if (body.result.changes != null) {
        setReloadKey((value) => value + 1);
      }
      if (!explain) {
        // Remember the statement, but only once it ran: typing is not persisted.
        onChange({ ...tab, query: sql });
        setQueryHistory((previous) => {
          const next = pushSqliteQueryHistory(previous, sql);
          try {
            browserStorage()?.setItem(sqliteQueryHistoryKey(tab.source), JSON.stringify(next));
          } catch {
            // Private browsing or a full storage area keeps the in-memory list.
          }
          return next;
        });
      }
    } catch (reason) {
      setQueryResult(null);
      setQueryError(message(reason, t("preview.sqlite.queryFailed")));
    } finally {
      setQueryRunning(false);
    }
  }, [connection, onChange, queryText, tab, t, writeUnlocked]);

  const toggleWriteMode = useCallback(() => {
    if (writeUnlocked) {
      setWriteUnlocked(false);
      return;
    }
    const file = tab.title || tab.source;
    if (window.confirm(t("preview.sqlite.writeConfirm", { file }))) {
      setWriteUnlocked(true);
    }
  }, [tab.source, tab.title, t, writeUnlocked]);

  const clearHistory = useCallback(() => {
    setQueryHistory([]);
    try {
      browserStorage()?.removeItem(sqliteQueryHistoryKey(tab.source));
    } catch {
      // Nothing to clear if storage is unavailable.
    }
  }, [tab.source]);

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
  const objectFilter = objectSearch.trim().toLowerCase();
  const visibleTables = objectFilter
    ? tables.filter((object) => object.name.toLowerCase().includes(objectFilter))
    : tables;
  const visibleViews = objectFilter
    ? views.filter((object) => object.name.toLowerCase().includes(objectFilter))
    : views;
  const selected = objects.find((object) => object.name === tab.table) ?? null;
  const selectedColumns = selected?.columns.map((column) => column.name) ?? [];
  const columnMeta = new Map<string, SqliteColumnMeta>();
  for (const column of selected?.columns ?? []) {
    columnMeta.set(column.name, {
      type: column.type,
      pk: column.primaryKey,
      fk: selected?.foreignKeys.some((key) => key.from === column.name) ?? false,
    });
  }
  const draftColumn = selectedColumns.includes(filterDraftColumn) ? filterDraftColumn : selectedColumns[0] ?? "";
  const draftIsNullOp = NULL_OPS.has(filterDraftOp);
  const range = rows && rows.rows.length > 0
    ? `${offset + 1}–${offset + rows.rows.length}`
    : "0";
  const countLabel = rows?.total != null ? `${range} / ${rows.total}` : range;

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
              onClick={() => {
                setCellDetail(null);
                onChange({ ...tab, view: page });
              }}
            >
              {t(PAGE_LABEL[page])}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="sqlite-bar-button"
          onClick={backToPicker}
          title={t("preview.sqlite.changeFile")}
        >
          {t("preview.sqlite.changeFile")}
        </button>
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
          {objects.length > 0 && (
            <input
              className="sqlite-tree-search"
              type="search"
              spellCheck={false}
              aria-label={t("preview.sqlite.searchObjects")}
              placeholder={t("preview.sqlite.searchObjects")}
              value={objectSearch}
              onChange={(event) => setObjectSearch(event.target.value)}
            />
          )}
          {objects.length === 0 ? (
            <p className="sqlite-muted sqlite-tree-empty">{busy ? t("preview.loading") : t("preview.sqlite.noObjects")}</p>
          ) : visibleTables.length === 0 && visibleViews.length === 0 ? (
            <p className="sqlite-muted sqlite-tree-empty">{t("preview.sqlite.noMatches")}</p>
          ) : (
            <>
              {visibleTables.length > 0 && <p className="sqlite-tree-group">{t("preview.sqlite.tables")}</p>}
              {visibleTables.map((object) => (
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
              {visibleViews.length > 0 && <p className="sqlite-tree-group">{t("preview.sqlite.views")}</p>}
              {visibleViews.map((object) => (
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
          {fileChanged && (
            <div className="sqlite-refresh-banner" role="status">
              <span>{t("preview.sqlite.fileChanged")}</span>
              <button type="button" className="sqlite-action-button" onClick={refresh}>
                {t("preview.sqlite.reloadNow")}
              </button>
            </div>
          )}
          {error && <p className="sqlite-error">{error}</p>}

          {tab.view === "data" && (
            <>
              <div className="sqlite-table-head">
                <span className="sqlite-table-name">{selected?.name ?? t("preview.sqlite.noObjects")}</span>
                {rows && <span className="sqlite-muted">{countLabel}</span>}
                <div className="sqlite-table-tools">
                  <input
                    className="sqlite-filter-input"
                    type="search"
                    spellCheck={false}
                    aria-label={t("preview.sqlite.searchRows")}
                    placeholder={t("preview.sqlite.searchRows")}
                    value={filterInput}
                    onChange={(event) => {
                      setFilterInput(event.target.value);
                      setCellDetail(null);
                    }}
                  />
                  <select
                    className="sqlite-page-size"
                    aria-label={t("preview.sqlite.rowsPerPage")}
                    title={t("preview.sqlite.rowsPerPage")}
                    value={pageSize}
                    onChange={(event) => {
                      setPageSize(Number(event.target.value));
                      setOffset(0);
                      setCellDetail(null);
                    }}
                  >
                    {SQLITE_PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                  </select>
                  {rows && (
                    <SqliteColumnMenu
                      columns={rows.columns}
                      hiddenColumns={hiddenColumns}
                      onChange={(next) => {
                        setHiddenColumns(next);
                        setCellDetail(null);
                      }}
                    />
                  )}
                  {rows && <SqliteResultActions result={rows} name={tab.table ?? "table"} />}
                </div>
              </div>

              {selected && (
                <div className="sqlite-filter-bar">
                  <form
                    className="sqlite-filter-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      addFilter(selectedColumns);
                    }}
                  >
                    <select
                      className="sqlite-filter-select"
                      aria-label={t("preview.sqlite.filterColumn")}
                      title={t("preview.sqlite.filterColumn")}
                      value={draftColumn}
                      onChange={(event) => setFilterDraftColumn(event.target.value)}
                    >
                      {selectedColumns.map((column) => <option key={column} value={column}>{column}</option>)}
                    </select>
                    <select
                      className="sqlite-filter-select"
                      aria-label={t("preview.sqlite.filters")}
                      title={t("preview.sqlite.filters")}
                      value={filterDraftOp}
                      onChange={(event) => setFilterDraftOp(event.target.value as SqliteFilterOp)}
                    >
                      {SQLITE_FILTER_OPS.map((op) => (
                        <option key={op} value={op}>{t(FILTER_OP_LABEL[op])}</option>
                      ))}
                    </select>
                    {!draftIsNullOp && (
                      <input
                        className="sqlite-filter-value"
                        type="text"
                        spellCheck={false}
                        aria-label={t("preview.sqlite.filterValue")}
                        placeholder={t("preview.sqlite.filterValue")}
                        value={filterDraftValue}
                        onChange={(event) => setFilterDraftValue(event.target.value)}
                      />
                    )}
                    <button
                      type="submit"
                      className="sqlite-action-button"
                      disabled={!selected || (!draftIsNullOp && filterDraftValue.length === 0)}
                    >
                      {t("preview.sqlite.addFilter")}
                    </button>
                    {filters.length > 0 && (
                      <button
                        type="button"
                        className="sqlite-action-button"
                        onClick={() => {
                          setFilters([]);
                          setOffset(0);
                          setCellDetail(null);
                        }}
                      >
                        {t("preview.sqlite.clearFilters")}
                      </button>
                    )}
                  </form>
                  {filters.length > 0 && (
                    <div className="sqlite-filter-chips">
                      {filters.map((filter) => (
                        <span key={filter.id} className="sqlite-filter-chip">
                          <span className="sqlite-mono">{filter.column}</span>
                          <span>{t(FILTER_OP_LABEL[filter.op])}</span>
                          {!NULL_OPS.has(filter.op) && <span className="sqlite-mono">{filter.value}</span>}
                          <button
                            type="button"
                            onClick={() => removeFilter(filter.id)}
                            aria-label={`${t("preview.sqlite.removeFilter")}: ${filter.column}`}
                            title={t("preview.sqlite.removeFilter")}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {rowsError && <p className="sqlite-error">{rowsError}</p>}
              {rows ? (
                <>
                  <ResultGrid
                    result={rows}
                    order={order}
                    onSort={toggleSort}
                    columnMeta={columnMeta}
                    rowOffset={offset}
                    selectedCell={cellDetail?.source === "data"
                      ? { row: cellDetail.rowIndex, column: cellDetail.columnIndex }
                      : null}
                    onSelectCell={(cell) => setCellDetail({ ...cell, source: "data" })}
                    hiddenColumns={hiddenColumns}
                    columnWidths={columnWidths}
                    onResizeColumn={resizeColumn}
                    stickyFirst
                  />
                  {rows.rows.length === 0 && (
                    <p className="sqlite-muted sqlite-empty">
                      {filterText || filters.length > 0
                        ? t("preview.sqlite.noMatchesRows")
                        : t("preview.sqlite.empty")}
                    </p>
                  )}
                  <div className="sqlite-pager">
                    <button
                      type="button"
                      className="sqlite-pager-button"
                      disabled={offset === 0}
                      onClick={() => {
                        setCellDetail(null);
                        setOffset(Math.max(0, offset - pageSize));
                      }}
                    >
                      {t("preview.sqlite.prev")}
                    </button>
                    <button
                      type="button"
                      className="sqlite-pager-button"
                      disabled={!rows.truncated}
                      onClick={() => {
                        setCellDetail(null);
                        setOffset(offset + pageSize);
                      }}
                    >
                      {t("preview.sqlite.next")}
                    </button>
                    {rows.truncated && <span className="sqlite-muted">{t("preview.sqlite.truncated")}</span>}
                  </div>
                </>
              ) : rowsLoading ? (
                <p className="sqlite-muted">{t("preview.loading")}</p>
              ) : null}
            </>
          )}

          {tab.view === "schema" && (
            selected
              ? <SchemaPane object={selected} objects={objects} fileStat={fileStat} rowCount={schemaRowCount} onOpenTable={selectObject} />
              : <p className="sqlite-muted">{t("preview.sqlite.noObjects")}</p>
          )}

          {tab.view === "query" && (
            <div className="sqlite-query">
              <SqlQueryEditor
                value={queryText}
                onChange={setQueryText}
                onRun={() => void runQuery(false)}
                label={t("preview.sqlite.page.query")}
                objects={objects}
                placeholder={t("preview.sqlite.queryPlaceholder")}
              />
              <div className="sqlite-query-actions">
                <button
                  type="button"
                  className="preview-open"
                  onClick={() => void runQuery(false)}
                  disabled={!queryText.trim() || queryRunning}
                >
                  {t("preview.sqlite.run")}
                </button>
                <button
                  type="button"
                  className="sqlite-action-button"
                  onClick={() => void runQuery(true)}
                  disabled={!queryText.trim() || queryRunning}
                  title={t("preview.sqlite.explain")}
                >
                  {t("preview.sqlite.explain")}
                </button>
                <button
                  type="button"
                  className="sqlite-action-button"
                  onClick={() => setQueryText(formatSqlText(queryText))}
                  disabled={!queryText.trim() || queryRunning}
                  title={t("preview.sqlite.formatSql")}
                >
                  {t("preview.sqlite.formatSql")}
                </button>
                {queryHistory.length > 0 && (
                  <>
                    <select
                      className="sqlite-history-select"
                      aria-label={t("preview.sqlite.queryHistory")}
                      title={t("preview.sqlite.queryHistory")}
                      value=""
                      onChange={(event) => {
                        if (event.target.value) setQueryText(event.target.value);
                      }}
                    >
                      <option value="">{t("preview.sqlite.queryHistoryPlaceholder")}</option>
                      {queryHistory.map((statement) => (
                        <option key={statement} value={statement}>{sqliteHistoryLabel(statement)}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="sqlite-action-button"
                      onClick={clearHistory}
                    >
                      {t("preview.sqlite.clearHistory")}
                    </button>
                  </>
                )}
                <span className="sqlite-write-state" data-unlocked={writeUnlocked ? "true" : undefined}>
                  {writeUnlocked ? t("preview.sqlite.writeUnlocked") : t("preview.sqlite.writeLocked")}
                </span>
                <button
                  type="button"
                  className={`sqlite-action-button sqlite-write-toggle${writeUnlocked ? " is-unlocked" : ""}`}
                  aria-pressed={writeUnlocked}
                  onClick={toggleWriteMode}
                >
                  {writeUnlocked ? t("preview.sqlite.lockWrite") : t("preview.sqlite.unlockWrite")}
                </button>
                {queryResult && queryMode === "explain" && (
                  <span className="sqlite-muted">{t("preview.sqlite.queryPlan")}</span>
                )}
                {queryResult?.changes != null && (
                  <span className="sqlite-muted" role="status">
                    {t("preview.sqlite.changes", { count: queryResult.changes })}
                  </span>
                )}
                {queryResult && queryResult.columns.length > 0 && <span className="sqlite-muted">{queryResult.ms} ms</span>}
                {queryResult?.truncated && <span className="sqlite-muted">{t("preview.sqlite.truncated")}</span>}
                {queryResult && queryResult.columns.length > 0 && (
                  <>
                    <SqliteColumnMenu
                      columns={queryResult.columns}
                      hiddenColumns={queryHiddenColumns}
                      onChange={(next) => {
                        setQueryHiddenColumns(next);
                        setCellDetail(null);
                      }}
                    />
                    <SqliteResultActions result={queryResult} name="query" />
                  </>
                )}
              </div>
              {queryError && <p className="sqlite-error">{queryError}</p>}
              {queryResult && queryResult.columns.length > 0 && (
                <ResultGrid
                  result={queryResult}
                  selectedCell={cellDetail?.source === "query"
                    ? { row: cellDetail.rowIndex, column: cellDetail.columnIndex }
                    : null}
                  onSelectCell={(cell) => setCellDetail({ ...cell, source: "query" })}
                  hiddenColumns={queryHiddenColumns}
                  columnWidths={columnWidths}
                  onResizeColumn={resizeColumn}
                />
              )}
            </div>
          )}

          {cellDetail && (
            <SqliteCellPanel
              cell={cellDetail}
              meta={cellDetail.source === "data" ? columnMeta.get(cellDetail.column) : undefined}
              connectionId={connection?.id ?? null}
              table={tab.table ?? ""}
              onClose={() => setCellDetail(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function SchemaPane({ object, objects, fileStat, rowCount, onOpenTable }: {
  object: SqliteObject;
  objects: SqliteObject[];
  fileStat: SqliteFileStat | null;
  rowCount: number | null;
  onOpenTable: (name: string) => void;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const tables = objects.filter((entry) => entry.kind === "table");
  const views = objects.filter((entry) => entry.kind === "view");
  const indexCount = objects.reduce((sum, entry) => sum + entry.indexes.length, 0);
  const referencedBy = objects.flatMap((source) =>
    source.foreignKeys
      .filter((key) => key.table === object.name)
      .map((key) => ({ source: source.name, key })));

  const copyDefinition = () => {
    if (!object.sql) return;
    void copyText(object.sql).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="sqlite-schema">
      <h4 className="sqlite-schema-title">{object.name}</h4>
      <p className="sqlite-muted sqlite-schema-summary">
        {t("preview.sqlite.tableSummary", {
          tables: tables.length,
          views: views.length,
          indexes: indexCount,
        })}
        {rowCount != null ? ` · ${t("preview.sqlite.rowsCount", { count: rowCount })}` : ""}
        {fileStat ? ` · ${formatSqliteBytes(fileStat.size)}` : ""}
      </p>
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
              <td className="sqlite-mono">
                {column.type || "—"}
                {column.generated && <span className="sqlite-col-type"> {column.generated}</span>}
              </td>
              <td>{column.notNull ? "NOT NULL" : ""}</td>
              <td>{column.primaryKey ? "PK" : ""}</td>
              <td className="sqlite-mono">{column.default ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {object.sql && (
        <>
          <div className="sqlite-schema-subtitle-row">
            <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.definition")}</h5>
            <button type="button" className="sqlite-action-button" onClick={copyDefinition}>
              {copied ? t("preview.sqlite.copied") : t("preview.sqlite.copy")}
            </button>
          </div>
          <pre className="sqlite-ddl">{object.sql}</pre>
        </>
      )}
      {object.indexes.length > 0 && (
        <>
          <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.indexes")}</h5>
          <ul className="sqlite-list">
            {object.indexes.map((index) => (
              <li key={index.name}>
                <div className="sqlite-mono">
                  {index.name}{index.unique ? " · UNIQUE" : ""}
                  {index.columns.length > 0 ? ` (${index.columns.join(", ")})` : ""}
                </div>
                {index.sql && <pre className="sqlite-ddl sqlite-trigger-sql">{index.sql}</pre>}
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
                {key.from} →{" "}
                <button
                  type="button"
                  className="sqlite-link"
                  onClick={() => onOpenTable(key.table)}
                  title={t("preview.sqlite.openTable", { table: key.table })}
                >
                  {key.table}
                </button>
                {key.to ? `.${key.to}` : ""}
                {key.onDelete && key.onDelete !== "NO ACTION" ? ` · ON DELETE ${key.onDelete}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
      {referencedBy.length > 0 && (
        <>
          <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.referencedBy")}</h5>
          <ul className="sqlite-list">
            {referencedBy.map(({ source, key }, index) => (
              <li key={`${source}-${key.from}-${index}`} className="sqlite-mono">
                <button
                  type="button"
                  className="sqlite-link"
                  onClick={() => onOpenTable(source)}
                  title={t("preview.sqlite.openTable", { table: source })}
                >
                  {source}
                </button>
                .{key.from} → {key.to ? `${object.name}.${key.to}` : object.name}
              </li>
            ))}
          </ul>
        </>
      )}
      {object.triggers.length > 0 && (
        <>
          <h5 className="sqlite-schema-subtitle">{t("preview.sqlite.triggers")}</h5>
          <ul className="sqlite-list">
            {object.triggers.map((trigger) => (
              <li key={trigger.name}>
                <div className="sqlite-mono">{trigger.name}</div>
                {trigger.sql && <pre className="sqlite-ddl sqlite-trigger-sql">{trigger.sql}</pre>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
