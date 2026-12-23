"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type UIEvent } from "react";
import { DataGrid, type Column, type SortColumn } from "react-data-grid";
import { useI18n } from "@/hooks/useI18n";
import { apiFetch } from "@/lib/api-fetch";
import { copyText } from "@/lib/clipboard";
import { encodeFilePathForApi } from "@/lib/file-paths";
import { shortenText } from "@/lib/text-cut";
import type { MessageKey } from "@/lib/i18n/types";
import {
  DATASET_FILTER_OPS,
  closeDataset,
  datasetCell,
  datasetResultFilename,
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
  type DatasetRowError,
  type JsonNode,
} from "@/lib/dataset-types";

interface Props {
  root: string;
  path: string;
  active?: boolean;
  refreshToken?: unknown;
  initialHeader?: boolean;
  onHeaderChange?: (next: boolean) => void;
  initialView?: DatasetView;
  onViewChange?: (next: DatasetView) => void;
  /** Preview-workspace tabs can go back to their data-file picker. */
  onChangeFile?: () => void;
}

type DatasetView = "table" | "tree" | "column" | "source";

interface SourceChunk {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
  binary?: boolean;
}

const GRID_ROW_HEIGHT = 30;
const GRID_WINDOW_ROWS = 200;
const GRID_MAX_CONCURRENT = 4;
const TREE_PAGE_SIZE = 500;
const EXPAND_ALL_NODE_BUDGET = 1800;
const EXPAND_ALL_REQUEST_BUDGET = 80;
const DETAIL_SUBTREE_NODE_BUDGET = 500;
const DETAIL_SUBTREE_REQUEST_BUDGET = 30;
const DETAIL_JSON_DISPLAY_LIMIT = 60000;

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

interface GridRowRecord {
  data: Record<string, unknown>;
  line?: number;
}

function datasetColumnWidth(column: DatasetColumn): number {
  const base = column.type === "number" ? 132 : column.type === "boolean" ? 112 : 220;
  const header = Math.ceil(column.name.length * 7.5 + column.type.length * 6 + 58);
  return Math.min(360, Math.max(base, header));
}

function sameDatasetColumns(left: readonly DatasetColumn[], right: readonly DatasetColumn[]): boolean {
  return left.length === right.length
    && left.every((column, index) => column.name === right[index]?.name && column.type === right[index]?.type);
}

function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

function parentPointerPath(path: string): string {
  if (!path) return "";
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "" : path.slice(0, slash);
}

function nodeDisplayName(node: JsonNode, parentKind?: JsonNode["kind"]): string {
  if (!node.path) return "/";
  const token = unescapePointerToken(node.path.slice(node.path.lastIndexOf("/") + 1));
  return parentKind === "array" ? `[${token}]` : token;
}

function nodeBreadcrumb(node: JsonNode): string {
  if (!node.path) return "/";
  return node.path.slice(1).split("/").map(unescapePointerToken).join(" / ");
}

function isContainerNode(node: JsonNode): boolean {
  return node.kind === "object" || node.kind === "array";
}

function nodeScalarText(node: JsonNode): string {
  if (node.kind === "string") {
    try {
      return JSON.stringify(node.value ?? "");
    } catch {
      return String(node.value ?? "");
    }
  }
  if (node.kind === "null") return "null";
  if (node.value === undefined) return "";
  return String(node.value);
}

function nodeClipboardValue(node: JsonNode): string {
  if (node.kind === "string") return typeof node.value === "string" ? node.value : String(node.value ?? "");
  return nodeScalarText(node);
}

function indexTree(node: JsonNode): Record<string, JsonNode> {
  const map: Record<string, JsonNode> = {};
  const stack: JsonNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    map[current.path] = current;
    for (const child of current.children ?? []) stack.push(child);
  }
  return map;
}

function mergeNodePage(
  nodes: Record<string, JsonNode>,
  parentPath: string,
  page: JsonNode,
  append: boolean,
): Record<string, JsonNode> {
  const parent = nodes[parentPath] ?? page;
  const children = [...(append ? parent.children ?? [] : []), ...(page.children ?? [])];
  const next: Record<string, JsonNode> = {
    ...nodes,
    [parentPath]: {
      ...parent,
      ...page,
      children,
      total: page.total ?? parent.total,
      hasMore: page.hasMore,
    },
  };
  for (const child of children) {
    const prior = nodes[child.path];
    next[child.path] = prior
      ? { ...child, ...prior, total: prior.total ?? child.total }
      : child;
  }
  return next;
}

function highlightJsonText(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1] !== undefined) {
      if (match[2]) {
        out.push(<span key={key++} className="dataset-json-key">{match[1]}</span>);
        out.push(match[2]);
      } else {
        out.push(<span key={key++} className="dataset-json-string">{match[1]}</span>);
      }
    } else {
      const token = match[0];
      const className = token === "null"
        ? "dataset-json-null"
        : token === "true" || token === "false"
          ? "dataset-json-boolean"
          : "dataset-json-number";
      out.push(<span key={key++} className={className}>{token}</span>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function findMissingDetailPath(
  map: Record<string, JsonNode>,
  rootPath: string,
): { missing: string | null; incomplete: boolean } {
  const queue = [rootPath];
  let visited = 0;
  let incomplete = false;
  while (queue.length > 0) {
    const path = queue.shift();
    if (path === undefined) break;
    const node = map[path];
    if (!node || !isContainerNode(node)) continue;
    visited += 1;
    if (visited > DETAIL_SUBTREE_NODE_BUDGET) {
      incomplete = true;
      break;
    }
    if (node.children === undefined) return { missing: path, incomplete: false };
    if (node.hasMore) incomplete = true;
    for (const child of node.children) {
      if (isContainerNode(child)) queue.push(child.path);
    }
  }
  return { missing: null, incomplete };
}

function CopyIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </svg>
  );
}

function TableIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 4v16" />
    </svg>
  );
}

function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}>
      <polyline points="4 2.5 7.5 6 4 9.5" />
    </svg>
  );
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
  onChangeFile,
}: Props) {
  const { t } = useI18n();
  const [info, setInfo] = useState<DatasetInfo | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [header, setHeader] = useState(initialHeader);
  const detectedFormat = datasetFormatForPath(path);
  const [view, setView] = useState<DatasetView>(() =>
    initialView ?? (detectedFormat && isJsonDocumentFormat(detectedFormat) ? "tree" : "table"));
  const [tablePath, setTablePath] = useState<string>("");
  const [sort, setSort] = useState<{ column: string; desc: boolean } | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<DatasetQueryFilter[]>([]);
  const [filterColumn, setFilterColumn] = useState("");
  const [filterOp, setFilterOp] = useState<DatasetFilterOp>("contains");
  const [filterValue, setFilterValue] = useState("");
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [tableColumns, setTableColumns] = useState<DatasetColumn[]>([]);
  const [gridRowCount, setGridRowCount] = useState(0);
  const [gridVersion, setGridVersion] = useState(0);
  const [tableMeta, setTableMeta] = useState<{ truncated: boolean; errors: DatasetRowError[] }>({ truncated: false, errors: [] });
  const [tableLoading, setTableLoading] = useState(false);
  const [tableError, setTableError] = useState<string | null>(null);
  const [nodes, setNodes] = useState<Record<string, JsonNode>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState("");
  const [treeFilter, setTreeFilter] = useState("");
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treeNotice, setTreeNotice] = useState<string | null>(null);
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(new Set());
  const [bulkLoading, setBulkLoading] = useState(false);
  const [detailCopied, setDetailCopied] = useState<"path" | "value" | null>(null);
  const [sourceData, setSourceData] = useState<SourceChunk | null>(null);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailIncomplete, setDetailIncomplete] = useState(false);
  const [copied, setCopied] = useState(false);
  const openAbortRef = useRef<AbortController | null>(null);
  const treeAbortRef = useRef<AbortController | null>(null);
  const handleIdRef = useRef<string | null>(null);
  const lastFileKeyRef = useRef<string | null>(null);
  const nodeAbortRef = useRef<Map<string, AbortController>>(new Map());
  const bulkAbortRef = useRef<AbortController | null>(null);
  const sourceAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const columnScrollRef = useRef<HTMLDivElement | null>(null);
  const gridCacheRef = useRef<Map<number, GridRowRecord>>(new Map());
  const gridRowCountRef = useRef(0);
  const gridGenerationRef = useRef(0);
  const gridInFlightRef = useRef<Map<number, AbortController>>(new Map());
  const gridLastRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 40 });
  const gridContextRef = useRef<{
    id: string;
    path: string | null;
    sort: string | null;
    desc: boolean;
    q: string | null;
    filters: DatasetQueryFilter[];
    header: boolean;
    generation: number;
  } | null>(null);

  const showTable = info ? view === "table" : true;

  // Open (or re-open) the file and release the previous handle.
  useEffect(() => {
    const fileKey = `${root}\u0000${path}`;
    const sameFile = lastFileKeyRef.current === fileKey;
    lastFileKeyRef.current = fileKey;
    openAbortRef.current?.abort();
    gridInFlightRef.current.forEach((controller) => controller.abort());
    gridInFlightRef.current.clear();
    gridCacheRef.current = new Map();
    gridRowCountRef.current = 0;
    gridContextRef.current = null;
    treeAbortRef.current?.abort();
    nodeAbortRef.current.forEach((controller) => controller.abort());
    nodeAbortRef.current.clear();
    bulkAbortRef.current?.abort();
    bulkAbortRef.current = null;
    sourceAbortRef.current?.abort();
    sourceAbortRef.current = null;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
    const previousId = handleIdRef.current;
    handleIdRef.current = null;
    if (previousId) void closeDataset(previousId);

    const controller = new AbortController();
    openAbortRef.current = controller;
    setOpening(true);
    setOpenError(null);
    setInfo(null);
    setTableColumns([]);
    setGridRowCount(0);
    setGridVersion((value) => value + 1);
    setTableMeta({ truncated: false, errors: [] });
    setNodes({});
    setExpanded(new Set());
    setTableError(null);
    setTreeError(null);
    setTreeNotice(null);
    setSelectedPath("");
    setTreeFilter("");
    setLoadingPaths(new Set());
    setBulkLoading(false);
    setDetailCopied(null);
    setSourceData(null);
    setSourceLoading(false);
    setSourceError(null);
    setDetailLoading(false);
    setDetailIncomplete(false);
    setSort(null);
    setFilters([]);
    setSearch("");
    setSearchInput("");
    setHiddenColumns(new Set());
    if (!sameFile) {
      setTablePath("");
      setView(initialView ?? (detectedFormat && isJsonDocumentFormat(detectedFormat) ? "tree" : "table"));
    }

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
    nodeAbortRef.current.forEach((controller) => controller.abort());
    nodeAbortRef.current.clear();
    bulkAbortRef.current?.abort();
    bulkAbortRef.current = null;
    sourceAbortRef.current?.abort();
    sourceAbortRef.current = null;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
    gridInFlightRef.current.forEach((controller) => controller.abort());
    gridInFlightRef.current.clear();
    const id = handleIdRef.current;
    handleIdRef.current = null;
    if (id) void closeDataset(id);
  }, []);

  // Debounce the cross-column search box.
  useEffect(() => {
    if (searchInput === search) return;
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  const requestGridRange = useCallback(async (offset: number, limit: number, chunkStart: number) => {
    const context = gridContextRef.current;
    if (!context || offset < 0 || limit <= 0) return;
    if (gridInFlightRef.current.has(chunkStart)) return;
    const controller = new AbortController();
    gridInFlightRef.current.set(chunkStart, controller);
    setTableLoading(true);
    try {
      const next = await fetchDatasetTable(
        context.id,
        {
          limit,
          offset,
          sort: context.sort,
          desc: context.desc,
          q: context.q,
          filters: context.filters,
          header: context.header,
          path: context.path,
        },
        controller.signal,
      );
      if (controller.signal.aborted || context.generation !== gridGenerationRef.current) return;
      if (next.rows.length === 0 && (next.total ?? 0) > offset) {
        // Avoid retrying the same offset forever when a row cannot be returned.
        gridCacheRef.current.set(offset, { data: {} });
      }
      for (let index = 0; index < next.rows.length; index += 1) {
        gridCacheRef.current.set(offset + index, {
          data: next.rows[index],
          line: next.rowLines[index],
        });
      }
      if (next.total != null) {
        const total = next.total;
        if (gridRowCountRef.current !== total) {
          gridRowCountRef.current = total;
          setGridRowCount(total);
        }
      } else if (next.rows.length > 0) {
        const tail = offset + next.rows.length;
        const grown = next.hasMore
          ? Math.max(gridRowCountRef.current, tail + GRID_WINDOW_ROWS)
          : Math.max(gridRowCountRef.current, tail);
        if (grown !== gridRowCountRef.current) {
          gridRowCountRef.current = grown;
          setGridRowCount(grown);
        }
      }
      if (next.columns.length > 0) {
        setTableColumns((current) => (sameDatasetColumns(current, next.columns) ? current : next.columns));
        setFilterColumn((current) => (
          current && next.columns.some((column) => column.name === current)
            ? current
            : next.columns[0]?.name ?? ""
        ));
      }
      setTableMeta((current) => ({
        truncated: current.truncated || next.truncated,
        errors: next.errors && next.errors.length > 0 ? next.errors : current.errors,
      }));
      setTableError(null);
      setGridVersion((value) => value + 1);
    } catch (error) {
      if (controller.signal.aborted) return;
      setTableError(message(error, t("preview.dataset.loadFailed")));
    } finally {
      if (gridInFlightRef.current.get(chunkStart) === controller) {
        gridInFlightRef.current.delete(chunkStart);
      }
      if (gridInFlightRef.current.size === 0) setTableLoading(false);
    }
  }, [t]);

  const ensureGridRange = useCallback((startRow: number, endRow: number) => {
    const context = gridContextRef.current;
    const total = gridRowCountRef.current;
    if (!context || total <= 0) return;
    const start = Math.max(0, Math.min(startRow, total - 1));
    const end = Math.max(start + 1, Math.min(endRow, total));
    const firstChunk = Math.floor(start / GRID_WINDOW_ROWS) * GRID_WINDOW_ROWS;
    for (let chunkStart = firstChunk; chunkStart < end; chunkStart += GRID_WINDOW_ROWS) {
      if (gridInFlightRef.current.size >= GRID_MAX_CONCURRENT) break;
      if (gridInFlightRef.current.has(chunkStart)) continue;
      const chunkEnd = Math.min(chunkStart + GRID_WINDOW_ROWS, total);
      let missing = -1;
      for (let index = chunkStart; index < chunkEnd; index += 1) {
        if (!gridCacheRef.current.has(index)) {
          missing = index;
          break;
        }
      }
      if (missing === -1) continue;
      void requestGridRange(missing, chunkEnd - missing, chunkStart);
    }
  }, [requestGridRange]);

  // Reload the first window when the file/query changes; later windows are
  // requested on scroll from the virtualized grid (no explicit pages).
  useEffect(() => {
    for (const controller of gridInFlightRef.current.values()) controller.abort();
    gridInFlightRef.current.clear();
    if (!info || !showTable || !active) return;
    const generation = ++gridGenerationRef.current;
    gridCacheRef.current = new Map();
    gridRowCountRef.current = 0;
    setGridRowCount(0);
    setTableColumns(info.columns ?? []);
    setTableMeta({ truncated: false, errors: [] });
    setTableError(null);
    setTableLoading(true);
    setGridVersion((value) => value + 1);
    gridLastRangeRef.current = { start: 0, end: 40 };
    gridContextRef.current = {
      id: info.id,
      path: isJsonDocumentFormat(info.format) ? tablePath : null,
      sort: sort?.column ?? null,
      desc: sort?.desc ?? false,
      q: search || null,
      filters,
      header,
      generation,
    };
    void requestGridRange(0, GRID_WINDOW_ROWS, 0);
    return () => {
      for (const controller of gridInFlightRef.current.values()) controller.abort();
      gridInFlightRef.current.clear();
    };
  }, [info, showTable, active, sort, search, filters, header, tablePath, reloadKey, requestGridRange]);

  useEffect(() => {
    if (!showTable || gridVersion === 0) return;
    ensureGridRange(gridLastRangeRef.current.start, gridLastRangeRef.current.end);
  }, [ensureGridRange, gridRowCount, gridVersion, showTable]);

  const handleGridScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const visible = Math.ceil(element.clientHeight / GRID_ROW_HEIGHT);
    const overscan = 12;
    const start = Math.max(0, Math.floor(element.scrollTop / GRID_ROW_HEIGHT) - overscan);
    const end = start + visible + overscan * 2;
    gridLastRangeRef.current = { start, end };
    ensureGridRange(start, end);
  }, [ensureGridRange]);

  const loadTreeChildren = useCallback(async (node: JsonNode, append = false) => {
    if (!info || !isContainerNode(node)) return;
    const nodePath = node.path;
    if (!append && node.children !== undefined) return;
    if (append && !node.hasMore) return;
    nodeAbortRef.current.get(nodePath)?.abort();
    const controller = new AbortController();
    nodeAbortRef.current.set(nodePath, controller);
    setLoadingPaths((previous) => {
      const next = new Set(previous);
      next.add(nodePath);
      return next;
    });
    const offset = append ? (node.children?.length ?? 0) : 0;
    try {
      const page = await fetchDatasetTree(info.id, nodePath, TREE_PAGE_SIZE, controller.signal, offset);
      if (controller.signal.aborted) return;
      setNodes((current) => mergeNodePage(current, nodePath, page, append));
    } catch (error) {
      if (controller.signal.aborted) return;
      setTreeError(message(error, t("preview.dataset.loadFailed")));
    } finally {
      if (nodeAbortRef.current.get(nodePath) === controller) {
        nodeAbortRef.current.delete(nodePath);
        setLoadingPaths((previous) => {
          if (!previous.has(nodePath)) return previous;
          const next = new Set(previous);
          next.delete(nodePath);
          return next;
        });
      }
    }
  }, [info, t]);

  // JSON document root page.
  useEffect(() => {
    if (!info || info.kind !== "json") return;
    let cancelled = false;
    const controller = new AbortController();
    treeAbortRef.current = controller;
    setTreeLoading(true);
    setTreeError(null);
    setTreeNotice(null);
    (async () => {
      try {
        const node = await fetchDatasetTree(info.id, "", TREE_PAGE_SIZE, controller.signal, 0);
        if (cancelled || controller.signal.aborted) return;
        setNodes(indexTree(node));
        setExpanded(new Set([""]));
        setSelectedPath("");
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

  const sourceUrl = info
    ? `/api/files/${encodeFilePathForApi(info.path)}?type=read`
    : null;

  useEffect(() => {
    if (!info || view !== "source" || !active || !sourceUrl || sourceData) return;
    const controller = new AbortController();
    sourceAbortRef.current = controller;
    setSourceLoading(true);
    setSourceError(null);
    (async () => {
      try {
        const response = await apiFetch(sourceUrl, { signal: controller.signal });
        const body = await response.json().catch(() => null) as (SourceChunk & { error?: string }) | null;
        if (controller.signal.aborted) return;
        if (!response.ok || !body) throw new Error(body?.error ?? `HTTP ${response.status}`);
        setSourceData(body);
        setSourceLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setSourceLoading(false);
        setSourceError(message(error, t("preview.dataset.loadFailed")));
      }
    })();
    return () => controller.abort();
  }, [active, info, sourceData, sourceUrl, t, view]);

  const loadMoreSource = useCallback(async () => {
    if (!sourceUrl || !sourceData?.truncated) return;
    sourceAbortRef.current?.abort();
    const controller = new AbortController();
    sourceAbortRef.current = controller;
    setSourceLoading(true);
    setSourceError(null);
    try {
      const separator = sourceUrl.includes("?") ? "&" : "?";
      const response = await apiFetch(`${sourceUrl}${separator}offset=${sourceData.nextOffset}`, { signal: controller.signal });
      const body = await response.json().catch(() => null) as (SourceChunk & { error?: string }) | null;
      if (controller.signal.aborted) return;
      if (!response.ok || !body) throw new Error(body?.error ?? `HTTP ${response.status}`);
      setSourceData((current) => current
        ? {
            ...current,
            content: current.content + body.content,
            nextOffset: body.nextOffset,
            truncated: body.truncated,
          }
        : body);
      setSourceLoading(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      setSourceLoading(false);
      setSourceError(message(error, t("preview.dataset.loadFailed")));
    }
  }, [sourceData, sourceUrl, t]);

  const columns = tableColumns.length > 0 ? tableColumns : info?.columns ?? [];
  const visibleColumns = useMemo(() => {
    const shown = columns.filter((column) => !hiddenColumns.has(column.name));
    return shown.length > 0 ? shown : columns;
  }, [columns, hiddenColumns]);
  const loadedRowCount = gridCacheRef.current.size;
  const gridRows = useMemo(
    () => Array.from({ length: gridRowCount }, (_, index) => index),
    [gridRowCount],
  );
  const gridSortColumns = useMemo<readonly SortColumn[]>(
    () => (sort ? [{ columnKey: sort.column, direction: sort.desc ? "DESC" : "ASC" }] : []),
    [sort],
  );
  const gridColumns = useMemo<readonly Column<number>[]>(() => {
    const next: Column<number>[] = [
      {
        key: "__row",
        name: "#",
        width: 56,
        minWidth: 56,
        maxWidth: 56,
        frozen: true,
        resizable: false,
        sortable: false,
        draggable: false,
        headerCellClass: "dataset-grid-align-end",
        cellClass: "dataset-grid-align-end",
        renderCell: ({ row }) => <span className="dataset-grid-row-number">{row + 1}</span>,
      },
    ];
    for (const column of visibleColumns) {
      const alignClass = column.type === "number" ? "dataset-grid-align-end" : undefined;
      next.push({
        key: column.name,
        name: (
          <span className="dataset-grid-header">
            <span className="dataset-grid-header-name">{column.name}</span>
            <span className="sqlite-col-type">{column.type}</span>
          </span>
        ),
        width: datasetColumnWidth(column),
        minWidth: 90,
        resizable: true,
        sortable: true,
        draggable: false,
        headerCellClass: alignClass,
        cellClass: alignClass,
        renderCell: ({ row }) => {
          const record = gridCacheRef.current.get(row);
          if (!record) {
            return <span className="dataset-grid-placeholder" aria-hidden="true">…</span>;
          }
          const cell = datasetCell(
            record.data[column.name],
            Object.prototype.hasOwnProperty.call(record.data, column.name),
          );
          return (
            <span
              className="dataset-grid-cell"
              data-kind={cell.kind}
              title={cell.text.length > 120 ? undefined : cell.text}
            >
              {cell.text}
            </span>
          );
        },
      });
    }
    return next;
    // gridVersion invalidates renderCell closures after each loaded window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleColumns, gridVersion]);

  const handleSortColumnsChange = useCallback((next: readonly SortColumn[]) => {
    const first = next[0];
    setSort(first ? { column: first.columnKey, desc: first.direction === "DESC" } : null);
  }, []);

  const changeHeader = (next: boolean) => {
    setHeader(next);
    onHeaderChange?.(next);
    setSort(null);
    setFilters([]);
    setHiddenColumns(new Set());
  };

  const changeView = (next: DatasetView) => {
    setView(next);
    onViewChange?.(next);
    setTableError(null);
  };

  const selectNode = useCallback((node: JsonNode) => {
    setSelectedPath(node.path);
    setDetailCopied(null);
  }, []);

  const toggleNode = (node: JsonNode) => {
    const nodePath = node.path;
    if (expanded.has(nodePath)) {
      const isDescendant = (path: string) => path !== nodePath && path.startsWith(`${nodePath}/`);
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(nodePath);
        for (const path of next) {
          if (isDescendant(path)) next.delete(path);
        }
        return next;
      });
      nodeAbortRef.current.forEach((controller, path) => {
        if (path === nodePath || isDescendant(path)) {
          controller.abort();
          nodeAbortRef.current.delete(path);
        }
      });
      setLoadingPaths((current) => {
        if (current.size === 0) return current;
        const next = new Set(current);
        for (const path of next) {
          if (path === nodePath || isDescendant(path)) next.delete(path);
        }
        return next;
      });
      // Drop descendants so a huge tree does not stay in browser memory.
      setNodes((current) => {
        const kept: Record<string, JsonNode> = {};
        for (const [key, value] of Object.entries(current)) {
          if (key === nodePath || !isDescendant(key)) kept[key] = value;
        }
        return kept;
      });
      setSelectedPath((current) => {
        if (current === nodePath) return current;
        return isDescendant(current) ? nodePath : current;
      });
      return;
    }
    const next = new Set(expanded);
    next.add(nodePath);
    setExpanded(next);
    setSelectedPath(nodePath);
    if (node.children === undefined) void loadTreeChildren(node, false);
  };

  const collapseAll = () => {
    bulkAbortRef.current?.abort();
    bulkAbortRef.current = null;
    nodeAbortRef.current.forEach((controller) => controller.abort());
    nodeAbortRef.current.clear();
    setBulkLoading(false);
    setLoadingPaths(new Set());
    setExpanded(new Set());
    setSelectedPath("");
    setTreeNotice(null);
    setNodes((current) => (current[""] ? { "": current[""] } : current));
  };

  const expandAll = useCallback(async () => {
    if (!info || info.kind !== "json") return;
    const root = nodes[""];
    if (!root) return;
    bulkAbortRef.current?.abort();
    const controller = new AbortController();
    bulkAbortRef.current = controller;
    setBulkLoading(true);
    setTreeError(null);
    setTreeNotice(null);
    const nextNodes: Record<string, JsonNode> = { ...nodes };
    const nextExpanded = new Set(expanded);
    const queue: string[] = [""];
    let requests = 0;
    let hitBudget = false;
    try {
      while (queue.length > 0 && !controller.signal.aborted) {
        if (Object.keys(nextNodes).length >= EXPAND_ALL_NODE_BUDGET || requests >= EXPAND_ALL_REQUEST_BUDGET) {
          hitBudget = true;
          break;
        }
        const nodePath = queue.shift();
        if (nodePath === undefined) break;
        let current = nextNodes[nodePath];
        if (!current || !isContainerNode(current)) continue;
        nextExpanded.add(nodePath);
        if (current.children === undefined) {
          requests += 1;
          const page = await fetchDatasetTree(info.id, nodePath, TREE_PAGE_SIZE, controller.signal, 0);
          if (controller.signal.aborted) return;
          const merged = mergeNodePage(nextNodes, nodePath, page, false);
          for (const [key, value] of Object.entries(merged)) nextNodes[key] = value;
          current = nextNodes[nodePath];
        }
        for (const child of current?.children ?? []) {
          if (isContainerNode(child)) queue.push(child.path);
        }
      }
      if (controller.signal.aborted) return;
      setNodes((currentNodes) => ({ ...currentNodes, ...nextNodes }));
      setExpanded((currentExpanded) => {
        const merged = new Set(currentExpanded);
        nextExpanded.forEach((path) => merged.add(path));
        return merged;
      });
      if (hitBudget) setTreeNotice(t("preview.dataset.moreChildren"));
    } catch (error) {
      if (controller.signal.aborted) return;
      setTreeError(message(error, t("preview.dataset.loadFailed")));
    } finally {
      if (bulkAbortRef.current === controller) {
        bulkAbortRef.current = null;
        setBulkLoading(false);
      }
    }
  }, [expanded, info, nodes, t]);

  const openNodeTable = (node: JsonNode) => {
    setTablePath(node.path);
    changeView("table");
  };

  const copyNodePath = (node: JsonNode) => {
    void copyText(node.path || "/");
  };

  const copyNodeValue = (node: JsonNode) => {
    void copyText(nodeClipboardValue(node));
  };

  const copyDetail = (kind: "path" | "value", text: string) => {
    void copyText(text).then(() => {
      setDetailCopied(kind);
      window.setTimeout(() => {
        setDetailCopied((current) => (current === kind ? null : current));
      }, 1500);
    });
  };

  const valueAt = (row: Record<string, unknown>, column: DatasetColumn) => {
    const present = Object.prototype.hasOwnProperty.call(row, column.name);
    return datasetCell(row[column.name], present);
  };

  const loadedTableRows = () => Array.from(gridCacheRef.current.entries())
    .sort(([left], [right]) => left - right)
    .map(([, record]) => record.data);

  const copyPage = () => {
    const rows = loadedTableRows();
    if (rows.length === 0) return;
    void copyText(datasetRowsToCsv(columns, rows)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const renderTable = () => (
    <>
      <div className="dataset-toolbar dataset-table-toolbar">
        <div className="dataset-toolbar-group">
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
        </div>
        <div className="dataset-toolbar-group dataset-toolbar-actions">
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
        <button type="button" className="sqlite-action-button" onClick={copyPage} disabled={loadedRowCount === 0}>
          {copied ? t("preview.dataset.copied") : t("preview.dataset.copy")}
        </button>
        <button
          type="button"
          className="sqlite-action-button"
          disabled={loadedRowCount === 0}
          onClick={() => {
            const rows = loadedTableRows();
            if (rows.length > 0) downloadText(
              datasetResultFilename(path, "csv"),
              datasetRowsToCsv(columns, rows),
              "text/csv;charset=utf-8",
            );
          }}
        >
          CSV
        </button>
        <button
          type="button"
          className="sqlite-action-button"
          disabled={loadedRowCount === 0}
          onClick={() => {
            const rows = loadedTableRows();
            if (rows.length > 0) downloadText(
              datasetResultFilename(path, "json"),
              datasetRowsToJson(rows),
              "application/json;charset=utf-8",
            );
          }}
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
      </div>

      <form
        className="sqlite-filter-form dataset-filters"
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
        }}
      >
        <span className="dataset-filter-label">{t("preview.dataset.filters")}</span>
        <select
          className="sqlite-filter-select dataset-filter-column"
          aria-label={t("preview.dataset.filterColumn")}
          title={t("preview.dataset.filterColumn")}
          value={filterColumn}
          onChange={(event) => setFilterColumn(event.target.value)}
        >
          {columns.map((column) => <option key={column.name} value={column.name}>{column.name}</option>)}
        </select>
        <select
          className="sqlite-filter-select dataset-filter-op"
          aria-label={t("preview.dataset.filters")}
          title={t("preview.dataset.filters")}
          value={filterOp}
          onChange={(event) => setFilterOp(event.target.value as DatasetFilterOp)}
        >
          {DATASET_FILTER_OPS.map((op) => (
            <option key={op} value={op}>{t(FILTER_OP_LABEL[op])}</option>
          ))}
        </select>
        {filterOp !== "empty" && filterOp !== "notEmpty" && (
          <input
            className="sqlite-filter-value dataset-filter-value"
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
          className="sqlite-action-button dataset-filter-add"
          disabled={!filterColumn || (filterOp !== "empty" && filterOp !== "notEmpty" && filterValue.length === 0)}
        >
          {t("preview.dataset.addFilter")}
        </button>
        {filters.length > 0 && (
          <button
            type="button"
            className="sqlite-action-button dataset-filter-add"
            onClick={() => {
              setFilters([]);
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
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {tableError && <p className="sqlite-error">{tableError}</p>}
      {tableMeta.errors.length > 0 && (
        <div className="dataset-errors" role="status">
          <span>{t("preview.dataset.errors", { count: tableMeta.errors.length })}</span>
          {tableMeta.errors.slice(0, 5).map((error) => (
            <span key={error.line} className="dataset-error-line">
              {t("preview.dataset.badLine", { line: error.line })}: {error.message}
            </span>
          ))}
        </div>
      )}
      {tableMeta.truncated && <p className="sqlite-truncated">{t("preview.dataset.truncated")}</p>}

      <div className="sqlite-table-head dataset-table-head">
        <span className="sqlite-muted">
          {gridRowCount > 0
            ? t("preview.dataset.loadedRows", { loaded: loadedRowCount, total: gridRowCount })
            : ""}
        </span>
        {tableLoading && gridRowCount > 0 && (
          <span className="sqlite-muted">{t("preview.loading")}</span>
        )}
      </div>

      {tableLoading && gridRowCount === 0 ? (
        <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>
      ) : columns.length === 0 ? (
        <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>
      ) : gridRowCount === 0 ? (
        <p className="sqlite-muted dataset-status">{t("preview.dataset.noMatches")}</p>
      ) : (
        <div className="sqlite-grid-wrap dataset-grid-wrap">
          <DataGrid
            className="dataset-rdg"
            columns={gridColumns}
            rows={gridRows}
            getRowKey={(row) => row}
            rowHeight={GRID_ROW_HEIGHT}
            headerRowHeight={32}
            sortColumns={gridSortColumns}
            onSortColumnsChange={handleSortColumnsChange}
            onScroll={handleGridScroll}
            aria-label={path}
          />
        </div>
      )}
    </>
  );

  const treeFilterQuery = treeFilter.trim().toLowerCase();
  const treeFilterState = useMemo(() => {
    if (!treeFilterQuery || !nodes[""]) return null;
    const visible = new Set<string>();
    const autoExpanded = new Set<string>();
    let matches = 0;
    const visit = (node: JsonNode, parentKind?: JsonNode["kind"]): boolean => {
      const current = nodes[node.path] ?? node;
      const label = nodeDisplayName(current, parentKind).toLowerCase();
      const scalar = isContainerNode(current) ? "" : nodeScalarText(current).toLowerCase();
      const ownMatch = label.includes(treeFilterQuery) || scalar.includes(treeFilterQuery);
      let childMatch = false;
      for (const child of current.children ?? []) {
        if (visit(child, current.kind)) childMatch = true;
      }
      if (ownMatch || childMatch) {
        visible.add(current.path);
        if (childMatch) autoExpanded.add(current.path);
        if (ownMatch) matches += 1;
        return true;
      }
      return false;
    };
    visit(nodes[""], undefined);
    return { visible, autoExpanded, matches };
  }, [nodes, treeFilterQuery]);

  const selectedNode = selectedPath ? nodes[selectedPath] : nodes[""];
  const selectedParentKind = selectedNode && selectedNode.path
    ? nodes[parentPointerPath(selectedNode.path)]?.kind
    : undefined;

  useEffect(() => {
    if ((view !== "tree" && view !== "column") || !info || !selectedNode || !isContainerNode(selectedNode)) {
      setDetailLoading(false);
      setDetailIncomplete(false);
      return;
    }
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;
    let cancelled = false;
    let localNodes: Record<string, JsonNode> = { ...nodes };
    let requests = 0;
    const initial = findMissingDetailPath(localNodes, selectedNode.path);
    if (!initial.missing) {
      setDetailLoading(false);
      setDetailIncomplete(initial.incomplete);
      detailAbortRef.current = null;
      return;
    }
    setDetailLoading(true);
    void (async () => {
      let incomplete = false;
      try {
        while (!cancelled && !controller.signal.aborted) {
          const scan = findMissingDetailPath(localNodes, selectedNode.path);
          if (!scan.missing) {
            incomplete = scan.incomplete;
            break;
          }
          if (requests >= DETAIL_SUBTREE_REQUEST_BUDGET) {
            incomplete = true;
            break;
          }
          const missing = scan.missing;
          requests += 1;
          setLoadingPaths((previous) => {
            if (previous.has(missing)) return previous;
            const next = new Set(previous);
            next.add(missing);
            return next;
          });
          try {
            const page = await fetchDatasetTree(info.id, missing, TREE_PAGE_SIZE, controller.signal, 0);
            if (cancelled || controller.signal.aborted) return;
            localNodes = mergeNodePage(localNodes, missing, page, false);
            setNodes((current) => mergeNodePage(current, missing, page, false));
          } finally {
            setLoadingPaths((previous) => {
              if (!previous.has(missing)) return previous;
              const next = new Set(previous);
              next.delete(missing);
              return next;
            });
          }
        }
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        setTreeError(message(error, t("preview.dataset.loadFailed")));
      } finally {
        if (!cancelled) {
          setDetailLoading(false);
          setDetailIncomplete(incomplete);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      if (detailAbortRef.current === controller) detailAbortRef.current = null;
    };
  }, [info, selectedNode?.path, t, view]);

  const detailJsonValue = useMemo(() => {
    if (!selectedNode) return null;
    if (!isContainerNode(selectedNode)) return selectedNode.value ?? null;
    const build = (nodePath: string): unknown => {
      const node = nodes[nodePath];
      if (!node) return null;
      if (!isContainerNode(node)) return node.value ?? null;
      const children = node.children ?? [];
      if (node.kind === "array") return children.map((child) => build(child.path));
      const object: Record<string, unknown> = {};
      for (const child of children) {
        const token = unescapePointerToken(child.path.slice(child.path.lastIndexOf("/") + 1));
        object[token] = build(child.path);
      }
      return object;
    };
    return build(selectedNode.path);
  }, [nodes, selectedNode]);

  const detailJson = useMemo(
    () => detailJsonValue === undefined ? "null" : JSON.stringify(detailJsonValue, null, 2),
    [detailJsonValue],
  );
  const detailNeedsLoading = useMemo(() => {
    if (!selectedNode || !isContainerNode(selectedNode)) return false;
    return findMissingDetailPath(nodes, selectedNode.path).missing !== null;
  }, [nodes, selectedNode]);

  useEffect(() => {
    if (view !== "column") return;
    const element = columnScrollRef.current;
    if (!element) return;
    element.scrollLeft = element.scrollWidth;
  }, [view, selectedPath, nodes]);

  const containerSummary = (node: JsonNode): string | null => {
    const count = node.total ?? node.children?.length;
    if (node.kind === "object" && count != null) return t("preview.dataset.keys", { count });
    if (node.kind === "array" && count != null) return t("preview.dataset.items", { count });
    return null;
  };

  const kindBadgeLabel = (node: JsonNode): string => {
    const summary = containerSummary(node);
    return summary ? `${node.kind} · ${summary}` : node.kind;
  };

  const detailMetaLabel = (node: JsonNode): string | null => {
    const summary = containerSummary(node);
    if (summary) return summary;
    if (node.kind === "string" && typeof node.value === "string") {
      return t("preview.dataset.characters", { count: node.value.length });
    }
    return null;
  };

  const renderNode = (node: JsonNode, depth: number, parentKind?: JsonNode["kind"]): ReactNode => {
    const current = nodes[node.path] ?? node;
    if (treeFilterState && !treeFilterState.visible.has(current.path)) return null;
    const isContainer = isContainerNode(current);
    const isExpanded = treeFilterState
      ? treeFilterState.autoExpanded.has(current.path) || expanded.has(current.path)
      : expanded.has(current.path);
    const children = current.children ?? [];
    const selected = selectedPath === current.path;
    const loading = loadingPaths.has(current.path);
    const name = nodeDisplayName(current, parentKind);
    const scalarText = isContainer ? "" : nodeScalarText(current);
    const scalarPreview = shortenText(scalarText, 240);
    const rowLabel = name === "/" ? "/" : name;
    return (
      <div key={current.path || "/"} className="dataset-tree-node" role="none">
        <div
          className="dataset-tree-row"
          data-selected={selected ? "true" : undefined}
          data-kind={current.kind}
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={isContainer ? isExpanded : undefined}
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          onClick={() => selectNode(current)}
          onDoubleClick={() => { if (isContainer) toggleNode(current); }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (isContainer) toggleNode(current);
              else selectNode(current);
            } else if (event.key === "ArrowRight" && isContainer && !isExpanded) {
              event.preventDefault();
              toggleNode(current);
            } else if (event.key === "ArrowLeft" && isContainer && isExpanded) {
              event.preventDefault();
              toggleNode(current);
            }
          }}
        >
          {isContainer ? (
            <button
              type="button"
              className="dataset-tree-toggle"
              onClick={(event) => {
                event.stopPropagation();
                toggleNode(current);
              }}
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? t("i18n.collapse") : t("i18n.expand")} ${rowLabel}`}
            >
              <ChevronIcon expanded={isExpanded} />
            </button>
          ) : (
            <span className="dataset-tree-spacer" aria-hidden="true" />
          )}
          <span className={`dataset-tree-key${parentKind === "array" ? " dataset-tree-index" : ""}`}>
            {name}
          </span>
          <span className="dataset-tree-kind" data-kind={current.kind}>{kindBadgeLabel(current)}</span>
          {!isContainer && (
            <span className="dataset-tree-value" data-kind={current.kind} title={shortenText(scalarText, 2000)}>
              {scalarPreview}
            </span>
          )}
          {isContainer && loading && !isExpanded && (
            <span className="dataset-tree-loading">{t("preview.loading")}</span>
          )}
          <span className="dataset-tree-actions">
            <button
              type="button"
              className="dataset-tree-action"
              title={t("preview.dataset.copyPath")}
              aria-label={`${t("preview.dataset.copyPath")}: ${nodeBreadcrumb(current)}`}
              onClick={(event) => {
                event.stopPropagation();
                copyNodePath(current);
              }}
            >
              <CopyIcon />
            </button>
            {isContainer ? (
              <button
                type="button"
                className="dataset-tree-action dataset-tree-table"
                title={t("preview.dataset.arrayTable")}
                aria-label={`${t("preview.dataset.arrayTable")}: ${nodeBreadcrumb(current)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  openNodeTable(current);
                }}
              >
                <TableIcon />
              </button>
            ) : (
              <button
                type="button"
                className="dataset-tree-action"
                title={t("preview.dataset.copyValue")}
                aria-label={`${t("preview.dataset.copyValue")}: ${nodeBreadcrumb(current)}`}
                onClick={(event) => {
                  event.stopPropagation();
                  copyNodeValue(current);
                }}
              >
                <CopyIcon />
              </button>
            )}
          </span>
        </div>
        {isContainer && isExpanded && (
          <div className="dataset-tree-children" role="group">
            {children.map((child) => renderNode(child, depth + 1, current.kind))}
            {current.hasMore && (
              <div className="dataset-tree-more">
                <button
                  type="button"
                  className="sqlite-action-button dataset-tree-more-button"
                  disabled={loading}
                  onClick={() => void loadTreeChildren(current, true)}
                >
                  {loading ? t("preview.loading") : t("preview.dataset.loadMore")}
                </button>
                {current.total != null && (
                  <span className="dataset-tree-more-count">
                    {Math.max(0, current.total - children.length)}
                  </span>
                )}
              </div>
            )}
            {children.length === 0 && loading && (
              <div className="dataset-tree-more">{t("preview.loading")}</div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderDetail = (): ReactNode => {
    if (!selectedNode) return null;
    const isContainer = isContainerNode(selectedNode);
    const name = nodeDisplayName(selectedNode, selectedParentKind);
    const meta = detailMetaLabel(selectedNode);
    const displayJson = detailJson.length > DETAIL_JSON_DISPLAY_LIMIT
      ? shortenText(detailJson, DETAIL_JSON_DISPLAY_LIMIT)
      : detailJson;
    const detailWaiting = isContainer && (detailLoading || (detailNeedsLoading && !treeError));
    return (
      <aside className="dataset-detail" aria-label={t("preview.dataset.detailPreview")}>
        <div className="dataset-detail-head">
          <div className="dataset-detail-title">
            <span className="dataset-detail-name" title={nodeBreadcrumb(selectedNode)}>{name}</span>
            <span className="dataset-tree-kind" data-kind={selectedNode.kind}>{selectedNode.kind}</span>
          </div>
          <div className="dataset-detail-actions">
            <button
              type="button"
              className="sqlite-action-button dataset-detail-action"
              onClick={() => copyDetail("path", selectedNode.path || "/")}
            >
              {detailCopied === "path" ? t("i18n.copied") : t("preview.dataset.copyPath")}
            </button>
            <button
              type="button"
              className="sqlite-action-button dataset-detail-action"
              disabled={detailWaiting}
              onClick={() => copyDetail("value", detailJson)}
            >
              {detailCopied === "value" ? t("i18n.copied") : t("preview.dataset.copyValue")}
            </button>
          </div>
        </div>
        <div className="dataset-detail-meta">
          <span>{t("preview.dataset.detailType")}: <strong>{selectedNode.kind}</strong></span>
          {meta && <span>{meta}</span>}
        </div>
        <div className="dataset-detail-path">
          <span className="dataset-detail-label">{t("preview.dataset.detailPath")}</span>
          <code title={selectedNode.path || "/"}>{nodeBreadcrumb(selectedNode)}</code>
        </div>
        <div className="dataset-detail-preview">
          <div className="dataset-detail-label">{t("preview.dataset.detailPreview")}</div>
          {detailWaiting ? (
            <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>
          ) : (
            <pre className="dataset-detail-json">{highlightJsonText(displayJson)}</pre>
          )}
          {((isContainer && detailIncomplete) || detailJson.length > DETAIL_JSON_DISPLAY_LIMIT) && !detailWaiting && (
            <p className="dataset-detail-note">{t("preview.dataset.truncated")}</p>
          )}
        </div>
      </aside>
    );
  };

  const renderWorkspace = (main: ReactNode) => (
    <>
      {treeError && <p className="sqlite-error">{treeError}</p>}
      {treeNotice && <p className="sqlite-muted dataset-notice">{treeNotice}</p>}
      <div className="dataset-workspace">
        <div className="dataset-workspace-main">{main}</div>
        {renderDetail()}
      </div>
    </>
  );

  const renderSource = () => {
    if (sourceError) {
      return <p className="sqlite-error">{sourceError}</p>;
    }
    if (sourceLoading && !sourceData) {
      return <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>;
    }
    if (!sourceData) {
      return <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>;
    }
    if (sourceData.binary) {
      return <p className="sqlite-muted dataset-status">{t("preview.dataset.loadFailed")}</p>;
    }
    const lines = sourceData.content.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    return (
      <div className="dataset-source-wrap">
        <div className="dataset-source" role="region" aria-label={t("i18n.source")}>
          {lines.map((line, index) => (
            <div className="dataset-source-line" key={index}>
              <span className="dataset-source-lineno" aria-hidden="true">{index + 1}</span>
              <span className="dataset-source-text">{line || " "}</span>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderTree = () => {
    const rootNode = nodes[""];
    let main: ReactNode;
    if (treeLoading && !rootNode) {
      main = <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>;
    } else if (!rootNode) {
      main = <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>;
    } else if (treeFilterState && treeFilterState.visible.size === 0) {
      main = <p className="sqlite-muted dataset-status">{t("preview.dataset.noTreeMatches")}</p>;
    } else {
      main = (
        <div className="dataset-tree" role="tree" aria-label={path}>
          {renderNode(rootNode, 0, undefined)}
        </div>
      );
    }
    return renderWorkspace(main);
  };

  const renderColumnRow = (
    child: JsonNode,
    parent: JsonNode,
    activePath: string | undefined,
  ): ReactNode => {
    const childCurrent = nodes[child.path] ?? child;
    const selected = child.path === activePath;
    const isContainer = isContainerNode(childCurrent);
    const preview = isContainer
      ? kindBadgeLabel(childCurrent)
      : shortenText(nodeScalarText(childCurrent), 80);
    return (
      <button
        type="button"
        key={child.path}
        className="dataset-column-row"
        role="option"
        aria-selected={selected}
        data-selected={selected ? "true" : undefined}
        onClick={() => selectNode(childCurrent)}
      >
        <span className={`dataset-tree-key${parent.kind === "array" ? " dataset-tree-index" : ""}`}>
          {nodeDisplayName(childCurrent, parent.kind)}
        </span>
        <span className="dataset-column-summary" data-kind={childCurrent.kind}>{preview}</span>
      </button>
    );
  };

  const renderColumn = () => {
    const rootNode = nodes[""];
    let main: ReactNode;
    if (treeLoading && !rootNode) {
      main = <p className="sqlite-muted dataset-status">{t("preview.loading")}</p>;
    } else if (!rootNode) {
      main = <p className="sqlite-muted dataset-status">{t("preview.dataset.empty")}</p>;
    } else if (!isContainerNode(rootNode)) {
      main = (
        <div className="dataset-columns" ref={columnScrollRef}>
          <div className="dataset-column">
            <div className="dataset-column-head">
              <span className="dataset-column-head-name">/</span>
              <span className="dataset-column-head-count">{rootNode.kind}</span>
            </div>
            <div className="dataset-column-list">
              <button type="button" className="dataset-column-row" role="option" aria-selected="true" data-selected="true" onClick={() => selectNode(rootNode)}>
                <span className="dataset-tree-key">/</span>
                <span className="dataset-column-summary" data-kind={rootNode.kind}>{shortenText(nodeScalarText(rootNode), 80)}</span>
              </button>
            </div>
          </div>
        </div>
      );
    } else {
      const segments = selectedPath ? selectedPath.slice(1).split("/") : [];
      const columns: Array<{ node: JsonNode; parentKind?: JsonNode["kind"]; activePath?: string }> = [];
      let currentPath = "";
      let parentKind: JsonNode["kind"] | undefined;
      for (let index = 0; index <= segments.length; index += 1) {
        const current = nodes[currentPath];
        if (!current || !isContainerNode(current)) break;
        const nextPath = index < segments.length ? `/${segments.slice(0, index + 1).join("/")}` : undefined;
        columns.push({ node: current, parentKind, activePath: nextPath });
        if (!nextPath) break;
        const child = nodes[nextPath];
        if (!child) break;
        parentKind = current.kind;
        currentPath = nextPath;
      }
      if (columns.length === 0) {
        columns.push({ node: rootNode });
      }
      main = (
        <div className="dataset-columns" ref={columnScrollRef}>
          {columns.map(({ node, parentKind: columnParentKind, activePath }, index) => {
            const current = nodes[node.path] ?? node;
            const children = current.children;
            const loading = loadingPaths.has(current.path);
            return (
              <div className="dataset-column" key={`${current.path || "/"}-${index}`} role="listbox" aria-label={nodeBreadcrumb(current)}>
                <div className="dataset-column-head">
                  <span className="dataset-column-head-name">{nodeDisplayName(current, columnParentKind)}</span>
                  <span className="dataset-column-head-count">{containerSummary(current) ?? current.kind}</span>
                </div>
                <div className="dataset-column-list">
                  {children === undefined ? (
                    <p className="sqlite-muted dataset-column-status">{loading ? t("preview.loading") : t("preview.dataset.moreChildren")}</p>
                  ) : children.length === 0 ? (
                    <p className="sqlite-muted dataset-column-status">{t("preview.dataset.empty")}</p>
                  ) : (
                    children.map((child) => renderColumnRow(child, current, activePath))
                  )}
                  {current.hasMore && (
                    <div className="dataset-column-more-wrap">
                      <button
                        type="button"
                        className="sqlite-action-button dataset-column-more"
                        disabled={loading}
                        onClick={() => void loadTreeChildren(current, true)}
                      >
                        {loading ? t("preview.loading") : t("preview.dataset.loadMore")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }
    return renderWorkspace(main);
  };

  if (opening) {
    return <div className="dataset-status">{t("preview.loading")}</div>;
  }
  if (openError) {
    return <div className="dataset-status dataset-error">{openError}</div>;
  }
  if (!info) return null;

  const headerTools = view === "source" ? (
    <>
      {sourceData && <span className="dataset-source-meta">{sourceData.language}</span>}
      {sourceData?.truncated && (
        <button
          type="button"
          className="sqlite-action-button"
          disabled={sourceLoading}
          onClick={() => void loadMoreSource()}
        >
          {sourceLoading ? t("preview.loading") : t("preview.dataset.loadMore")}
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
    </>
  ) : view === "tree" && info.kind === "json" ? (
    <>
      <button
        type="button"
        className="sqlite-action-button"
        disabled={!nodes[""] || bulkLoading}
        onClick={() => void expandAll()}
      >
        {bulkLoading ? t("preview.loading") : t("preview.dataset.expandAll")}
      </button>
      <button
        type="button"
        className="sqlite-action-button"
        disabled={!nodes[""]}
        onClick={collapseAll}
      >
        {t("preview.dataset.collapseAll")}
      </button>
      <input
        className="sqlite-filter-input dataset-search dataset-tree-search"
        type="search"
        spellCheck={false}
        aria-label={t("preview.dataset.searchTree")}
        placeholder={t("preview.dataset.searchTree")}
        value={treeFilter}
        onChange={(event) => setTreeFilter(event.target.value)}
      />
      {treeFilterState && (
        <span className="dataset-tree-match-count">{treeFilterState.matches}</span>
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
    </>
  ) : view === "column" && info.kind === "json" ? (
    <button
      type="button"
      className="preview-icon-button"
      onClick={() => setReloadKey((value) => value + 1)}
      aria-label={t("preview.reload")}
      title={t("preview.reload")}
    >
      <ReloadIcon />
    </button>
  ) : null;

  return (
    <div className="dataset-viewer">
      <div className="dataset-header">
        <div className="dataset-header-info">
          <span className="dataset-name" title={path}>{path.split(/[\\/]/).pop() ?? path}</span>
          <span className="dataset-format-badge">{info.format}</span>
          {info.kind !== info.format && <span className="dataset-kind-badge">{info.kind}</span>}
          {onChangeFile && (
            <button
              type="button"
              className="sqlite-action-button dataset-change-file"
              onClick={onChangeFile}
              title={t("preview.dataset.changeFile")}
            >
              {t("preview.dataset.changeFile")}
            </button>
          )}
        </div>
        <div className="dataset-header-tools">{headerTools}</div>
        <div className="dataset-view-switch" role="tablist" aria-label={t("preview.dataset.view")}>
          {info.kind === "json" && (
            <>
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
                aria-selected={view === "column"}
                className="sqlite-page-button"
                onClick={() => { setTablePath(""); changeView("column"); }}
              >
                {t("preview.dataset.viewColumn")}
              </button>
            </>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={view === "table"}
            className="sqlite-page-button"
            onClick={() => { setTablePath(""); changeView("table"); }}
          >
            {t("preview.dataset.viewTable")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "source"}
            className="sqlite-page-button"
            onClick={() => changeView("source")}
          >
            {t("i18n.source")}
          </button>
        </div>
      </div>
      <div className="dataset-content">
        {showTable ? renderTable() : view === "source" ? renderSource() : view === "column" ? renderColumn() : renderTree()}
      </div>
    </div>
  );
}

