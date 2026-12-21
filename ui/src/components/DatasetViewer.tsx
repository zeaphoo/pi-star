"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { MessageKey } from "@/lib/i18n/types";
import {
  DATASET_FILTER_OPS,
  closeDataset,
  datasetCell,
  datasetResultFilename,
  datasetRowWindow,
  datasetRowsToCsv,
  datasetRowsToJson,
  fetchDatasetTable,
  fetchDatasetTree,
  datasetFormatForPath,
  isDelimitedFormat,
  isJsonDocumentFormat,
  openDataset,
  type DatasetColumn,
  type DatasetFilterOp,
  type DatasetInfo,
  type DatasetQueryFilter,
  type DatasetResult,
  type JsonNode,
} from "@/lib/dataset-types";

interface Props {
  root: string;
  path: string;
  active?: boolean;
  refreshToken?: unknown;
  initialHeader?: boolean;
  onHeaderChange?: (next: boolean) => void;
  initialView?: "table" | "tree";
  onViewChange?: (next: "table" | "tree") => void;
}

const PAGE_SIZES = [50, 100, 200, 500] as const;
const ROW_HEIGHT = 28;
const OVERSCAN_ROWS = 8;

const FILTER_OP_LABEL: Record<DatasetFilterOp, MessageKey> = {
  eq: "preview.dataset.op.eq",
  ne: "preview.dataset.op.ne",
  contains: "preview.dataset.op.contains",
  gt: "preview.dataset.op.gt",
  gte: "preview.dataset.op.gte",
  lt: "preview.dataset.op.lt",
  lte: "preview.dataset.op.lte",
  empty: "preview.dataset.op.empty",
  notEmpty: "preview.dataset.op.notEmpty",
};

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function downloadText(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function ReloadIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-3.5-7.1" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function nodeLabel(node: JsonNode): string {
  return node.path === "" ? "/" : node.path;
}

/**
 * The shared read-only data viewer used by the preview workspace's dataset
 * tab and the file viewer's preview mode. It requests one page or one tree
 * node at a time, replaces the previous page, and cancels stale requests.
 */
export function DatasetViewer({
  root,
  path,
  active = true,
  refreshToken,
  initialHeader = true,
  onHeaderChange,
  initialView,
  onViewChange,
}: Props) {
  const { t } = useI18n();
  const [info, setInfo] = useState<DatasetInfo | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [header, setHeader] = useState(initialHeader);
  const detectedFormat = datasetFormatForPath(path);
  const [view, setView] = useState<"table" | "tree">(() =>
    initialView ?? (detectedFormat && isJsonDocumentFormat(detectedFormat) ? "tree" : "table"));
  const [tablePath, setTablePath] = useState<string>("");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(100);
  const [sort, setSort] = useState<{ column: string; desc: boolean } | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<DatasetQueryFilter[]>([]);
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] = useState<DatasetFilterOp>("contains");
  const [filterValue, setFilterValue] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<DatasetResult | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Record<string, JsonNode>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);
  const tableAbortRef = useRef<AbortController | null>(null);
  const treeAbortRef = useRef<AbortController | null>(null);
  const handleIdRef = useRef<string | null>(null);

  const showTable = info ? (info.kind === "table" || view === "table") : true;

  // Open (or re-open) the file and release the previous handle.
  useEffect(() => {
    openAbortRef.current?.abort();
    tableAbortRef.current?.abort();
    treeAbortRef.current?.abort();
    const previousId = handleIdRef.current;
    handleIdRef.current = null;
    if (previousId) void closeDataset(previousId);

    const controller = new AbortController();
    openAbortRef.current = controller;
    setOpening(true);
    setOpenError(null);
    setInfo(null);
    setResult(null);
    setNodes({});
    setExpanded(new Set());
    setOffset(0);
    setTableError(null);
    setTreeError(null);
    setSort(null);
    setFilters([]);
    setSearch("");
    setSearchInput("");
    setHiddenColumns(new Set());
    setTablePath("");
    setView(initialView ?? (detectedFormat && isJsonDocumentFormat(detectedFormat) ? "tree" : "table"));

    (async () => {
      try {
        const opened = await openDataset(root, path, controller.signal);
        if (controller.signal.aborted) return;
        handleIdRef.current = opened.id;
        setInfo(opened);
        setOpening(false);
        setFilterColumn(opened.columns?.[0]?.name ?? "");
      } catch (error) {
        if (controller.signal.aborted) return;
        setOpening(false);
        setOpenError(message(error, t("preview.dataset.openFailed")));
      }
    })();

    return () => controller.abort();
  }, [root, path, refreshToken, reloadKey, t]);

  // Close the handle when the viewer unmounts or changes files.
  useEffect(() => () => {
    const id = handleIdRef.current;
    handleIdRef.current = null;
    if (id) void closeDataset(id);
  }, []);

  // A restored table view for a JSON object/scalar falls back to structure.
  useEffect(() => {
    if (!info || info.kind !== "json") return;
    if (view === "table" && tablePath === "" && nodes[""] && nodes[""].kind !== "array") {
      setView("tree");
      onViewChange?.("tree");
    }
  }, [info, view, tablePath, nodes, onViewChange]);

  // Debounce the cross-column search box.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setOffset(0);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  // Table fetch: only the current page is kept in state; stale requests abort.
  useEffect(() => {
    if (!info || !showTable || !active) return;
    if (isJsonDocumentFormat(info.format) && tablePath === "" && !isJsonArrayRoot(nodes[""])) {
      return;
    }
    tableAbortRef.current?.abort();
    const controller = new AbortController();
    tableAbortRef.current = controller;
    setTableLoading(true);
    setTableError(null);
    (async () => {
      try {
        const next = await fetchDatasetTable(
          info.id,
          {
            limit: pageSize,
            offset,
            sort: sort?.column ?? null,
            desc: sort?.desc ?? false,
            q: search || null,
            filters,
            header,
            path: isJsonDocumentFormat(info.format) ? tablePath : null,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        // Replace rather than append: a page is the whole client-side table.
        setResult(next);
        setTableLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setTableLoading(false);
        setTableError(message(error, t("preview.dataset.loadFailed")));
      }
    })();
    return () => controller.abort();
  }, [info, showTable, pageSize, offset, sort, search, filters, header, tablePath, nodes, active, reloadKey, t]);

  const loadTree = useCallback(async (id: string, nodePath: string) => {
    treeAbortRef.current?.abort();
    const controller = new AbortController();
    treeAbortRef.current = controller;
    setTreeLoading(true);
    setTreeError(null);
    try {
      const node = await fetchDatasetTree(id, nodePath, 500, controller.signal);
      if (controller.signal.aborted) return;
      setNodes((current) => ({ ...current, [nodePath]: node }));
      setTreeLoading(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      setTreeLoading(false);
      setTreeError(message(error, t("preview.dataset.loadFailed")));
    }
  }, [t]);

  // JSON document root page.
  useEffect(() => {
    if (!info || info.kind !== "json") return;
    let cancelled = false;
    const controller = new AbortController();
    treeAbortRef.current = controller;
    setTreeLoading(true);
    setTreeError(null);
    (async () => {
      try {
        const node = await fetchDatasetTree(info.id, "", 500, controller.signal);
        if (cancelled || controller.signal.aborted) return;
        setNodes({ "": node });
        setExpanded(new Set([""]));
        setTreeLoading(false);
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        setTreeLoading(false);
        setTreeError(message(error, t("preview.dataset.loadFailed")));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [info, reloadKey, t]);

  const columns = result?.columns ?? info?.columns ?? [];
  const visibleColumns = useMemo(() => {
    const shown = columns.filter((column) => !hiddenColumns.has(column.name));
    return shown.length > 0 ? shown : columns;
  }, [columns, hiddenColumns]);
  const rows = result?.rows ?? [];
  const { start, end } = datasetRowWindow(rows.length, scrollTop, viewportHeight, ROW_HEIGHT, OVERSCAN_ROWS);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let frame: number | null = null;
    const sync = () => {
      setScrollTop(element.scrollTop);
      setViewportHeight(element.clientHeight);
    };
    const onScroll = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        sync();
      });
    };
    sync();
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [showTable, result]);

  const changeHeader = (next: boolean) => {
    setHeader(next);
    onHeaderChange?.(next);
    setOffset(0);
    setSort(null);
    setFilters([]);
  };

  const changeView = (next: "table" | "tree") => {
    setView(next);
    onViewChange?.(next);
    setOffset(0);
    setTableError(null);
  };

  const toggleNode = (node: JsonNode) => {
    const nodePath = node.path;
    if (expanded.has(nodePath)) {
      const next = new Set(expanded);
      next.delete(nodePath);
      setExpanded(next);
      // Drop descendants so a huge tree does not stay in browser memory.
      setNodes((current) => {
        const kept: Record<string, JsonNode> = {};
        for (const [key, value] of Object.entries(current)) {
          if (key === nodePath || !key.startsWith(`${nodePath}/`)) kept[key] = value;
        }
        return kept;
      });
      return;
    }
    const next = new Set(expanded);
    next.add(nodePath);
    setExpanded(next);
    if (!node.children && info) void loadTree(info.id, nodePath);
  };

  const openArrayTable = (node: JsonNode) => {
    setTablePath(node.path);
    changeView("table");
  };

  const valueAt = (row: Record<string, unknown>, column: DatasetColumn) => {
    const present = Object.prototype.hasOwnProperty.call(row, column.name);
    return datasetCell(row[column.name], present);
  };

  const copyPage = () => {
    if (!result) return;
    void copyText(datasetRowsToCsv(columns, result.rows)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const renderTable = () => (
    <>
      <div className="dataset-toolbar">
        {isDelimitedFormat(info?.format ?? "csv") && (
          <label className="dataset-check">
            <input
              type="checkbox"
              checked={header}
              onChange={(event) => changeHeader(event.target.checked)}
            />
            {t("preview.dataset.firstRowHeader")}
          </label>
        )}
        <input
          className="sqlite-filter-input dataset-search"
          type="search"
          spellCheck={false}
          aria-label={t("preview.dataset.search")}
          placeholder={t("preview.dataset.search")}
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <select
          className="sqlite-page-size"
          aria-label={t("preview.dataset.pageSize")}
          value={pageSize}
          onChange={(event) => {
            setPageSize(Number(event.target.value));
            setOffset(0);
          }}
        >
          {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
        {isJsonDocumentFormat(info?.format ?? "csv") && (
          <button
            type="button"
            className="sqlite-action-button"
            onClick={() => { setTablePath(""); changeView("tree"); }}
          >
            {t("preview.dataset.viewTree")}
          </button>
        )}
        <details className="sqlite-columns-menu">
          <summary className="sqlite-action-button">{t("preview.dataset.columns")}</summary>
          <div className="sqlite-columns-popover">
            <button
              type="button"
              className="sqlite-columns-all"
              disabled={hiddenColumns.size === 0}
              onClick={() => setHiddenColumns(new Set())}
            >
              {t("preview.dataset.showAllColumns")}
            </button>
            {columns.map((column) => {
              const hidden = hiddenColumns.has(column.name);
              const onlyVisible = !hidden && columns.every((other) => other.name === column.name || hiddenColumns.has(other.name));
              return (
                <label key={column.name} className="sqlite-columns-item">
                  <input
                    type="checkbox"
                    checked={!hidden}
                    disabled={onlyVisible}
                    onChange={() => {
                      const next = new Set(hiddenColumns);
                      if (hidden) next.delete(column.name);
                      else next.add(column.name);
                      setHiddenColumns(next);
                    }}
                  />
                  <span className="sqlite-mono">{column.name}</span>
                </label>
              );
            })}
          </div>
        </details>
        <button type="button" className="sqlite-action-button" onClick={copyPage} disabled={!result}>
          {copied ? t("preview.dataset.copied") : t("preview.dataset.copy")}
        </button>
        <button
          type="button"
          className="sqlite-action-button"
          disabled={!result}
          onClick={() => result && downloadText(
            datasetResultFilename(path, "csv"),
            datasetRowsToCsv(columns, result.rows),
            "text/csv;charset=utf-8",
          )}
        >
          CSV
        </button>
        <button
          type="button"
          className="sqlite-action-button"
          disabled={!result}
          onClick={() => result && downloadText(
            datasetResultFilename(path, "json"),
            datasetRowsToJson(result.rows),
            "application/json;charset=utf-8",
          )}
        >
          JSON
        </button>
        <button
          type="button"
          className="preview-icon-button"
          onClick={() => setReloadKey((value) => value + 1)}
          aria-label={t("preview.reload")}
          title={t("preview.reload")}
        >
          <ReloadIcon />
        </button>
      </div>

      <form
        className="sqlite-filter-bar dataset-filters"
        onSubmit={(event) => {
          event.preventDefault();
          if (!filterColumn) return;
          if (filterOp !== "empty" && filterOp !== "notEmpty" && filterValue.length === 0) return;
          setFilters((current) => [
            ...current,
            {
              column: filterColumn,
              op: filterOp,
              ...(filterOp === "empty" || filterOp === "notEmpty" ? {} : { value: filterValue }),
            },
          ]);
          setFilterValue("");
          setOffset(0);
        }}
      >
        <select
          className="sqlite-filter-select"
          aria-label={t("preview.dataset.filterColumn")}
          value={filterColumn}
          onChange={(event) => setFilterColumn(event.target.value)}
        >
          {columns.map((column) => <option key={column.name} value={column.name}>{column.name}</option>)}
        </select>
        <select
          className="sqlite-filter-select"
          aria-label={t("preview.dataset.filters")}
          value={filterOp}
          onChange={(event) => setFilterOp(event.target.value as DatasetFilterOp)}
        >
          {DATASET_FILTER_OPS.map((op) => (
            <option key={op} value={op}>{t(FILTER_OP_LABEL[op])}</option>
          ))}
        </select>
        {filterOp !== "empty" && filterOp !== "notEmpty" && (
          <input
            className="sqlite-filter-value"
            type="text"
            spellCheck={false}
            aria-label={t("preview.dataset.filterValue")}
            placeholder={t("preview.dataset.filterValue")}
            value={filterValue}
            onChange={(event) => setFilterValue(event.target.value)}
          />
        )}
        <button
          type="submit"
          className="sqlite-action-button"
          disabled={!filterColumn || (filterOp !== "empty" && filterOp !== "notEmpty" && filterValue.length === 0)}
        >
          {t("preview.dataset.addFilter")}
        </button>
        {filters.length > 0 && (
          <button
            type="button"
            className="sqlite-action-button"
            onClick={() => {
              setFilters([]);
              setOffset(0);
            }}
          >
            {t("preview.dataset.clearFilters")}
          </button>
        )}
      </form>

      {filters.length > 0 && (
        <div className="sqlite-filter-chips">
          {filters.map((filter, index) => (
            <span key={`${filter.column}-${filter.op}-${index}`} className="sqlite-filter-chip">
              {filter.column} {t(FILTER_OP_LABEL[filter.op])}{filter.value !== undefined ? ` ${filter.value}` : ""}
              <button
                type="button"
                className="sqlite-filter-chip-remove"
                aria-label={t("preview.dataset.removeFilter")}
                onClick={() => {
                  setFilters((current) => current.filter((_, position) => position !== index));
                  setOffset(0);
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {tableError && <p className="sqlite-error">{tableError}</p>}
      {result?.errors && result.errors.length > 0 && (
        <div className="dataset-errors" role="status">
          <span>{t("preview.dataset.errors", { count: result.errors.length })}</span>
          {result.errors.slice(0, 5).map((error) => (
            <span key={error.line} className="dataset-error-line">
              {t("preview.dataset.badLine", { line: error.line })}: {error.message}
            </span>
          ))}
        </div>
      )}
      {result?.truncated && <p className="sqlite-truncated">{t("preview.dataset.truncated")}</p>}

      <div className="sqlite-table-head dataset-table-head">
        <span className="sqlite-muted">
          {result
            ? (result.total != null
              ? `${offset + 1}–${offset + rows.length} / ${result.total}`
              : `${offset + 1}–${offset + rows.length}`)
            : ""}
        </span>
        <div className="sqlite-table-tools">
          <button
            type="button"
            className="sqlite-action-button"
            disabled={offset === 0 || tableLoading}
            onClick={() => setOffset(Math.max(0, offset - pageSize))}
          >
            {t("preview.dataset.prev")}
          </button>
          <button
            type="button"
            className="sqlite-action-button"
            disabled={!result?.hasMore || tableLoading}
            onClick={() => setOffset(offset + pageSize)}
          >
            {t("preview.dataset.next")}
          </button>
        </div>
      </div>

      {tableLoading && !result ? (
        <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>
      ) : columns.length === 0 ? (
        <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>
      ) : rows.length === 0 ? (
        <p className="sqlite-muted dataset-status">{t("preview.dataset.noMatches")}</p>
      ) : (
        <div className="sqlite-grid-wrap dataset-grid-wrap" ref={scrollRef}>
          <table className="sqlite-grid dataset-grid">
            <colgroup>
              <col style={{ width: 56 }} />
              {visibleColumns.map((column) => <col key={column.name} />)}
            </colgroup>
            <thead>
              <tr>
                <th className="sqlite-row-number" aria-label="#">#</th>
                {visibleColumns.map((column) => (
                  <th key={column.name}>
                    <button
                      type="button"
                      className="sqlite-th"
                      onClick={() => {
                        setSort((current) =>
                          current?.column === column.name
                            ? { column: column.name, desc: !current.desc }
                            : { column: column.name, desc: false });
                        setOffset(0);
                      }}
                    >
                      <span className="sqlite-th-name">
                        {column.name}
                        <span className="sqlite-col-type">{column.type}</span>
                      </span>
                      <span className="sqlite-sort" aria-hidden="true">
                        {sort?.column === column.name ? (sort.desc ? "↓" : "↑") : ""}
                      </span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {start > 0 && (
                <tr aria-hidden="true" style={{ height: start * ROW_HEIGHT }}>
                  <td colSpan={visibleColumns.length + 1} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
              {rows.slice(start, end).map((row, visibleIndex) => {
                const index = start + visibleIndex;
                return (
                  <tr key={index} style={{ height: ROW_HEIGHT }}>
                    <td className="sqlite-row-number" title={`L${result?.rowLines[index] ?? index + 1}`}>
                      {offset + index + 1}
                    </td>
                    {visibleColumns.map((column) => {
                      const cell = valueAt(row, column);
                      return (
                        <td
                          key={column.name}
                          data-kind={cell.kind}
                          title={cell.text.length > 120 ? undefined : cell.text}
                        >
                          {cell.text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
              {end < rows.length && (
                <tr aria-hidden="true" style={{ height: (rows.length - end) * ROW_HEIGHT }}>
                  <td colSpan={visibleColumns.length + 1} style={{ padding: 0, border: 0 }} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );

  const renderNode = (node: JsonNode, depth: number): React.ReactNode => {
    const current = nodes[node.path] ?? node;
    const isContainer = current.kind === "object" || current.kind === "array";
    const isExpanded = expanded.has(current.path);
    const children = current.children ?? [];
    const scalar = !isContainer
      ? datasetCell(current.value, true)
      : null;
    return (
      <div key={current.path || "/"} className="dataset-tree-node">
        <div className="dataset-tree-row" style={{ paddingLeft: 8 + depth * 16 }}>
          {isContainer ? (
            <button
              type="button"
              className="dataset-tree-toggle"
              onClick={() => toggleNode(current)}
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? "collapse" : "expand"} ${nodeLabel(current)}`}
            >
              {isExpanded ? "▾" : "▸"}
            </button>
          ) : (
            <span className="dataset-tree-spacer" aria-hidden="true" />
          )}
          <span className="dataset-tree-key">{nodeLabel(current)}</span>
          <span className="dataset-tree-kind">{current.kind}</span>
          {scalar && (
            <span className="dataset-tree-value" data-kind={scalar.kind} title={scalar.text}>
              {scalar.text}
            </span>
          )}
          {current.kind === "array" && (
            <button
              type="button"
              className="sqlite-action-button dataset-tree-table"
              onClick={() => openArrayTable(current)}
            >
              {t("preview.dataset.arrayTable")}
            </button>
          )}
        </div>
        {isContainer && isExpanded && (
          <div className="dataset-tree-children">
            {children.map((child) => renderNode(child, depth + 1))}
            {current.hasMore && (
              <div className="dataset-tree-more" style={{ paddingLeft: 24 + depth * 16 }}>
                {t("preview.dataset.moreChildren")}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderTree = () => {
    const rootNode = nodes[""];
    return (
      <>
        <div className="dataset-toolbar">
          {isJsonDocumentFormat(info?.format ?? "json5") && (
            <button
              type="button"
              className="sqlite-action-button"
              onClick={() => { setTablePath(""); changeView("table"); }}
            >
              {t("preview.dataset.viewTable")}
            </button>
          )}
          <button
            type="button"
            className="preview-icon-button"
            onClick={() => setReloadKey((value) => value + 1)}
            aria-label={t("preview.reload")}
            title={t("preview.reload")}
          >
            <ReloadIcon />
          </button>
        </div>
        {treeError && <p className="sqlite-error">{treeError}</p>}
        {treeLoading && !rootNode ? (
          <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>
        ) : rootNode ? (
          <div className="dataset-tree" role="tree" aria-label={path}>
            {renderNode(rootNode, 0)}
          </div>
        ) : (
          <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>
        )}
      </>
    );
  };

  if (opening) {
    return <div className="dataset-status">{t("preview.loading")}</div>;
  }
  if (openError) {
    return <div className="dataset-status dataset-error">{openError}</div>;
  }
  if (!info) return null;

  return (
    <div className="dataset-viewer">
      <div className="dataset-header">
        <span className="dataset-name" title={path}>{path.split(/[\\/]/).pop() ?? path}</span>
        <span className="dataset-format-badge">{info.format}</span>
        <span className="dataset-kind-badge">{info.kind}</span>
        {info.kind === "json" && (
          <div className="dataset-view-switch" role="tablist" aria-label={t("preview.dataset.view")}>
            <button
              type="button"
              role="tab"
              aria-selected={view === "tree"}
              className="sqlite-page-button"
              onClick={() => { setTablePath(""); changeView("tree"); }}
            >
              {t("preview.dataset.viewTree")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "table"}
              className="sqlite-page-button"
              disabled={!nodes[""]?.kind || nodes[""]?.kind !== "array"}
              onClick={() => { setTablePath(""); changeView("table"); }}
            >
              {t("preview.dataset.viewTable")}
            </button>
          </div>
        )}
      </div>
      <div className="dataset-content">
        {showTable ? renderTable() : renderTree()}
      </div>
    </div>
  );
}

function isJsonArrayRoot(node: JsonNode | undefined): boolean {
  return node?.kind === "array";
}

