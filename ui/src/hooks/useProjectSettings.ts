"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyProjectAppearancePatch,
  loadCachedProjectSettings,
  patchProjectSettings as sendProjectSettingsPatch,
  readProjectSettings,
  saveCachedProjectSettings,
  type ProjectAppearancePatch,
  type ProjectSettingsDocument,
  type ProjectSettingsEntry,
} from "@/lib/project-settings";

const EMPTY_DOCUMENT: ProjectSettingsDocument = { version: 1, revision: 0, projects: {} };

export interface ProjectSettingsApi {
  projects: Record<string, ProjectSettingsEntry>;
  revision: number;
  /** Optimistically apply one field patch; rolls back on a refused write. */
  patch(projectKey: string, patch: { appearance?: ProjectAppearancePatch }): Promise<boolean>;
}

/**
 * Per-project names and colors from `/api/project-settings`.
 *
 * The cached snapshot renders before the first request; the server answer
 * replaces it, and a window focus re-reads when another browser may have
 * changed a name or color (a local write in flight skips the refresh).
 */
export function useProjectSettings(): ProjectSettingsApi {
  const [settings, setSettings] = useState<ProjectSettingsDocument>(EMPTY_DOCUMENT);
  const documentRef = useRef(settings);
  documentRef.current = settings;
  const inFlightRef = useRef(0);
  const mountedRef = useRef(true);
  const readIdRef = useRef(0);

  const publish = useCallback((next: ProjectSettingsDocument) => {
    documentRef.current = next;
    setSettings(next);
    saveCachedProjectSettings(next);
  }, []);

  const refresh = useCallback(async () => {
    const readId = ++readIdRef.current;
    try {
      const next = await readProjectSettings();
      if (!mountedRef.current || readId !== readIdRef.current) return;
      if (inFlightRef.current === 0) publish(next);
    } catch {
      // Keep the cached state; the next focus retries.
    }
  }, [publish]);

  useEffect(() => {
    mountedRef.current = true;
    const cached = loadCachedProjectSettings();
    if (cached) {
      documentRef.current = cached;
      setSettings(cached);
    }
    void refresh();
    const onFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (inFlightRef.current > 0) return;
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refresh]);

  const patch = useCallback(async (
    projectKey: string,
    patchValue: { appearance?: ProjectAppearancePatch },
  ): Promise<boolean> => {
    const previousEntry = documentRef.current.projects[projectKey];
    const optimistic = {
      ...documentRef.current,
      projects: applyProjectAppearancePatch(documentRef.current.projects, projectKey, patchValue),
    };
    publish(optimistic);
    inFlightRef.current += 1;
    try {
      const result = await sendProjectSettingsPatch(projectKey, patchValue);
      if (!mountedRef.current) return false;
      if (!result.ok) {
        const current = documentRef.current;
        const projects = { ...current.projects };
        if (previousEntry === undefined) delete projects[projectKey];
        else projects[projectKey] = previousEntry;
        publish({ ...current, projects });
        return false;
      }
      const current = documentRef.current;
      publish({
        ...current,
        revision: result.revision,
        projects: { ...current.projects, [projectKey]: result.settings },
      });
      return true;
    } catch {
      if (mountedRef.current) {
        const current = documentRef.current;
        const projects = { ...current.projects };
        if (previousEntry === undefined) delete projects[projectKey];
        else projects[projectKey] = previousEntry;
        publish({ ...current, projects });
      }
      return false;
    } finally {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
    }
  }, [publish]);

  return { projects: settings.projects, revision: settings.revision, patch };
}
