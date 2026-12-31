"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useI18n } from "@/hooks/useI18n";
import { useShortcutCommand } from "@/hooks/shortcuts-context";
import { ShortcutContextHint } from "./ShortcutHint";
import {
  extractPreviewUrls,
  previewCandidates,
  rememberPreviewUrls,
  subscribePreviewCandidates,
  type PreviewCandidate,
} from "@/lib/preview-urls";
import {
  MAX_PREVIEW_SUGGESTIONS,
  mergePreviewSuggestions,
  normalizePortCandidates,
  type PortCandidate,
  type PreviewPortScanState,
} from "@/lib/preview-port-candidates";
import {
  MAX_PREVIEW_HISTORY,
  MAX_PREVIEW_TABS,
  closePreviewTab,
  newDatasetPreviewTab,
  newLogPreviewTab,
  newSqlitePreviewTab,
  newWebPreviewTab,
  openWebPreviewTab,
  setActivePreviewTab,
  setLogPreviewSource,
  updatePreviewTab,
  webPreviewTitle,
  type LogPreviewTab,
  type PreviewTab,
  type PreviewWorkspaceState,
  type WebPreviewTab,
} from "@/lib/preview-workspace";
import { DatasetPreviewTabView } from "./DatasetPreviewTabView";
import { LogPreviewTabView } from "./LogPreviewTabView";
import { SqlitePreviewTabView } from "./SqlitePreviewTabView";
import { PreviewKindIcon, PreviewTabStrip } from "./PreviewTabStrip";
import { PreviewSuggestionList } from "./PreviewSuggestions";
import { WebPreviewTabView } from "./WebPreviewTabView";
import type { AddImagesResult } from "@/lib/image-attachments";

interface Props {
  root: string | null;
  projectKey: string | null;
  state: PreviewWorkspaceState | null;
  active: boolean;
  isMobile: boolean;
  /** Where this workspace is mounted; used to rank the shortcut target. */
  captureHost?: "main" | "dock";
  onChange: (next: PreviewWorkspaceState) => void;
  onOpenFile?: (path: string, line?: number, column?: number) => void;
  onOpenPreview?: (url: string) => void;
  onAttachImages?: (files: File[]) => AddImagesResult;
}

/**
 * The preview workspace: one strip of tabs, each looking at one thing.
 *
 * The tabs are not the window's main views. A web page, an HTTP request, a
 * database and a test report are all "a result to look at", so they share one
 * workspace and one strip; the tab's kind decides its toolbar and body. Web is
 * the only kind wired to a body today — the model and the strip are what make
 * the next ones an addition rather than a second panel.
 *
 * Switching tabs only hides the others: a web tab stays mounted, so its page
 * (and its dev server's live state) is still there when the tab comes back.
 */
export function PreviewWorkspace({
  root,
  projectKey,
  state,
  active,
  isMobile,
  captureHost = "main",
  onChange,
  onOpenFile,
  onOpenPreview,
  onAttachImages,
}: Props) {
  const { t } = useI18n();
  const [candidates, setCandidates] = useState<PreviewCandidate[]>(() => previewCandidates());
  const [portCandidates, setPortCandidates] = useState<PortCandidate[]>([]);
  const [portScanState, setPortScanState] = useState<PreviewPortScanState>("idle");
  const [portScanNonce, setPortScanNonce] = useState(0);
  const [lastClosedTab, setLastClosedTab] = useState<PreviewTab | null>(null);

  useEffect(() => {
    setCandidates(previewCandidates());
    return subscribePreviewCandidates(() => setCandidates(previewCandidates()));
  }, []);

  // Project changes never reuse another project's process candidates.
  useEffect(() => {
    setPortCandidates([]);
    setPortScanState("idle");
  }, [root]);

  const rescanPorts = useCallback(() => setPortScanNonce((value) => value + 1), []);

  // The Agent's `task` tool runs are server-owned, so their output is readable
  // here even though no terminal pane printed it. Poll only while the workspace
  // is visible: a background view has no reason to ask.
  useEffect(() => {
    if (!active || !root) return;
    let disposed = false;
    const scan = async () => {
      try {
        const query = new URLSearchParams({ cwd: root, tail: "400" });
        const response = await apiFetch(`/api/tasks/runs?${query.toString()}`, {
          lane: "background",
          timeoutMs: 10_000,
        });
        if (!response.ok) return;
        const body = await response.json() as { runs?: Array<{ output?: unknown }> };
        if (disposed || !Array.isArray(body.runs)) return;
        const urls = body.runs.flatMap((run) =>
          typeof run.output === "string" ? extractPreviewUrls(run.output) : []);
        rememberPreviewUrls(urls);
      } catch {
        // Task runs are a convenience, not the workspace's source of truth.
      }
    };
    void scan();
    const timer = window.setInterval(() => void scan(), 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [active, root]);

  // Process-port discovery is server-owned and cached per project. Poll only
  // while this workspace is visible; failures keep the previous list so the
  // text URL rule and manual input keep working.
  useEffect(() => {
    if (!active || !root) return;
    let disposed = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    setPortScanState("scanning");
    const schedule = () => {
      if (disposed) return;
      timer = window.setTimeout(() => void scan(), 4000);
    };
    const scan = async () => {
      controller = new AbortController();
      try {
        const query = new URLSearchParams({ cwd: root });
        const response = await apiFetch(`/api/previews/ports?${query.toString()}`, {
          lane: "background",
          timeoutMs: 8000,
          signal: controller.signal,
        });
        if (disposed) return;
        if (!response.ok) {
          setPortScanState("error");
          return;
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          setPortScanState("error");
          return;
        }
        if (disposed) return;
        const raw = body && typeof body === "object" && "candidates" in body
          ? (body as { candidates?: unknown }).candidates
          : [];
        setPortCandidates(normalizePortCandidates(raw));
        setPortScanState("ready");
      } catch {
        // Discovery is a convenience; keep the previous list and text URLs.
        if (!disposed) setPortScanState("error");
      } finally {
        schedule();
      }
    };
    void scan();
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [active, root, portScanNonce]);

  const updateWebTab = useCallback((next: WebPreviewTab) => {
    if (!state) return;
    // The strip's label is the address, so a tab that navigated renames itself.
    const labelled = { ...next, title: next.url ? webPreviewTitle(next.url) : "" };
    // The recent list follows the URL actually showing, not the one clicked.
    const withHistory = labelled.url && state.history.at(-1) !== labelled.url
      ? { ...state, history: [...state.history.filter((entry) => entry !== next.url), next.url].slice(-MAX_PREVIEW_HISTORY) }
      : state;
    onChange(updatePreviewTab(withHistory, labelled.id, () => labelled));
  }, [onChange, state]);

  // The blank web tab lists printed URLs, discovered HTTP ports and the last
  // targets this project opened; merging here keeps text paths ahead of a
  // process candidate for the same loopback service.
  const suggestions = useMemo(() => mergePreviewSuggestions({
    text: candidates,
    port: portCandidates,
    history: state?.history ?? [],
    limit: MAX_PREVIEW_SUGGESTIONS,
  }), [candidates, portCandidates, state?.history]);

  const closeActivePreviewTab = useCallback(() => {
    if (!state?.activeTabId) return;
    const tab = state.tabs.find((item) => item.id === state.activeTabId);
    if (!tab) return;
    setLastClosedTab(tab);
    onChange(closePreviewTab(state, tab.id));
  }, [onChange, state]);

  const movePreviewTab = useCallback((delta: 1 | -1) => {
    if (!state || state.tabs.length === 0) return;
    const index = Math.max(0, state.tabs.findIndex((tab) => tab.id === state.activeTabId));
    const next = state.tabs[(index + delta + state.tabs.length) % state.tabs.length];
    if (next) onChange(setActivePreviewTab(state, next.id));
  }, [onChange, state]);

  const reopenPreviewTab = useCallback(() => {
    if (!state || !lastClosedTab || state.tabs.length >= MAX_PREVIEW_TABS) return;
    setLastClosedTab(null);
    const baseId = lastClosedTab.id;
    let id = baseId;
    let suffix = 1;
    while (state.tabs.some((tab) => tab.id === id)) id = `${baseId}~${suffix++}`;
    const reopened = { ...lastClosedTab, id };
    onChange({ ...state, tabs: [...state.tabs, reopened], activeTabId: id });
  }, [lastClosedTab, onChange, state]);

  useShortcutCommand("tab.new", () => {
    if (state) onChange(newWebPreviewTab(state));
  }, active && Boolean(state) && (state?.tabs.length ?? MAX_PREVIEW_TABS) < MAX_PREVIEW_TABS);
  useShortcutCommand("tab.close", closeActivePreviewTab, active && Boolean(state?.activeTabId));
  useShortcutCommand("tabs.next", () => movePreviewTab(1), active && (state?.tabs.length ?? 0) > 1);
  useShortcutCommand("tabs.prev", () => movePreviewTab(-1), active && (state?.tabs.length ?? 0) > 1);
  useShortcutCommand("tab.reopen", reopenPreviewTab, active && Boolean(lastClosedTab));

  if (!projectKey || !state) {
    return <div className="preview-empty">{t("workspace.selectProject")}</div>;
  }

  if (state.tabs.length === 0) {
    return (
      <div className="preview-workspace">
        <div className="preview-empty">
          <p className="preview-empty-title">{t("preview.empty.title")}</p>
          <p className="preview-empty-hint">{t("preview.empty.hint")}</p>
          <ShortcutContextHint commandIds={["help.shortcuts", "focus.next"]} />
          {/* Parallel ways in, named after the `+` menu's kinds, and each
              card is the button: web/SQLite/data tabs open their own picker or
              detected addresses. No typing is needed to start any of them. */}
          <div className="preview-empty-cards">
            <button
              type="button"
              className="preview-empty-card"
              onClick={() => onChange(newWebPreviewTab(state))}
            >
              <span className="preview-empty-card-title">
                <PreviewKindIcon kind="web" size={14} />
                {t("preview.newWebTab")}
              </span>
              <span className="preview-empty-card-hint">{t("preview.empty.webHint")}</span>
            </button>
            <button
              type="button"
              className="preview-empty-card"
              onClick={() => onChange(newSqlitePreviewTab(state))}
            >
              <span className="preview-empty-card-title">
                <PreviewKindIcon kind="sqlite" size={14} />
                {t("preview.newSqliteTab")}
              </span>
              <span className="preview-empty-card-hint">{t("preview.empty.sqliteHint")}</span>
            </button>
            <button
              type="button"
              className="preview-empty-card"
              onClick={() => onChange(newDatasetPreviewTab(state))}
            >
              <span className="preview-empty-card-title">
                <PreviewKindIcon kind="dataset" size={14} />
                {t("preview.newDatasetTab")}
              </span>
              <span className="preview-empty-card-hint">{t("preview.empty.datasetHint")}</span>
            </button>
            <button
              type="button"
              className="preview-empty-card"
              onClick={() => onChange(newLogPreviewTab(state))}
            >
              <span className="preview-empty-card-title">
                <PreviewKindIcon kind="log" size={14} />
                {t("preview.newLogTab")}
              </span>
              <span className="preview-empty-card-hint">{t("preview.empty.logHint")}</span>
            </button>
          </div>
          <PreviewSuggestionList
            suggestions={suggestions}
            scanState={portScanState}
            onRescan={rescanPorts}
            onOpen={(url) => onChange(openWebPreviewTab(state, url))}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="preview-workspace">
      <PreviewTabStrip
        tabs={state.tabs}
        activeTabId={state.activeTabId}
        canAdd={state.tabs.length < MAX_PREVIEW_TABS}
        onSelect={(id) => onChange(setActivePreviewTab(state, id))}
        onClose={(id) => onChange(closePreviewTab(state, id))}
        onNew={(kind) => onChange(
          kind === "sqlite"
            ? newSqlitePreviewTab(state)
            : kind === "dataset"
              ? newDatasetPreviewTab(state)
              : kind === "log"
                ? newLogPreviewTab(state)
                : newWebPreviewTab(state))}
      />
      {state.tabs.map((tab: PreviewTab) => {
        const selected = tab.id === state.activeTabId;
        return (
          <div
            key={tab.id}
            className="preview-tab-view"
            style={{ display: selected ? "flex" : "none" }}
            inert={!selected}
            data-kind={tab.kind}
          >
            {tab.kind === "web" ? (
              <WebPreviewTabView
                root={state.root}
                tab={tab}
                isMobile={isMobile}
                active={active && selected}
                captureHost={captureHost}
                suggestions={suggestions}
                scanState={portScanState}
                onRescan={rescanPorts}
                onChange={updateWebTab}
                onAttachImages={onAttachImages}
              />
            ) : tab.kind === "sqlite" ? (
              <SqlitePreviewTabView
                root={state.root}
                tab={tab}
                isMobile={isMobile}
                active={selected}
                onChange={(next) => onChange(updatePreviewTab(state, next.id, () => next))}
              />
            ) : tab.kind === "dataset" ? (
              <DatasetPreviewTabView
                root={state.root}
                tab={tab}
                active={selected}
                onChange={(next) => onChange(updatePreviewTab(state, next.id, () => next))}
              />
            ) : tab.kind === "log" ? (
              <LogPreviewTabView
                root={state.root}
                tab={tab as LogPreviewTab}
                active={selected && active}
                onChange={(next) => onChange(updatePreviewTab(state, next.id, () => next))}
                onSelectSource={(selection) => onChange(setLogPreviewSource(state, tab.id, selection))}
                onOpenFile={onOpenFile}
                onOpenPreview={onOpenPreview}
              />
            ) : (
              <div className="preview-empty">{t("preview.tabUnsupported")}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
