/**
 * Per-project personalization (display name, color and future settings),
 * served by `/api/project-settings` and cached in localStorage for first paint.
 * Colors are semantic ids mapped to per-theme CSS tokens, never raw hex.
 */

import { isRecord } from "./is-record";

export const PROJECT_SETTINGS_CACHE_KEY = "pi-star:project-settings:v1";
export const MAX_PROJECT_NAME_LENGTH = 80;

export const PROJECT_COLOR_IDS = [
  "red",
  "orange",
  "yellow",
  "lime",
  "green",
  "teal",
  "cyan",
  "blue",
  "indigo",
  "purple",
  "magenta",
  "pink",
  "brown",
  "gray",
  "stone",
] as const;

export type ProjectColorId = (typeof PROJECT_COLOR_IDS)[number];

export interface ProjectAppearance {
  name?: string;
  color?: ProjectColorId;
}

export interface ProjectSettingsEntry {
  appearance?: ProjectAppearance;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface ProjectSettingsDocument {
  version: number;
  revision: number;
  projects: Record<string, ProjectSettingsEntry>;
}

export interface ProjectAppearancePatch {
  name?: string | null;
  color?: ProjectColorId | null;
}

export function isProjectColor(value: unknown): value is ProjectColorId {
  return typeof value === "string" && (PROJECT_COLOR_IDS as readonly string[]).includes(value);
}

function normalizeName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name) return undefined;
  return [...name].slice(0, MAX_PROJECT_NAME_LENGTH).join("");
}

export function normalizeProjectEntry(value: unknown): ProjectSettingsEntry | null {
  if (!isRecord(value)) return null;
  const entry: ProjectSettingsEntry = { ...value };
  if (isRecord(value.appearance)) {
    const appearance: ProjectAppearance = {};
    const name = normalizeName(value.appearance.name);
    if (name) appearance.name = name;
    if (isProjectColor(value.appearance.color)) appearance.color = value.appearance.color;
    if (Object.keys(appearance).length > 0) entry.appearance = appearance;
    else delete entry.appearance;
  } else {
    delete entry.appearance;
  }
  if (typeof value.updatedAt !== "number") delete entry.updatedAt;
  return entry;
}

export function parseProjectSettingsDocument(value: unknown): ProjectSettingsDocument {
  if (!isRecord(value)) return { version: 1, revision: 0, projects: {} };
  const projects: Record<string, ProjectSettingsEntry> = {};
  if (isRecord(value.projects)) {
    for (const [key, entry] of Object.entries(value.projects)) {
      if (!key) continue;
      const normalized = normalizeProjectEntry(entry);
      if (normalized) projects[key] = normalized;
    }
  }
  return {
    version: typeof value.version === "number" ? value.version : 1,
    revision: typeof value.revision === "number" && Number.isFinite(value.revision)
      ? Math.max(0, Math.floor(value.revision))
      : 0,
    projects,
  };
}

export function projectNameOfSettings(
  projects: Readonly<Record<string, ProjectSettingsEntry>>,
  projectKey: string,
): string | undefined {
  return projects[projectKey]?.appearance?.name;
}

export function projectColorOfSettings(
  projects: Readonly<Record<string, ProjectSettingsEntry>>,
  projectKey: string,
): ProjectColorId | null {
  return projects[projectKey]?.appearance?.color ?? null;
}

/** The appearance patch with cleared fields removed; null when nothing changes. */
export function cleanAppearancePatch(patch: ProjectAppearancePatch): { appearance: ProjectAppearancePatch } | null {
  const appearance: ProjectAppearancePatch = {};
  if (Object.hasOwn(patch, "name")) {
    if (patch.name === null) appearance.name = null;
    else {
      const name = normalizeName(patch.name);
      appearance.name = name ?? null;
    }
  }
  if (Object.hasOwn(patch, "color")) {
    if (patch.color === null) appearance.color = null;
    else if (isProjectColor(patch.color)) appearance.color = patch.color;
    else return null;
  }
  return Object.keys(appearance).length > 0 ? { appearance } : null;
}

/** Apply an appearance patch optimistically to a projects map. */
export function applyProjectAppearancePatch(
  projects: Readonly<Record<string, ProjectSettingsEntry>>,
  projectKey: string,
  patch: { appearance?: ProjectAppearancePatch },
): Record<string, ProjectSettingsEntry> {
  const next = { ...projects };
  const existing = next[projectKey] ?? {};
  const appearance: ProjectAppearance = { ...(existing.appearance ?? {}) };
  const update = patch.appearance ?? {};
  if (Object.hasOwn(update, "name")) {
    if (update.name === null || update.name === undefined) delete appearance.name;
    else {
      const name = normalizeName(update.name);
      if (name) appearance.name = name;
      else delete appearance.name;
    }
  }
  if (Object.hasOwn(update, "color")) {
    if (update.color === null || update.color === undefined) delete appearance.color;
    else if (isProjectColor(update.color)) appearance.color = update.color;
  }
  const entry: ProjectSettingsEntry = { ...existing };
  if (Object.keys(appearance).length > 0) entry.appearance = appearance;
  else delete entry.appearance;
  next[projectKey] = entry;
  return next;
}

export function loadCachedProjectSettings(): ProjectSettingsDocument | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PROJECT_SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parseProjectSettingsDocument(parsed) : null;
  } catch {
    return null;
  }
}

export function saveCachedProjectSettings(document: ProjectSettingsDocument): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROJECT_SETTINGS_CACHE_KEY, JSON.stringify(document));
  } catch {
    // The cache is best-effort; the server state remains authoritative.
  }
}

export async function readProjectSettings(): Promise<ProjectSettingsDocument> {
  const response = await fetch("/api/project-settings", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseProjectSettingsDocument(await response.json());
}

export type ProjectSettingsPatchResult =
  | { ok: true; revision: number; settings: ProjectSettingsEntry }
  | { ok: false; error: string };

export async function patchProjectSettings(
  projectKey: string,
  patch: { appearance?: ProjectAppearancePatch },
): Promise<ProjectSettingsPatchResult> {
  const cleaned = cleanAppearancePatch(patch.appearance ?? {});
  if (!cleaned) return { ok: false, error: "Nothing to change" };
  const response = await fetch("/api/project-settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectKey, patch: cleaned }),
  });
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (isRecord(parsed)) body = parsed;
  } catch {
    // Use the status below.
  }
  if (!response.ok) {
    const error = typeof body.error === "string" && body.error ? body.error : `HTTP ${response.status}`;
    return { ok: false, error };
  }
  const settings = normalizeProjectEntry(body.settings) ?? {};
  return {
    ok: true,
    revision: typeof body.revision === "number" ? body.revision : 0,
    settings,
  };
}
