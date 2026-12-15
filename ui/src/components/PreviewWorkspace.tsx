"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useI18n } from "@/hooks/useI18n";
import {
  canonicalPreviewUrl,
  extractPreviewUrls,
  previewCandidates,
  rememberPreviewUrls,
  subscribePreviewCandidates,
  type PreviewCandidate,
} from "@/lib/preview-urls";
import {
  MAX_PREVIEW_HISTORY,
  MAX_PREVIEW_TABS,
  closePreviewTab,
  newSqlitePreviewTab,
  newWebPreviewTab,
  openWebPreviewTab,
  setActivePreviewTab,
  updatePreviewTab,
  webPreviewTitle,
  type PreviewTab,
  type PreviewWorkspaceState,
  type WebPreviewTab,
} from "@/lib/preview-workspace";
import { SqlitePreviewTabView } from "./SqlitePreviewTabView";
import { PreviewKindIcon, PreviewTabStrip } from "./PreviewTabStrip";
import { WebPreviewTabView } from "./WebPreviewTabView";

interface Props {
  root: string | null;
  projectKey: string | null;
  state: PreviewWorkspaceState | null;
  active: boolean;
  isMobile: boolean;
  onChange: (next: PreviewWorkspaceState) => void;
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
export function PreviewWorkspace({ root, projectKey, state, active, isMobile, onChange }: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState(false);
  const [candidates, setCandidates] = useState<PreviewCandidate[]>(() => previewCandidates());

  useEffect(() => {
    setCandidates(previewCandidates());
    return subscribePreviewCandidates(() => setCandidates(previewCandidates()));
  }, []);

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

  // The empty state's list is what discovery found, newest first, plus the last
  // targets this project opened (the dev server may be down right now).
  const suggestions = useMemo(() => {
    const found = [...candidates].reverse().map((candidate) => candidate.url);
    const recent = [...(state?.history ?? [])].reverse();
    return [...new Set([...found, ...recent])].slice(0, MAX_PREVIEW_HISTORY);
  }, [candidates, state?.history]);

  const open = useCallback((raw: string) => {
    if (!state) return;
    if (!canonicalPreviewUrl(raw)) {
      setError(true);
      return;
    }
    setError(false);
    setDraft("");
    onChange(openWebPreviewTab(state, raw));
  }, [onChange, state]);

  if (!projectKey || !state) {
    return <div className="preview-empty">{t("workspace.selectProject")}</div>;
  }

  if (state.tabs.length === 0) {
    return (
      <div className="preview-workspace">
        <div className="preview-empty">
          <p className="preview-empty-title">{t("preview.empty.title")}</p>
          <p className="preview-empty-hint">{t("preview.empty.hint")}</p>
          {/* Two parallel ways in, named after the `+` menu's kinds: a web page
              to open and a SQLite file to browse. Stacked mismatched controls
              made the URL field read like a search box. */}
          <div className="preview-empty-cards">
            <section className="preview-empty-card">
              <p className="preview-empty-card-title">
                <PreviewKindIcon kind="web" size={14} />
                {t("preview.newWebTab")}
              </p>
              <form
                className="preview-empty-open"
                onSubmit={(event) => {
                  event.preventDefault();
                  open(draft);
                }}
              >
                <input
                  className="preview-url"
                  type="text"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t("preview.url")}
                  placeholder="http://localhost:5173/"
                  aria-invalid={error ? "true" : undefined}
                  data-invalid={error ? "true" : undefined}
                  title={error ? t("preview.invalidUrl") : undefined}
                  value={draft}
                  onChange={(event) => { setDraft(event.target.value); setError(false); }}
                />
                <button type="submit" className="preview-open" disabled={!draft.trim()}>
                  {t("preview.go")}
                </button>
              </form>
            </section>
            <section className="preview-empty-card">
              <p className="preview-empty-card-title">
                <PreviewKindIcon kind="sqlite" size={14} />
                {t("preview.newSqliteTab")}
              </p>
              <button
                type="button"
                className="preview-open preview-empty-sqlite"
                onClick={() => onChange(newSqlitePreviewTab(state))}
              >
                {t("preview.empty.sqliteAction")}
              </button>
            </section>
          </div>
          {suggestions.length > 0 && (
            <div className="preview-suggestions">
              <p className="preview-suggestions-title">{t("preview.detected")}</p>
              {suggestions.map((candidate) => (
                <button
                  key={candidate}
                  type="button"
                  className="preview-suggestion"
                  onClick={() => onChange(openWebPreviewTab(state, candidate))}
                >
                  {candidate}
                </button>
              ))}
            </div>
          )}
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
        onNew={(kind) => onChange(kind === "sqlite" ? newSqlitePreviewTab(state) : newWebPreviewTab(state))}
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
                onChange={updateWebTab}
              />
            ) : tab.kind === "sqlite" ? (
              <SqlitePreviewTabView
                root={state.root}
                tab={tab}
                isMobile={isMobile}
                active={selected}
                onChange={(next) => onChange(updatePreviewTab(state, next.id, () => next))}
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
