"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadCodeWorkspaces,
  saveCodeWorkspacesCache,
  sanitizeCodeWorkspace,
  type CodeWorkspaceState,
} from "@/lib/code-workspace";
import {
  loadDockStates,
  saveDockStates,
  sanitizeDockState,
  type DockState,
  type DockStateUpdater,
} from "@/lib/dock-state";
import {
  loadGitWorkspaces,
  saveGitWorkspacesCache,
  sanitizeGitWorkspace,
  type GitWorkspaceState,
} from "@/lib/git-workspace";
import { isRecord } from "@/lib/is-record";
import {
  isProjectTask,
  loadRecentTasks,
  saveRecentTasks,
  type ProjectTask,
} from "@/lib/project-tasks";
import {
  loadPreviewWorkspaces,
  savePreviewWorkspacesCache,
  sanitizePreviewWorkspace,
  type PreviewWorkspaceState,
} from "@/lib/preview-workspace";
import {
  loadTerminalWorkspaces,
  sanitizeTerminalWorkspace,
  saveTerminalWorkspacesCache,
  type TerminalWorkspaceState,
} from "@/lib/terminal-workspace";
import {
  readWorkspaceDocument,
  WORKSPACE_SECTIONS,
  writeWorkspaceSection,
  type WorkspaceSection,
} from "@/lib/workspace-state";
import { emptyDockState } from "@/lib/dock-state";

const WRITE_DEBOUNCE_MS = 400;
const MAX_RECENT_TASKS = 6;

type TerminalMap = Record<string, TerminalWorkspaceState>;
type CodeMap = Record<string, CodeWorkspaceState>;
type GitMap = Record<string, GitWorkspaceState>;
type PreviewMap = Record<string, PreviewWorkspaceState>;
type DockMap = Record<string, DockState>;
type RecentMap = Record<string, ProjectTask[]>;

export interface ProjectWorkspacesApi {
  terminalWorkspaces: TerminalMap;
  codeWorkspaces: CodeMap;
  gitWorkspaces: GitMap;
  previewWorkspaces: PreviewMap;
  dockStates: DockMap;
  recentTasks: RecentMap;
  setTerminalWorkspace(projectKey: string, state: TerminalWorkspaceState): void;
  setCodeWorkspace(workspaceKey: string, projectKey: string, state: CodeWorkspaceState): void;
  setGitWorkspace(projectKey: string, state: GitWorkspaceState): void;
  setPreviewWorkspace(workspaceKey: string, projectKey: string, state: PreviewWorkspaceState): void;
  updateDockState(projectKey: string, updater: DockStateUpdater): void;
  rememberTask(projectKey: string, task: ProjectTask): void;
}

function belongsToProject(
  section: WorkspaceSection,
  key: string,
  value: unknown,
  projectKey: string,
): boolean {
  if (section === "code" || section === "preview") {
    return key.startsWith(`${projectKey}::`)
      || (isRecord(value) && (value.projectKey === projectKey || value.root === projectKey));
  }
  return key === projectKey;
}

function sanitizeEntry(
  section: WorkspaceSection,
  key: string,
  value: unknown,
): unknown {
  switch (section) {
    case "terminal":
      return sanitizeTerminalWorkspace(value, key);
    case "code":
      return sanitizeCodeWorkspace(value);
    case "git":
      return sanitizeGitWorkspace(value, key);
    case "preview":
      return sanitizePreviewWorkspace(value);
    case "dock":
      return sanitizeDockState(value, key);
    case "recentTasks":
      return Array.isArray(value)
        ? value.filter(isProjectTask).slice(0, MAX_RECENT_TASKS)
        : null;
  }
}

/**
 * Per-project workspace state backed by `/api/workspace-state`.
 *
 * localStorage stays the instant first-paint cache; the server is the source of
 * truth. Local changes update the view and cache at once, then flush the changed
 * section after a short debounce. A stale revision resolves to the server's
 * current section instead of overwriting another browser's change.
 */
export function useProjectWorkspaces(activeProjectKey: string | null): ProjectWorkspacesApi {
  const initialTerminalRef = useRef<TerminalMap | null>(null);
  if (initialTerminalRef.current === null) initialTerminalRef.current = loadTerminalWorkspaces();
  const initialCodeRef = useRef<CodeMap | null>(null);
  if (initialCodeRef.current === null) initialCodeRef.current = loadCodeWorkspaces();
  const initialGitRef = useRef<GitMap | null>(null);
  if (initialGitRef.current === null) initialGitRef.current = loadGitWorkspaces();
  const initialPreviewRef = useRef<PreviewMap | null>(null);
  if (initialPreviewRef.current === null) initialPreviewRef.current = loadPreviewWorkspaces();
  const initialDockRef = useRef<DockMap | null>(null);
  if (initialDockRef.current === null) initialDockRef.current = loadDockStates();

  const terminalRef = useRef<TerminalMap>(initialTerminalRef.current);
  const codeRef = useRef<CodeMap>(initialCodeRef.current);
  const gitRef = useRef<GitMap>(initialGitRef.current);
  const previewRef = useRef<PreviewMap>(initialPreviewRef.current);
  const dockRef = useRef<DockMap>(initialDockRef.current);
  const recentRef = useRef<RecentMap>({});

  const [terminalWorkspaces, setTerminalWorkspaces] = useState<TerminalMap>(terminalRef.current);
  const [codeWorkspaces, setCodeWorkspaces] = useState<CodeMap>(codeRef.current);
  const [gitWorkspaces, setGitWorkspaces] = useState<GitMap>(gitRef.current);
  const [previewWorkspaces, setPreviewWorkspaces] = useState<PreviewMap>(previewRef.current);
  const [dockStates, setDockStates] = useState<DockMap>(dockRef.current);
  const [recentTasks, setRecentTasks] = useState<RecentMap>(recentRef.current);

  const revisionsRef = useRef<Map<string, Partial<Record<WorkspaceSection, number>>>>(new Map());
  const readyRef = useRef<Map<string, boolean>>(new Map());
  const dirtyBeforeReadyRef = useRef<Map<string, Set<WorkspaceSection>>>(new Map());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());
  const queuedRef = useRef<Set<string>>(new Set());
  const loadTokenRef = useRef(0);

  const publishTerminal = useCallback((next: TerminalMap) => {
    terminalRef.current = next;
    setTerminalWorkspaces(next);
    saveTerminalWorkspacesCache(next);
  }, []);
  const publishCode = useCallback((next: CodeMap) => {
    codeRef.current = next;
    setCodeWorkspaces(next);
    saveCodeWorkspacesCache(next);
  }, []);
  const publishGit = useCallback((next: GitMap) => {
    gitRef.current = next;
    setGitWorkspaces(next);
    saveGitWorkspacesCache(next);
  }, []);
  const publishPreview = useCallback((next: PreviewMap) => {
    previewRef.current = next;
    setPreviewWorkspaces(next);
    savePreviewWorkspacesCache(next);
  }, []);
  const publishDock = useCallback((next: DockMap) => {
    dockRef.current = next;
    setDockStates(next);
    saveDockStates(next);
  }, []);
  const publishRecent = useCallback((next: RecentMap) => {
    recentRef.current = next;
    setRecentTasks(next);
  }, []);

  /** Replace one section with server data for `projectKey`, dropping stale local entries. */
  const applyServerSection = useCallback((
    projectKey: string,
    section: WorkspaceSection,
    rawState: unknown,
  ) => {
    const raw = isRecord(rawState) ? rawState : {};
    if (section === "terminal") {
      const next = { ...terminalRef.current };
      const value = raw[projectKey];
      const sanitized = value === undefined ? null : sanitizeTerminalWorkspace(value, projectKey);
      if (sanitized) next[projectKey] = sanitized;
      else delete next[projectKey];
      publishTerminal(next);
      return;
    }
    if (section === "git") {
      const next = { ...gitRef.current };
      const value = raw[projectKey];
      const sanitized = value === undefined ? null : sanitizeGitWorkspace(value, projectKey);
      if (sanitized) next[projectKey] = sanitized;
      else delete next[projectKey];
      publishGit(next);
      return;
    }
    if (section === "dock") {
      const next = { ...dockRef.current };
      const value = raw[projectKey];
      const sanitized = value === undefined ? null : sanitizeDockState(value, projectKey);
      if (sanitized) next[projectKey] = sanitized;
      else delete next[projectKey];
      publishDock(next);
      return;
    }
    if (section === "recentTasks") {
      const value = raw[projectKey];
      const tasks = Array.isArray(value) ? value.filter(isProjectTask).slice(0, MAX_RECENT_TASKS) : [];
      saveRecentTasks(projectKey, tasks);
      const next = { ...recentRef.current };
      if (tasks.length > 0) next[projectKey] = tasks;
      else delete next[projectKey];
      publishRecent(next);
      return;
    }
    if (section === "code") {
      const next: CodeMap = {};
      for (const [key, value] of Object.entries(codeRef.current)) {
        if (!belongsToProject(section, key, value, projectKey)) next[key] = value;
      }
      for (const [key, value] of Object.entries(raw)) {
        if (!belongsToProject(section, key, value, projectKey)) continue;
        const sanitized = sanitizeCodeWorkspace(value);
        if (sanitized) next[key] = sanitized;
      }
      publishCode(next);
      return;
    }
    if (section === "preview") {
      const next: PreviewMap = {};
      for (const [key, value] of Object.entries(previewRef.current)) {
        if (!belongsToProject(section, key, value, projectKey)) next[key] = value;
      }
      for (const [key, value] of Object.entries(raw)) {
        if (!belongsToProject(section, key, value, projectKey)) continue;
        const sanitized = sanitizePreviewWorkspace(value);
        if (sanitized) next[key] = sanitized;
      }
      publishPreview(next);
    }
  }, [publishCode, publishDock, publishGit, publishPreview, publishRecent, publishTerminal]);

  /** The section state to send for one project, filtered from the in-memory collections. */
  const collectSection = useCallback((projectKey: string, section: WorkspaceSection): Record<string, unknown> => {
    const pickEntry = (map: Record<string, unknown>): Record<string, unknown> => {
      const value = map[projectKey];
      return value === undefined ? {} : { [projectKey]: value };
    };
    const pickWorkspaces = (map: Record<string, unknown>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(map)) {
        if (belongsToProject(section, key, value, projectKey)) out[key] = value;
      }
      return out;
    };
    switch (section) {
      case "terminal":
        return pickEntry(terminalRef.current);
      case "git":
        return pickEntry(gitRef.current);
      case "dock":
        return pickEntry(dockRef.current);
      case "recentTasks": {
        const tasks = recentRef.current[projectKey];
        return tasks && tasks.length > 0 ? { [projectKey]: tasks } : {};
      }
      case "code":
        return pickWorkspaces(codeRef.current);
      case "preview":
        return pickWorkspaces(previewRef.current);
    }
  }, []);

  const flushRef = useRef<(projectKey: string, section: WorkspaceSection, keepalive?: boolean) => Promise<void>>(
    async () => {},
  );

  const flush = useCallback(async (
    projectKey: string,
    section: WorkspaceSection,
    keepalive = false,
  ) => {
    const flightKey = `${projectKey}\u0000${section}`;
    if (inFlightRef.current.has(flightKey)) {
      queuedRef.current.add(flightKey);
      return;
    }
    inFlightRef.current.add(flightKey);
    const state = collectSection(projectKey, section);
    const baseRevision = revisionsRef.current.get(projectKey)?.[section] ?? 0;
    try {
      const result = await writeWorkspaceSection(projectKey, section, baseRevision, state, { keepalive });
      if (result.ok) {
        const revisions = revisionsRef.current.get(projectKey) ?? {};
        revisions[section] = result.revision;
        revisionsRef.current.set(projectKey, revisions);
      } else if (result.conflict) {
        const revisions = revisionsRef.current.get(projectKey) ?? {};
        revisions[section] = result.current?.revision ?? 0;
        revisionsRef.current.set(projectKey, revisions);
        applyServerSection(projectKey, section, result.current?.state ?? {});
      } else {
        console.warn("workspace state write failed", { projectKey, section, error: result.error });
      }
    } catch (error) {
      console.warn("workspace state write failed", { projectKey, section, error });
    } finally {
      inFlightRef.current.delete(flightKey);
      if (queuedRef.current.delete(flightKey)) {
        void flushRef.current(projectKey, section);
      }
    }
  }, [applyServerSection, collectSection]);
  flushRef.current = flush;

  const scheduleWrite = useCallback((projectKey: string, section: WorkspaceSection) => {
    if (!readyRef.current.get(projectKey)) {
      const dirty = dirtyBeforeReadyRef.current.get(projectKey) ?? new Set<WorkspaceSection>();
      dirty.add(section);
      dirtyBeforeReadyRef.current.set(projectKey, dirty);
      return;
    }
    const key = `${projectKey}\u0000${section}`;
    const existing = timersRef.current.get(key);
    if (existing) clearTimeout(existing);
    timersRef.current.set(
      key,
      setTimeout(() => {
        timersRef.current.delete(key);
        void flushRef.current(projectKey, section);
      }, WRITE_DEBOUNCE_MS),
    );
  }, []);

  // Load (and on first run migrate) the active project's workspace state.
  useEffect(() => {
    if (!activeProjectKey) return;
    const projectKey = activeProjectKey;
    const token = ++loadTokenRef.current;
    readyRef.current.set(projectKey, false);
    // Show the cached recent tasks until the server answers.
    if (!(projectKey in recentRef.current)) {
      const cached = loadRecentTasks(projectKey);
      if (cached.length > 0) publishRecent({ ...recentRef.current, [projectKey]: cached });
    }
    const run = async () => {
      try {
        let document = await readWorkspaceDocument(projectKey);
        if (token !== loadTokenRef.current) return;
        if (!document) {
          const local: Partial<Record<WorkspaceSection, Record<string, unknown>>> = {};
          for (const section of WORKSPACE_SECTIONS) {
            const state = collectSection(projectKey, section);
            if (Object.keys(state).length > 0) local[section] = state;
          }
          const order = WORKSPACE_SECTIONS.filter((section) => local[section]);
          for (let index = 0; index < order.length; index += 1) {
            const section = order[index];
            const result = await writeWorkspaceSection(projectKey, section, 0, local[section], {
              createOnly: index === 0,
            });
            if (token !== loadTokenRef.current) return;
            if (result.ok) {
              const revisions = revisionsRef.current.get(projectKey) ?? {};
              revisions[section] = result.revision;
              revisionsRef.current.set(projectKey, revisions);
              continue;
            }
            if (result.conflict) {
              document = await readWorkspaceDocument(projectKey);
              if (token !== loadTokenRef.current) return;
              break;
            }
            console.warn("workspace state migration failed", { projectKey, section, error: result.error });
            break;
          }
        }
        const dirty = dirtyBeforeReadyRef.current.get(projectKey) ?? new Set<WorkspaceSection>();
        dirtyBeforeReadyRef.current.delete(projectKey);
        if (document) {
          const revisions: Partial<Record<WorkspaceSection, number>> = {};
          for (const section of WORKSPACE_SECTIONS) {
            const entry = document.sections[section];
            revisions[section] = entry?.revision ?? 0;
            if (!entry) {
              if (!dirty.has(section)) applyServerSection(projectKey, section, {});
              continue;
            }
            if (!dirty.has(section)) applyServerSection(projectKey, section, entry.state);
          }
          revisionsRef.current.set(projectKey, revisions);
        }
        if (token !== loadTokenRef.current) return;
        readyRef.current.set(projectKey, true);
        for (const section of dirty) void flushRef.current(projectKey, section);
      } catch (error) {
        if (token !== loadTokenRef.current) return;
        console.warn("workspace state load failed", { projectKey, error });
        readyRef.current.set(projectKey, true);
        const dirty = dirtyBeforeReadyRef.current.get(projectKey) ?? new Set<WorkspaceSection>();
        dirtyBeforeReadyRef.current.delete(projectKey);
        for (const section of dirty) void flushRef.current(projectKey, section);
      }
    };
    void run();
  }, [activeProjectKey, applyServerSection, collectSection, publishRecent]);

  // Best-effort flush of pending debounced writes when the page goes away.
  useEffect(() => {
    const flushPending = () => {
      for (const [key, timer] of timersRef.current) {
        clearTimeout(timer);
        const [projectKey, section] = key.split("\u0000") as [string, WorkspaceSection];
        void flushRef.current(projectKey, section, true);
      }
      timersRef.current.clear();
    };
    window.addEventListener("pagehide", flushPending);
    return () => {
      window.removeEventListener("pagehide", flushPending);
    };
  }, []);

  const setTerminalWorkspace = useCallback((projectKey: string, state: TerminalWorkspaceState) => {
    publishTerminal({ ...terminalRef.current, [projectKey]: state });
    scheduleWrite(projectKey, "terminal");
  }, [publishTerminal, scheduleWrite]);

  const setCodeWorkspace = useCallback((
    workspaceKey: string,
    projectKey: string,
    state: CodeWorkspaceState,
  ) => {
    publishCode({ ...codeRef.current, [workspaceKey]: state });
    scheduleWrite(projectKey, "code");
  }, [publishCode, scheduleWrite]);

  const setGitWorkspace = useCallback((projectKey: string, state: GitWorkspaceState) => {
    publishGit({ ...gitRef.current, [projectKey]: state });
    scheduleWrite(projectKey, "git");
  }, [publishGit, scheduleWrite]);

  const setPreviewWorkspace = useCallback((
    workspaceKey: string,
    projectKey: string,
    state: PreviewWorkspaceState,
  ) => {
    publishPreview({ ...previewRef.current, [workspaceKey]: state });
    scheduleWrite(projectKey, "preview");
  }, [publishPreview, scheduleWrite]);

  const updateDockState = useCallback((projectKey: string, updater: DockStateUpdater) => {
    const current = dockRef.current[projectKey] ?? emptyDockState();
    const value = typeof updater === "function" ? updater(current) : updater;
    if (value === current) return;
    publishDock({ ...dockRef.current, [projectKey]: value });
    scheduleWrite(projectKey, "dock");
  }, [publishDock, scheduleWrite]);

  const rememberTask = useCallback((projectKey: string, task: ProjectTask) => {
    const previous = recentRef.current[projectKey] ?? loadRecentTasks(projectKey);
    const next = [task, ...previous.filter((item) => item.id !== task.id)].slice(0, MAX_RECENT_TASKS);
    publishRecent({ ...recentRef.current, [projectKey]: next });
    saveRecentTasks(projectKey, next);
    scheduleWrite(projectKey, "recentTasks");
  }, [publishRecent, scheduleWrite]);

  return {
    terminalWorkspaces,
    codeWorkspaces,
    gitWorkspaces,
    previewWorkspaces,
    dockStates,
    recentTasks,
    setTerminalWorkspace,
    setCodeWorkspace,
    setGitWorkspace,
    setPreviewWorkspace,
    updateDockState,
    rememberTask,
  };
}
