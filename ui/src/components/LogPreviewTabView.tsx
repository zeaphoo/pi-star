"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/messages/en";
import type { LogPreviewTab, LogSourceSelection } from "@/lib/preview-workspace";
import {
  LogClientError,
  fetchLogFile,
  fetchLogSources,
  fetchLogTask,
  type LogFileInfo,
  type LogFileResponse,
  type LogRunInfo,
  type LogSources,
  type LogTaskResponse,
} from "@/lib/log-client";
import {
  MAX_LOG_LINES,
  MAX_LOG_RETRIES,
  applyLogResponse,
  clearLogStreamView,
  emptyLogStream,
  nextLogPollDelay,
  type LogStreamState,
} from "@/lib/log-stream";
import { LOG_LEVELS, type LogLevel } from "@/lib/log-level";
import { filterLogRows, parseLogSegments, type LogViewRow, type MatchRange } from "@/lib/log-view";
import { formatSqliteBytes } from "@/lib/sqlite-types";

interface Props {
  root: string;
  tab: LogPreviewTab;
  active?: boolean;
  onChange: (next: LogPreviewTab) => void;
  onSelectSource?: (selection: LogSourceSelection) => void;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenPreview?: (url: string) => void;
}

type LevelFilter = "all" | LogLevel;

const LEVEL_LABEL: Record<LevelFilter, MessageKey> = {
  all: "preview.log.levelAll",
  error: "preview.log.level.error",
  warn: "preview.log.level.warn",
  info: "preview.log.level.info",
  debug: "preview.log.level.debug",
  other: "preview.log.level.other",
};

function fileBaseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}

function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  } catch {
    return "";
  }
}

function Highlighted({
  text,
  matches,
  offset,
}: {
  text: string;
  matches: readonly MatchRange[];
  offset: number;
}) {
  if (matches.length === 0) return <>{text}</>;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  matches.forEach((match, index) => {
    const start = Math.max(0, match.start - offset);
    const end = Math.min(text.length, match.end - offset);
    if (end <= cursor || start >= text.length) return;
    if (start > cursor) nodes.push(text.slice(cursor, start));
    const clippedStart = Math.max(cursor, start);
    nodes.push(
      <mark key={`m-${index}-${clippedStart}`} className="log-match">
        {text.slice(clippedStart, end)}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

export function LogLineText({
  row,
  onOpenFile,
  onOpenPreview,
}: {
  row: LogViewRow;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenPreview?: (url: string) => void;
}) {
  const { t } = useI18n();
  const segments = parseLogSegments(row.text);
  let offset = 0;
  return (
    <>
      {segments.map((segment, index) => {
        const start = offset;
        offset += segment.text.length;
        if (segment.kind === "text") {
          return (
            <Fragment key={`s-${index}`}>
              <Highlighted text={segment.text} matches={row.matches} offset={start} />
            </Fragment>
          );
        }
        if (segment.kind === "url") {
          const content = <Highlighted text={segment.text} matches={row.matches} offset={start} />;
          return onOpenPreview ? (
            <button
              key={`s-${index}`}
              type="button"
              className="log-link"
              title={t("preview.log.openUrl", { url: segment.url })}
              aria-label={t("preview.log.openUrl", { url: segment.url })}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenPreview(segment.url);
              }}
            >
              {content}
            </button>
          ) : (
            <span key={`s-${index}`}>{content}</span>
          );
        }
        const content = <Highlighted text={segment.text} matches={row.matches} offset={start} />;
        return onOpenFile ? (
          <button
            key={`s-${index}`}
            type="button"
            className="log-link"
            title={t("preview.log.openFileLink", { path: segment.path, line: segment.line })}
            aria-label={t("preview.log.openFileLink", { path: segment.path, line: segment.line })}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onOpenFile(segment.path, segment.line, segment.column);
            }}
          >
            {content}
          </button>
        ) : (
          <span key={`s-${index}`}>{content}</span>
        );
      })}
    </>
  );
}

/**
 * One read-only log tab: pick a project task run or `*.log` file, then view
 * bounded incremental output with search, level filters and tail following.
 */
export function LogPreviewTabView({
  root,
  tab,
  active = true,
  onChange,
  onSelectSource,
  onOpenFile,
  onOpenPreview,
}: Props) {
  const { t } = useI18n();
  const [sources, setSources] = useState<LogSources | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [pickerNonce, setPickerNonce] = useState(0);
  const [pathDraft, setPathDraft] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);

  const [stream, setStream] = useState<LogStreamState>(() => emptyLogStream());
  const streamRef = useRef(stream);
  const [runInfo, setRunInfo] = useState<LogRunInfo | null>(null);
  const [fileMeta, setFileMeta] = useState<{ size: number; modifiedAt: number } | null>(null);
  const [search, setSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [follow, setFollow] = useState(true);
  const [paused, setPaused] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [taskEnded, setTaskEnded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const bodyRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const failureRef = useRef(0);
  const manualControllerRef = useRef<AbortController | null>(null);

  const sourceKey = `${root}\u0000${tab.source}\u0000${tab.path ?? ""}\u0000${tab.runId ?? ""}`;

  // A new source starts with a fresh in-memory buffer; nothing is persisted.
  useEffect(() => {
    const fresh = emptyLogStream();
    streamRef.current = fresh;
    setStream(fresh);
    setRunInfo(null);
    setFileMeta(null);
    setSearch("");
    setLevelFilter("all");
    setFollow(true);
    setPaused(false);
    setStopped(false);
    setTaskEnded(false);
    setError(null);
    setLoading(false);
    failureRef.current = 0;
    requestIdRef.current += 1;
    manualControllerRef.current?.abort();
    manualControllerRef.current = null;
  }, [sourceKey]);

  useEffect(() => () => {
    requestIdRef.current += 1;
    manualControllerRef.current?.abort();
  }, []);

  // Picker list: only while this tab is visible and has no source yet.
  useEffect(() => {
    if (!active || tab.source) return;
    const controller = new AbortController();
    let disposed = false;
    setSourcesLoading(true);
    setSourcesError(null);
    fetchLogSources(root, controller.signal)
      .then((next) => {
        if (disposed) return;
        setSources(next);
        setSourcesLoading(false);
      })
      .catch((reason) => {
        if (disposed || controller.signal.aborted) return;
        const aborted = reason instanceof LogClientError && reason.kind === "aborted";
        if (aborted) return;
        setSources({ files: [], runs: [] });
        setSourcesError(t("preview.log.loadFailed"));
        setSourcesLoading(false);
      });
    return () => {
      disposed = true;
      controller.abort();
    };
  }, [active, root, tab.source, pickerNonce, t]);

  const performFetch = useCallback(async (signal: AbortSignal) => {
    const cursor = streamRef.current.cursor;
    if (tab.source === "file" && tab.path) {
      return fetchLogFile(root, tab.path, { cursor, maxLines: 1000, signal });
    }
    if (tab.source === "task" && tab.runId) {
      return fetchLogTask(root, tab.runId, { cursor, maxLines: 1000, signal });
    }
    return null;
  }, [root, tab.source, tab.path, tab.runId]);

  const applyFetched = useCallback((response: LogFileResponse | LogTaskResponse) => {
    if (response.source === "file") {
      setFileMeta(response.file);
      setRunInfo(null);
    } else {
      setRunInfo(response.run);
      setFileMeta(null);
    }
    const next = applyLogResponse(streamRef.current, response);
    streamRef.current = next;
    setStream(next);
    setError(null);
    failureRef.current = 0;
    setLoading(false);
  }, []);

  const loadLog = useCallback(async (
    signal: AbortSignal,
    requestId: number,
  ): Promise<{ ok: boolean; terminal: boolean }> => {
    if (streamRef.current.lines.length === 0 && streamRef.current.cursor === null) {
      setLoading(true);
    }
    try {
      const response = await performFetch(signal);
      if (requestId !== requestIdRef.current || !response) return { ok: false, terminal: false };
      applyFetched(response);
      const ended = response.source === "task" && !response.run.running && response.eof;
      if (ended) setTaskEnded(true);
      return { ok: true, terminal: ended };
    } catch (reason) {
      if (requestId !== requestIdRef.current) return { ok: false, terminal: false };
      const kind = reason instanceof LogClientError ? reason.kind : "";
      if (kind === "aborted") return { ok: false, terminal: false };
      setLoading(false);
      if (kind === "expired" || kind === "notFound" || kind === "forbidden" || kind === "badRequest" || kind === "nonText") {
        if (kind === "expired" || (reason instanceof LogClientError && reason.status === 404 && tab.source === "task")) {
          setError(t("preview.log.taskExpired"));
        } else if (kind === "notFound") {
          setError(t("preview.log.fileMissing"));
        } else if (kind === "nonText") {
          setError(t("preview.log.binary"));
        } else {
          setError(t("preview.log.openFailed"));
        }
        setStopped(true);
        return { ok: false, terminal: true };
      }
      failureRef.current += 1;
      if (failureRef.current > MAX_LOG_RETRIES) {
        setError(t("preview.log.retryFailed"));
        setStopped(true);
        return { ok: false, terminal: true };
      }
      setError(reason instanceof Error && reason.message ? reason.message : t("preview.log.loadFailed"));
      return { ok: false, terminal: false };
    }
  }, [applyFetched, performFetch, t, tab.source]);

  // Cursor polling: after the previous request finishes, never overlapping.
  // Hidden, paused, unfollowed or finished tabs schedule nothing and abort.
  useEffect(() => {
    if (!active || !tab.source || !follow || paused || stopped) return;
    let disposed = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    const schedule = (delay: number) => {
      if (disposed) return;
      timer = window.setTimeout(() => void run(), delay);
    };
    const run = async () => {
      if (disposed) return;
      controller = new AbortController();
      const id = ++requestIdRef.current;
      const result = await loadLog(controller.signal, id);
      if (disposed) return;
      if (result.terminal) {
        setStopped(true);
        return;
      }
      const delay = nextLogPollDelay({
        active: true,
        follow: true,
        paused: false,
        failedAttempts: result.ok ? 0 : failureRef.current,
        stopped: false,
      });
      if (delay !== null) schedule(delay);
    };
    void run();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
      requestIdRef.current += 1;
    };
  }, [active, root, tab.source, tab.path, tab.runId, follow, paused, stopped, retryNonce, loadLog]);

  const scrollToBottom = useCallback(() => {
    const element = bodyRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);

  useEffect(() => {
    if (!active || !follow || paused) return;
    const frame = window.requestAnimationFrame(scrollToBottom);
    return () => window.cancelAnimationFrame(frame);
  }, [active, follow, paused, stream.lines, stream.partial, search, levelFilter, scrollToBottom]);

  const handleScroll = useCallback(() => {
    const element = bodyRef.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= 24;
    if (!atBottom && follow && !paused) setPaused(true);
    else if (atBottom && paused && follow) setPaused(false);
  }, [follow, paused]);

  const resumeFollowing = useCallback(() => {
    setFollow(true);
    setPaused(false);
    setStopped(false);
    setRetryNonce((value) => value + 1);
    window.requestAnimationFrame(scrollToBottom);
  }, [scrollToBottom]);

  const manualRefresh = useCallback(async () => {
    if (!tab.source) return;
    if (follow && !paused) {
      // Let the polling effect restart once from the preserved cursor.
      failureRef.current = 0;
      setError(null);
      setStopped(false);
      setRetryNonce((value) => value + 1);
      return;
    }
    manualControllerRef.current?.abort();
    const controller = new AbortController();
    manualControllerRef.current = controller;
    const id = ++requestIdRef.current;
    failureRef.current = 0;
    setStopped(false);
    setError(null);
    const result = await loadLog(controller.signal, id);
    if (controller.signal.aborted) return;
    if (result.terminal) setStopped(true);
  }, [follow, loadLog, paused, tab.source]);

  const clearView = useCallback(() => {
    const next = clearLogStreamView(streamRef.current);
    streamRef.current = next;
    setStream(next);
  }, []);

  const chooseSource = useCallback((selection: LogSourceSelection) => {
    setManualError(null);
    if (onSelectSource) {
      onSelectSource(selection);
      return;
    }
    if (selection.source === "file") {
      onChange({
        ...tab,
        source: "file",
        path: selection.path,
        runId: undefined,
        title: selection.title || fileBaseName(selection.path),
      });
    } else {
      onChange({
        ...tab,
        source: "task",
        runId: selection.runId,
        path: undefined,
        title: selection.title || selection.runId,
      });
    }
  }, [onChange, onSelectSource, tab]);

  const submitManualPath = () => {
    const path = pathDraft.trim();
    if (!path) return;
    if (path.split(/[\\/]/).includes("..")) {
      setManualError(t("preview.log.openFailed"));
      return;
    }
    setManualError(null);
    chooseSource({ source: "file", path });
    setPathDraft("");
  };

  const changeSource = () => {
    onChange({ ...tab, source: "", path: undefined, runId: undefined, title: "" });
  };

  const displayLines = useMemo(() => {
    const all = stream.partial
      ? [...stream.lines, { id: -1, text: stream.partial }]
      : stream.lines;
    return filterLogRows(all, search, levelFilter);
  }, [stream.lines, stream.partial, search, levelFilter]);

  const loadedCount = stream.lines.length + (stream.partial ? 1 : 0);
  const sourceTitle = tab.title || (tab.source === "file" && tab.path ? fileBaseName(tab.path) : "") || runInfo?.label || root;

  if (tab.source === "") {
    const tasks = sources?.runs ?? [];
    const files = sources?.files ?? [];
    return (
      <div className="sqlite-picker log-picker">
        <div className="log-picker-head">
          <div>
            <h3 className="sqlite-picker-title">{t("preview.log.choose")}</h3>
            <p className="sqlite-picker-hint">{t("preview.log.discovered")}</p>
          </div>
          <button
            type="button"
            className="preview-suggestions-rescan"
            onClick={() => setPickerNonce((value) => value + 1)}
            disabled={sourcesLoading}
            title={t("preview.log.rescan")}
            aria-label={t("preview.log.rescan")}
          >
            {t("preview.log.rescan")}
          </button>
        </div>
        <div className="log-picker-list">
          {sourcesLoading && !sources ? (
            <p className="sqlite-muted">{t("preview.loading")}</p>
          ) : (
            <>
              <section className="log-source-section" aria-label={t("preview.log.tasks")}>
                <h4 className="log-source-heading">{t("preview.log.tasks")}</h4>
                {tasks.length === 0 ? (
                  <p className="sqlite-muted">{t("preview.log.noTasks")}</p>
                ) : (
                  <ul className="sqlite-file-list">
                    {tasks.map((run) => (
                      <li key={run.id}>
                        <button
                          type="button"
                          className="sqlite-file log-source-task"
                          onClick={() => chooseSource({
                            source: "task",
                            runId: run.id,
                            title: run.label || run.command || run.id,
                          })}
                        >
                          <span className="log-source-main">
                            <span className="sqlite-file-name">{run.label || run.command || run.id}</span>
                            <span className="log-source-command">{run.command}</span>
                          </span>
                          <span className="sqlite-file-size">
                            {run.running
                              ? t("preview.log.taskRunning")
                              : run.exitCode !== null
                                ? t("preview.log.taskExit", { code: run.exitCode })
                                : t("preview.log.taskFinished")}
                            {run.startedMs ? ` · ${formatTimestamp(run.startedMs)}` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section className="log-source-section" aria-label={t("preview.log.files")}>
                <h4 className="log-source-heading">{t("preview.log.files")}</h4>
                {files.length === 0 ? (
                  <p className="sqlite-muted">{t("preview.log.noFiles")}</p>
                ) : (
                  <ul className="sqlite-file-list">
                    {files.map((file: LogFileInfo) => (
                      <li key={file.path}>
                        <button
                          type="button"
                          className="sqlite-file log-source-file"
                          onClick={() => chooseSource({
                            source: "file",
                            path: file.path,
                            title: fileBaseName(file.path),
                          })}
                        >
                          <span className="sqlite-file-name">{file.path}</span>
                          <span className="sqlite-file-size">
                            {formatSqliteBytes(file.size)}
                            {file.modifiedAt ? ` · ${formatTimestamp(file.modifiedAt)}` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
          {sourcesError && <p className="sqlite-error" role="alert">{sourcesError}</p>}
        </div>
        <div className="log-picker-foot">
          {manualError && <p className="sqlite-error" role="alert">{manualError}</p>}
          <form
            className="sqlite-path-form"
            onSubmit={(event) => {
              event.preventDefault();
              submitManualPath();
            }}
          >
            <input
              className="preview-url"
              type="text"
              spellCheck={false}
              aria-label={t("preview.log.path")}
              placeholder={t("preview.log.pathPlaceholder")}
              value={pathDraft}
              onChange={(event) => setPathDraft(event.target.value)}
            />
            <button type="submit" className="preview-open" disabled={!pathDraft.trim()}>
              {t("preview.log.open")}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const runStatus = runInfo
    ? runInfo.running
      ? t("preview.log.taskRunning")
      : runInfo.exitCode !== null
        ? t("preview.log.taskExit", { code: runInfo.exitCode })
        : t("preview.log.taskFinished")
    : null;
  const statusStamp = tab.source === "file"
    ? fileMeta
      ? `${formatSqliteBytes(fileMeta.size)}${fileMeta.modifiedAt ? ` · ${formatTimestamp(fileMeta.modifiedAt)}` : ""}`
      : ""
    : "";
  const showEmpty = loadedCount === 0 && !loading && !error;
  const showNoMatches = loadedCount > 0 && displayLines.length === 0;

  return (
    <div className="log-view">
      <div className="log-toolbar preview-bar">
        <div className="log-source-info">
          <span className="sqlite-label log-source-title" title={sourceTitle}>{sourceTitle}</span>
          {runStatus && <span className="log-run-status" data-running={runInfo?.running ? "true" : "false"}>{runStatus}</span>}
          {statusStamp && <span className="log-file-meta">{statusStamp}</span>}
          <button
            type="button"
            className="preview-open log-change-source"
            onClick={changeSource}
            title={t("preview.log.changeSource")}
          >
            {t("preview.log.changeSource")}
          </button>
        </div>
        <div className="log-tools">
          <input
            className="preview-url log-search"
            type="search"
            spellCheck={false}
            aria-label={t("preview.log.search")}
            placeholder={t("preview.log.searchPlaceholder")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && (
            <button
              type="button"
              className="preview-icon-button"
              aria-label={t("preview.log.clearSearch")}
              title={t("preview.log.clearSearch")}
              onClick={() => setSearch("")}
            >
              ×
            </button>
          )}
          <label className="log-level-label">
            <span className="sr-only">{t("preview.log.level")}</span>
            <select
              className="log-level-select"
              aria-label={t("preview.log.level")}
              value={levelFilter}
              onChange={(event) => setLevelFilter(event.target.value as LevelFilter)}
            >
              {(["all", ...LOG_LEVELS] as LevelFilter[]).map((level) => (
                <option key={level} value={level}>{t(LEVEL_LABEL[level])}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="preview-icon-button log-follow-toggle"
            aria-pressed={follow}
            title={follow ? t("preview.log.followOn") : t("preview.log.followOff")}
            aria-label={t("preview.log.follow")}
            onClick={() => {
              const next = !follow;
              setFollow(next);
              setPaused(false);
              if (next) window.requestAnimationFrame(scrollToBottom);
            }}
          >
            {follow ? t("preview.log.followOn") : t("preview.log.followOff")}
          </button>
          <button
            type="button"
            className="preview-icon-button"
            onClick={() => void manualRefresh()}
            disabled={loading && loadedCount === 0}
            title={t("preview.log.refresh")}
          >
            {t("preview.log.refresh")}
          </button>
          <button
            type="button"
            className="preview-icon-button"
            onClick={clearView}
            title={t("preview.log.clearView")}
          >
            {t("preview.log.clearView")}
          </button>
        </div>
      </div>

      {(() => {
        const notices: Array<{ key: string; text: string; tone: "info" | "warning" | "error" }> = [];
        if (paused && follow) {
          notices.push({ key: "paused", text: t("preview.log.paused"), tone: "info" });
        }
        if (stream.resetNotice) {
          notices.push({ key: "reset", text: t("preview.log.reset"), tone: "info" });
        }
        if (stream.serverTruncated) {
          notices.push({ key: "truncated", text: t("preview.log.truncated"), tone: "warning" });
        }
        if (stream.droppedOldest) {
          notices.push({ key: "dropped", text: t("preview.log.dropped"), tone: "info" });
        }
        if (taskEnded && !error) {
          notices.push({ key: "taskEnded", text: t("preview.log.taskEnded"), tone: "info" });
        }
        if (error) {
          notices.push({ key: "error", text: error, tone: "error" });
        }
        if (stopped && !error && !taskEnded) {
          notices.push({ key: "stopped", text: t("preview.log.stopped"), tone: "info" });
        }
        const tone = notices.length === 0
          ? "neutral"
          : notices.some((notice) => notice.tone === "error")
            ? "error"
            : notices.some((notice) => notice.tone === "warning")
              ? "warning"
              : "info";
        const canRetry = Boolean(error) || (stopped && !error && !taskEnded);
        return (
          <div
            className={`log-banner log-status-bar${tone === "neutral" ? "" : ` is-${tone}`}`}
            role={tone === "error" ? "alert" : "status"}
          >
            <span className="log-status-text">
              {notices.map((notice, index) => (
                <Fragment key={notice.key}>
                  {index > 0 && <span className="log-banner-sep" aria-hidden="true"> · </span>}
                  <span>{notice.text}</span>
                </Fragment>
              ))}
              {notices.length > 0 && <span className="log-banner-sep" aria-hidden="true"> · </span>}
              <span className="log-scope">
                {t("preview.log.scope", {
                  shown: displayLines.length,
                  loaded: loadedCount,
                  max: MAX_LOG_LINES,
                })}
              </span>
            </span>
            {((paused && follow) || canRetry) && (
              <span className="log-banner-actions">
                {paused && follow && (
                  <button type="button" className="log-banner-action" onClick={resumeFollowing}>
                    {t("preview.log.resume")}
                  </button>
                )}
                {canRetry && (
                  <button type="button" className="log-banner-action" onClick={() => void manualRefresh()}>
                    {t("preview.log.retry")}
                  </button>
                )}
              </span>
            )}
          </div>
        );
      })()}

      <div
        ref={bodyRef}
        className="log-body"
        role="log"
        aria-label={sourceTitle}
        tabIndex={0}
        onScroll={handleScroll}
      >
        {showEmpty ? (
          <p className="log-empty">{loading ? t("preview.log.loading") : t("preview.log.empty")}</p>
        ) : showNoMatches ? (
          <p className="log-empty">{t("preview.log.noMatches")}</p>
        ) : (
          displayLines.map((row) => (
            <div
              key={row.id}
              className="log-line"
              data-level={row.level}
              data-partial={row.id === -1 ? "true" : undefined}
            >
              <span className="log-line-text">
                <LogLineText row={row} onOpenFile={onOpenFile} onOpenPreview={onOpenPreview} />
              </span>
              {row.truncated && (
                <span className="log-line-truncated" title={t("preview.log.lineTruncated")}>
                  {t("preview.log.lineTruncated")}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
