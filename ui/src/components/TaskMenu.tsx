"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { MessageKey } from "@/lib/i18n/types";
import {
  dirInRepo,
  discoverProjectTasks,
  EMPTY_SCAN,
  groupProjectTasks,
  loadRecentTasks,
  taskDirCount,
  type ProjectTask,
  type ProjectTaskSource,
  type TaskScan,
} from "@/lib/project-tasks";
import type { TerminalChrome } from "@/lib/terminal-theme";

export interface RunTaskOptions {
  /** A split is the default; a tab is the escape hatch. */
  newTab: boolean;
}

interface Props {
  projectRoot: string | null;
  chrome: TerminalChrome;
  onRun: (task: ProjectTask, options: RunTaskOptions) => void;
  /** The tab already holds the maximum number of panes. */
  onRejected?: () => void;
  canSplit?: boolean;
  /** Server-backed recent tasks when the parent owns the project workspace state. */
  recentTasks?: ProjectTask[];
}

const SOURCE_LABELS: Record<ProjectTaskSource, MessageKey> = {
  package: "terminal.tasks.fromPackage",
  make: "terminal.tasks.fromMake",
  just: "terminal.tasks.fromJust",
  vscode: "terminal.tasks.fromVscode",
  cargo: "terminal.tasks.fromCargo",
  deno: "terminal.tasks.fromDeno",
  taskfile: "terminal.tasks.fromTaskfile",
};

/**
 * The terminal's Run button: what this project can run, and one press to run
 * it in a split of the current window.
 *
 * The list is scanned from the manifests the project already has (package
 * scripts, Makefile, justfile, VS Code tasks, Cargo, Deno, Taskfile) rather
 * than kept here, so it survives a clone and the agent reads the same list.
 * Recently run tasks come on top, which is the half a project file cannot
 * know.
 */
export function TaskMenu({ projectRoot, chrome, onRun, onRejected, canSplit = true, recentTasks }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [newTab, setNewTab] = useState(false);
  const [scan, setScan] = useState<TaskScan>(EMPTY_SCAN);
  /** The checkout the menu is showing; null means "every project". */
  const [repo, setRepo] = useState<string | null>(null);
  const [recent, setRecent] = useState<ProjectTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef(0);
  const projectKey = projectRoot ?? "";
  const repoRef = useRef<string | null>(null);
  repoRef.current = repo;
  const pickedRef = useRef(false);

  const reload = useCallback(async (refresh: boolean) => {
    const token = requestRef.current + 1;
    requestRef.current = token;
    if (!projectKey) {
      setScan(EMPTY_SCAN);
      setLoading(false);
      return;
    }
    setLoading(true);
    const found = await discoverProjectTasks(projectKey, { refresh, repo: repoRef.current });
    if (requestRef.current !== token) return;
    setScan(found);
    setLoading(false);
    // A project that is itself a checkout opens on that checkout; a workspace
    // that holds several opens on all of them until one is picked.
    if (!pickedRef.current && found.repoRoot) {
      pickedRef.current = true;
      repoRef.current = found.repoRoot;
      setRepo(found.repoRoot);
      void reload(true);
    }
  }, [projectKey]);

  // Read once per project, not once per menu: the button can then say how many
  // tasks exist before anyone opens it, and opening is instant.
  useEffect(() => {
    void reload(false);
  }, [reload]);

  // A new project starts at its own checkout, not at the last project's pick.
  useEffect(() => {
    pickedRef.current = false;
    repoRef.current = null;
    setRepo(null);
  }, [projectKey]);

  // Keep an open menu's recent list in step with the server-backed state.
  useEffect(() => {
    if (!open) return;
    setRecent(recentTasks ?? loadRecentTasks(projectKey));
  }, [open, projectKey, recentTasks]);

  const pickRepo = (next: string | null) => {
    pickedRef.current = true;
    repoRef.current = next;
    setRepo(next);
    void reload(true);
  };

  const visible = scan.tasks;
  // Directory headers read from the picked checkout's root, not from the
  // workspace above it: `apps/web`, not `repo-a/apps/web`.
  const named = useMemo(
    () => visible.map((task) => ({ ...task, dir: dirInRepo(scan, repo, task.dir) })),
    [visible, scan, repo],
  );
  const recentHere = useMemo(
    () => (repo ? recent.filter((task) => task.repo && task.repo === repo) : recent),
    [recent, repo],
  );
  // Group by directory when the tasks come from more than one, and by manifest
  // kind when they all sit in the same folder.
  const groups = useMemo(
    () => groupProjectTasks(named, recentHere, query, taskDirCount(named) > 1 ? "dir" : "source"),
    [named, recentHere, query],
  );
  const flat = useMemo(() => groups.flatMap((group) => group.tasks), [groups]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    const row = panelRef.current?.querySelectorAll<HTMLElement>("[data-task-row]")[activeIndex];
    row?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node)) return;
      if (buttonRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    const width = Math.min(430, window.innerWidth - 16);
    if (rect) {
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 380));
      setPosition({ top, left });
    }
    setQuery("");
    setRecent(recentTasks ?? loadRecentTasks(projectKey));
    setOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    // The project may have gained a script since the last scan; a stale list is
    // worse than one small read.
    void reload(true);
  };

  const run = (task: ProjectTask) => {
    if (!newTab && !canSplit) {
      onRejected?.();
      return;
    }
    close();
    onRun(task, { newTab });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, Math.max(0, flat.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      const task = flat[activeIndex];
      if (!task) return;
      event.preventDefault();
      run(task);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  const disabled = !projectRoot;
  const panelStyle = {
    top: position?.top ?? 0,
    left: position?.left ?? 0,
    "--terminal-panel": chrome.panel,
    "--terminal-border": chrome.border,
    "--terminal-muted": chrome.muted,
    "--terminal-strong": chrome.strong,
    "--terminal-hover-bg": chrome.hover,
    "--terminal-split-bg": chrome.background,
    "--terminal-accent": chrome.accent,
  } as CSSProperties;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="terminal-task-button"
        onClick={toggle}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t("terminal.tasks.title")}
        aria-label={t("terminal.tasks.title")}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polygon points="6 4 20 12 6 20 6 4" />
        </svg>
        <span className="terminal-task-button-label">{t("terminal.tasks.run")}</span>
        <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="2 3.5 5 6.5 8 3.5" />
        </svg>
      </button>
      {open && position && createPortal(
        <div
          ref={panelRef}
          className="terminal-task-menu"
          style={panelStyle}
          role="dialog"
          aria-label={t("terminal.tasks.title")}
          onKeyDown={onKeyDown}
        >
          <div className="terminal-task-search">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <line x1="16.5" y1="16.5" x2="21" y2="21" />
            </svg>
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("terminal.tasks.search")}
              aria-label={t("terminal.tasks.search")}
              spellCheck={false}
              autoComplete="off"
            />
            {scan.repos.length > 0 && (
              <select
                className="terminal-task-repo"
                value={repo ?? ""}
                onChange={(event) => pickRepo(event.target.value || null)}
                title={t("terminal.tasks.projectHint")}
                aria-label={t("terminal.tasks.project")}
              >
                <option value="">{t("terminal.tasks.allProjects")}</option>
                {scan.repos.map((item) => (
                  <option key={item.root} value={item.root}>{item.name}</option>
                ))}
              </select>
            )}
          </div>
          <div className="terminal-task-list">
            {loading && flat.length === 0 && (
              <div className="terminal-task-empty">{t("terminal.tasks.loading")}</div>
            )}
            {!loading && flat.length === 0 && (
              <div className="terminal-task-empty">
                <div className="terminal-task-empty-title">{t("terminal.tasks.empty")}</div>
                <div>{t("terminal.tasks.emptyHint")}</div>
              </div>
            )}
            {groups.map((group) => (
              <div key={group.id}>
                <div className="terminal-task-group">
                  {group.kind === "recent"
                    ? t("terminal.tasks.recent")
                    : group.kind === "dir"
                      ? (group.dir || t("terminal.tasks.root"))
                      : t(SOURCE_LABELS[group.source!])}
                </div>
                {group.tasks.map((task) => {
                  const index = flat.indexOf(task);
                  return (
                    <button
                      key={group.id + task.id}
                      type="button"
                      data-task-row
                      data-active={index === activeIndex ? "true" : undefined}
                      className="terminal-task-item"
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => run(task)}
                      title={task.command}
                    >
                      <span className="terminal-task-name">{task.label}</span>
                      <span className="terminal-task-detail">{task.detail ?? task.command}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="terminal-task-footer">
            <label className="terminal-task-check">
              <input
                type="checkbox"
                checked={newTab}
                onChange={(event) => setNewTab(event.target.checked)}
              />
              <span>{t("terminal.tasks.newTab")}</span>
            </label>
            <span className="terminal-task-note">
              {scan.truncated
                ? t("terminal.tasks.truncated")
                : scan.manifests.length > 0
                  ? t("terminal.tasks.manifestCount", { count: scan.manifests.length })
                  : ""}
            </span>
            <button
              type="button"
              className="terminal-task-rescan"
              onClick={() => void reload(true)}
            >
              {t("terminal.tasks.rescan")}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
